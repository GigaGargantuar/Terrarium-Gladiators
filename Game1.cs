using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;
using Microsoft.Xna.Framework.Input;

namespace TerrariumGladiators;

public sealed class Game1 : Game
{
    private enum MatchMode { SameDevicePvp, PlayerVsBot, BotVsBot }

    private sealed class FallVisual
    {
        public required PieceFallEvent Fall { get; init; }
        public float Delay { get; init; }
        public float Duration { get; init; }
        public float ProgressAt(float elapsed) => MathHelper.Clamp((elapsed - Delay) / Duration, 0, 1);
    }

    private sealed class TerrainBreakVisual
    {
        public required Int3 Cell { get; init; }
        public bool Solid { get; init; }
        public float At { get; init; }
        public bool Applied { get; set; }
    }

    private sealed class PieceRemovalVisual
    {
        public int PieceId { get; init; }
        public float At { get; init; }
        public bool Applied { get; set; }
    }

    private const int WindowWidth = 1440;
    private const int WindowHeight = 900;
    private const float MaximumCameraHeightOffset = TerrariumModel.BoardHeight - 9f;
    private const float BotMoveDelay = .45f;
    private readonly GraphicsDeviceManager _graphics;
    private readonly TerrariumModel _model = new();
    private readonly TerrariumBot _bot = new();
    private readonly List<FallVisual> _falls = new();
    private readonly List<TerrainBreakVisual> _terrainBreaks = new();
    private readonly List<PieceRemovalVisual> _pieceRemovals = new();
    private TerrariumModel? _historyPosition;
    private int _viewedMove;
    private int _historyDirection;
    private float _historyHeldSeconds;
    private float _historyRepeatRemaining;
    private SpriteBatch _spriteBatch = null!;
    private SpriteFont _font = null!;
    private Texture2D _pixel = null!;
    private Texture2D _cursor = null!;
    private RenderTarget2D _sceneTarget = null!;
    private WorldRenderer _world = null!;
    private MouseState _oldMouse;
    private KeyboardState _oldKeyboard;
    private bool _showControls;
    private bool _showHelp;
    private bool _showBotMarks = true;
    private bool _depthFocus;
    private int _selectedDepth = 8;
    private bool _leftPressArmed;
    private bool _worldPress;
    private bool _cameraDragging;
    private bool _mousePanning;
    private Point _dragStart;
    private Point _dragLast;
    private bool[,,]? _preImpactTerrain;
    private bool[,,]? _preImpactMines;
    private HashSet<Int3>? _preImpactClues;
    private List<ChessPiece>? _preImpactPieces;
    private float _transitionElapsed;
    private float _impactTime;
    private float _botDelayRemaining = BotMoveDelay;
    private bool _botMoveUnavailable;
    private Task<BotMove?>? _botSearch;
    private int _positionVersion;
    private int _botSearchVersion;
    private MatchMode _matchMode = MatchMode.PlayerVsBot;
    private int _scoutPatternIndex;
    private readonly Dictionary<Keys, Side> _movementFilterOwners = new();
    private static readonly Rectangle ControlsButton = new(1329, 27, 43, 38);
    private static readonly Rectangle MinesButton = new(1090, 159, 282, 38);
    private static readonly Rectangle HistoryButton = new(1090, 210, 157, 43);
    private static readonly Rectangle PreviousMoveButton = new(1090, 210, 76, 43);
    private static readonly Rectangle NextMoveButton = new(1171, 210, 76, 43);
    private static readonly Rectangle RestartButton = new(1256, 210, 116, 43);
    private static readonly Rectangle ControlsPanel = new(1076, 274, 310, 601);
    private static readonly Rectangle MarksButton = new(1090, 603, 143, 30);
    private static readonly Rectangle ScoutPatternButton = new(1090, 643, 186, 30);
    private static readonly Rectangle ScanButton = new(1282, 643, 90, 30);
    private static readonly Rectangle DepthFocusButton = new(1090, 719, 282, 30);
    private static readonly Rectangle UndoButton = new(1090, 814, 135, 39);
    private static readonly Rectangle RulesButton = new(1237, 814, 135, 39);
    private static readonly Rectangle RulesBackButton = new(350, 726, 142, 37);

    private static readonly (Keys Key, Keys Numpad, string Label, MovementFilter Filter)[] MovementFilters =
    [
        (Keys.D1, Keys.NumPad1, "YZ", MovementFilter.YZ),
        (Keys.D2, Keys.NumPad2, "XZ", MovementFilter.XZ),
        (Keys.D3, Keys.NumPad3, "XY", MovementFilter.XY),
        (Keys.D4, Keys.NumPad4, "3D", MovementFilter.True3D)
    ];
    private readonly Rectangle[] _filterChips =
    {
        new(1090, 428, 66, 39), new(1162, 428, 66, 39), new(1234, 428, 66, 39), new(1306, 428, 66, 39)
    };
    private readonly Rectangle[] _promotionButtons =
    {
        new(142, 476, 135, 62), new(293, 476, 135, 62), new(444, 476, 135, 62),
        new(595, 476, 135, 62), new(746, 476, 135, 62)
    };
    private static readonly PieceKind[] PromotionKinds =
        [PieceKind.Queen, PieceKind.Rook, PieceKind.Bishop, PieceKind.Knight, PieceKind.Trishop];
    private readonly Rectangle[] _modeButtons =
    {
        new(1090, 327, 86, 25), new(1183, 327, 96, 25), new(1286, 327, 86, 25)
    };
    private static readonly string[] ModeLabels = ["PVP", "PV BOT", "BOT V BOT"];

    private bool BotControlsSide => _matchMode == MatchMode.BotVsBot ||
                                    _matchMode == MatchMode.PlayerVsBot && _model.Turn == Side.Black;
    private bool IsBotTurn => BotControlsSide && !_model.IsGameOver;
    private bool IsHumanTurn => !BotControlsSide && !_model.IsGameOver;
    private bool IsViewingHistory => _historyPosition is not null;

    public Game1()
    {
        _graphics = new GraphicsDeviceManager(this)
        {
            PreferredBackBufferWidth = WindowWidth,
            PreferredBackBufferHeight = WindowHeight,
            SynchronizeWithVerticalRetrace = true,
            PreferMultiSampling = true,
            IsFullScreen = true,
            HardwareModeSwitch = false
        };
        var displayMode = GraphicsAdapter.DefaultAdapter.CurrentDisplayMode;
        _graphics.PreferredBackBufferWidth = displayMode.Width;
        _graphics.PreferredBackBufferHeight = displayMode.Height;
        Content.RootDirectory = "Content";
        // Draw the cursor into the backbuffer so game-capture software such as
        // OBS records it reliably. The operating-system cursor is an overlay
        // and may be omitted by game capture even when IsMouseVisible is true.
        IsMouseVisible = false;
        Window.Title = "Terrarium Gladiators";
        Window.AllowUserResizing = true;
    }

    protected override void Initialize()
    {
        _graphics.PreparingDeviceSettings += (_, args) => args.GraphicsDeviceInformation.PresentationParameters.MultiSampleCount = 4;
        _graphics.ApplyChanges();
        base.Initialize();
    }

    protected override void LoadContent()
    {
        _spriteBatch = new SpriteBatch(GraphicsDevice);
        _font = Content.Load<SpriteFont>("UIFont");
        _pixel = new Texture2D(GraphicsDevice, 1, 1);
        _pixel.SetData(new[] { Color.White });
        _cursor = CreateCursorTexture();
        _sceneTarget = new RenderTarget2D(GraphicsDevice, WindowWidth, WindowHeight, false,
            SurfaceFormat.Color, DepthFormat.Depth24, 4, RenderTargetUsage.DiscardContents);
        _world = new WorldRenderer(GraphicsDevice);
    }

    protected override void UnloadContent()
    {
        _world.Dispose();
        _sceneTarget.Dispose();
        _cursor.Dispose();
        _pixel.Dispose();
        _spriteBatch.Dispose();
        base.UnloadContent();
    }

    protected override void Update(GameTime gameTime)
    {
        var elapsed = (float)gameTime.ElapsedGameTime.TotalSeconds;
        if (_preImpactTerrain is not null)
        {
            _transitionElapsed += elapsed;
            foreach (var change in _terrainBreaks.Where(change => !change.Applied && _transitionElapsed >= change.At))
            {
                change.Applied = true;
                _preImpactTerrain[change.Cell.X, change.Cell.Y, change.Cell.Z] = change.Solid;
                _preImpactClues?.Add(change.Cell);
                if (_preImpactMines is not null && TerrariumModel.IsInside(change.Cell) &&
                    _preImpactMines[change.Cell.X, change.Cell.Y, change.Cell.Z] != _model.Mines[change.Cell.X, change.Cell.Y, change.Cell.Z])
                {
                    _preImpactMines[change.Cell.X, change.Cell.Y, change.Cell.Z] = _model.Mines[change.Cell.X, change.Cell.Y, change.Cell.Z];
                    for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) for (var dz = -1; dz <= 1; dz++)
                        _preImpactClues?.Add(change.Cell + new Int3(dx, dy, dz));
                }
            }
            foreach (var removal in _pieceRemovals.Where(removal => !removal.Applied && _transitionElapsed >= removal.At))
            {
                removal.Applied = true;
                _preImpactPieces?.RemoveAll(piece => piece.Id == removal.PieceId);
            }
            if (_transitionElapsed >= _impactTime) ClearTransition();
        }

        var keyboard = Keyboard.GetState();
        var mouse = Mouse.GetState();
        if (Pressed(keyboard, Keys.Escape))
        {
            if (_showHelp) _showHelp = false;
            else if (_showControls) _showControls = false;
            else if (IsViewingHistory) ReturnToLivePosition();
            else Exit();
        }
        if (Pressed(keyboard, Keys.H)) ToggleControls();
        UpdateHistoryKeys(IsActive && !_showHelp ? keyboard : default, elapsed);
        var promotionReady = !IsViewingHistory && _model.PendingPromotionPieceId is not null && IsHumanTurn && _preImpactTerrain is null;
        if (promotionReady)
        {
            if (Pressed(keyboard, Keys.Q)) CompletePromotion(PieceKind.Queen);
            else if (Pressed(keyboard, Keys.R)) CompletePromotion(PieceKind.Rook);
            else if (Pressed(keyboard, Keys.B)) CompletePromotion(PieceKind.Bishop);
            else if (Pressed(keyboard, Keys.N)) CompletePromotion(PieceKind.Knight);
            else if (Pressed(keyboard, Keys.T)) CompletePromotion(PieceKind.Trishop);
        }
        if (!promotionReady && Pressed(keyboard, Keys.R)) ResetGame();
        if (Pressed(keyboard, Keys.U)) Undo();
        if (!promotionReady && Pressed(keyboard, Keys.M)) ToggleMinesweeper();
        if (!promotionReady && _model.MinesweeperEnabled && Pressed(keyboard, Keys.B))
            _showBotMarks = !_showBotMarks;
        var canInteractWithBoard = !IsViewingHistory && !_showHelp && _preImpactTerrain is null && IsHumanTurn && !promotionReady;
        if (canInteractWithBoard && _model.MinesweeperEnabled && Pressed(keyboard, Keys.X)) CycleScoutPattern();
        if (canInteractWithBoard && _model.MinesweeperEnabled && Pressed(keyboard, Keys.S)) Scout();
        UpdateMovementFilters(keyboard);
        if (!promotionReady && Pressed(keyboard, Keys.Q)) _world.Yaw -= MathHelper.PiOver2;
        if (Pressed(keyboard, Keys.E)) _world.Yaw += MathHelper.PiOver2;
        var forward = new Vector3(MathF.Sin(_world.Yaw), -MathF.Cos(_world.Yaw), 0);
        var right = new Vector3(MathF.Cos(_world.Yaw), MathF.Sin(_world.Yaw), 0);
        var travel = forward * ((keyboard.IsKeyDown(Keys.W) ? 1 : 0) - (keyboard.IsKeyDown(Keys.S) ? 1 : 0)) +
                     right * ((keyboard.IsKeyDown(Keys.D) ? 1 : 0) - (keyboard.IsKeyDown(Keys.A) ? 1 : 0));
        if (travel.LengthSquared() > 1f) travel.Normalize();
        var vertical = (keyboard.IsKeyDown(Keys.Space) ? 1f : 0f) -
                       (keyboard.IsKeyDown(Keys.LeftShift) || keyboard.IsKeyDown(Keys.RightShift) ? 1f : 0f);
        _world.CameraTargetOffset += (travel + Vector3.UnitZ * vertical) * elapsed * 7f;
        if (canInteractWithBoard && Pressed(keyboard, Keys.Tab))
            SelectNextPiece(keyboard.IsKeyDown(Keys.LeftShift) || keyboard.IsKeyDown(Keys.RightShift));

        if (mouse.MiddleButton == ButtonState.Pressed && _oldMouse.MiddleButton == ButtonState.Released)
            _depthFocus = !_depthFocus;
        var wheel = mouse.ScrollWheelValue - _oldMouse.ScrollWheelValue;
        if (wheel != 0)
        {
            if (_depthFocus) _selectedDepth = Math.Clamp(_selectedDepth + Math.Sign(wheel), 0, TerrariumModel.BoardHeight - 2);
            else _world.Zoom = MathHelper.Clamp(_world.Zoom * MathF.Pow(1.12f, Math.Sign(wheel)), .55f, 2.5f);
        }
        _world.LayerFocus = _depthFocus;
        _world.FocusLayer = _selectedDepth;

        var mousePoint = ToVirtualPoint(mouse.Position);
        if (mouse.RightButton == ButtonState.Pressed && _oldMouse.RightButton == ButtonState.Released)
        {
            _mousePanning = !_mousePanning;
            _dragLast = mousePoint;
        }
        if (_mousePanning && mousePoint.X >= 0 && _oldMouse != default &&
            mouse.LeftButton == ButtonState.Released)
        {
            var delta = mousePoint - _dragLast;
            _world.Yaw -= delta.X * .009f;
            _world.ElevationDegrees = MathHelper.Clamp(_world.ElevationDegrees + delta.Y * .18f, -90f, 90f);
        }
        if (_mousePanning) _dragLast = mousePoint;
        if (mouse.LeftButton == ButtonState.Pressed && _oldMouse.LeftButton == ButtonState.Released)
        {
            _leftPressArmed = true;
            _worldPress = mousePoint.X is >= 0 and < 1050 && mousePoint.Y is >= 0 and < WindowHeight;
            _cameraDragging = false;
            _dragStart = mousePoint;
            _dragLast = mousePoint;
        }
        if (mouse.LeftButton == ButtonState.Pressed && _leftPressArmed && _worldPress && mousePoint.X >= 0)
        {
            var total = mousePoint - _dragStart;
            if (total.X * total.X + total.Y * total.Y > 20) _cameraDragging = true;
            if (_cameraDragging)
            {
                var delta = mousePoint - _dragLast;
                _world.Yaw -= delta.X * .009f;
                _world.ElevationDegrees = MathHelper.Clamp(_world.ElevationDegrees + delta.Y * .18f, -90f, 90f);
            }
            _dragLast = mousePoint;
        }
        if (mouse.LeftButton == ButtonState.Released && _oldMouse.LeftButton == ButtonState.Pressed)
        {
            if (_leftPressArmed && !_cameraDragging)
                HandleClick(new Point(525, 450), IsSplitting(keyboard));
            _leftPressArmed = false;
            _cameraDragging = false;
        }
        UpdateBot(elapsed);

        _oldKeyboard = keyboard;
        _oldMouse = mouse;
        base.Update(gameTime);
    }

    private bool Pressed(KeyboardState current, Keys key) => current.IsKeyDown(key) && !_oldKeyboard.IsKeyDown(key);

    private void UpdateHistoryKeys(KeyboardState keyboard, float elapsed)
    {
        var direction = (keyboard.IsKeyDown(Keys.Right) ? 1 : 0) - (keyboard.IsKeyDown(Keys.Left) ? 1 : 0);
        if (direction != _historyDirection)
        {
            _historyDirection = direction;
            _historyHeldSeconds = 0;
            _historyRepeatRemaining = .3f;
            if (direction != 0) StepHistory(direction);
            return;
        }
        if (direction == 0) return;

        _historyHeldSeconds += elapsed;
        _historyRepeatRemaining -= elapsed;
        if (_historyRepeatRemaining > 0) return;
        StepHistory(direction);
        _historyRepeatRemaining = _historyHeldSeconds >= .85f ? .055f : .095f;
    }

    private void StepHistory(int direction)
    {
        var latest = _model.MoveCount;
        var current = IsViewingHistory ? _viewedMove : latest;
        var next = Math.Clamp(current + direction, 0, latest);
        if (next == current) return;
        if (next == latest)
        {
            ReturnToLivePosition();
            return;
        }

        ClearTransition();
        _movementFilterOwners.Clear();
        _viewedMove = next;
        _historyPosition = _model.HistoricalPosition(next);
    }

    private void ReturnToLivePosition() => _historyPosition = null;

    private void UpdateMovementFilters(KeyboardState keyboard)
    {
        if (!IsActive)
        {
            _movementFilterOwners.Clear();
            return;
        }
        foreach (var (key, numpad, _, _) in MovementFilters)
        {
            UpdateMovementFilterKey(keyboard, key);
            UpdateMovementFilterKey(keyboard, numpad);
        }
    }

    private void UpdateMovementFilterKey(KeyboardState keyboard, Keys key)
    {
        if (!keyboard.IsKeyDown(key)) _movementFilterOwners.Remove(key);
        else if (Pressed(keyboard, key) && !IsViewingHistory && IsHumanTurn && !_showHelp && _model.PendingPromotionPieceId is null)
            _movementFilterOwners[key] = _model.Turn;
    }

    private MovementFilter ActiveMovementFilter()
    {
        var active = MovementFilter.All;
        foreach (var (key, numpad, _, filter) in MovementFilters)
        {
            if ((_movementFilterOwners.TryGetValue(key, out var owner) && owner == _model.Turn) ||
                (_movementFilterOwners.TryGetValue(numpad, out owner) && owner == _model.Turn))
                active |= filter;
        }
        return active.HasFlag(MovementFilter.True3D) ? MovementFilter.True3D : active;
    }

    private Point ToVirtualPoint(Point screenPoint)
    {
        var bounds = AspectFitRectangle(GraphicsDevice.PresentationParameters.BackBufferWidth,
            GraphicsDevice.PresentationParameters.BackBufferHeight);
        if (bounds.Width <= 0 || bounds.Height <= 0 || !bounds.Contains(screenPoint)) return new Point(-10_000, -10_000);
        var x = (screenPoint.X - bounds.X) * WindowWidth / (float)bounds.Width;
        var y = (screenPoint.Y - bounds.Y) * WindowHeight / (float)bounds.Height;
        return new Point((int)x, (int)y);
    }

    private static Rectangle AspectFitRectangle(int width, int height)
    {
        if (width <= 0 || height <= 0) return Rectangle.Empty;
        var scale = Math.Min(width / (float)WindowWidth, height / (float)WindowHeight);
        var fittedWidth = Math.Max(1, (int)(WindowWidth * scale));
        var fittedHeight = Math.Max(1, (int)(WindowHeight * scale));
        return new Rectangle((width - fittedWidth) / 2, (height - fittedHeight) / 2, fittedWidth, fittedHeight);
    }

    private void ResetGame()
    {
        _matchMode = MatchMode.PlayerVsBot;
        _model.Reset();
        _movementFilterOwners.Clear();
        ReturnToLivePosition();
        _positionVersion++;
        _botDelayRemaining = BotMoveDelay;
        _botMoveUnavailable = false;
        ClearTransition();
    }

    private void ToggleMinesweeper()
    {
        _model.SetMinesweeperEnabled(!_model.MinesweeperEnabled);
        _movementFilterOwners.Clear();
        ReturnToLivePosition();
        _positionVersion++; _botDelayRemaining = BotMoveDelay; _botMoveUnavailable = false; _scoutPatternIndex = 0; ClearTransition();
    }

    private IReadOnlyList<string> ScoutPatterns => _model.ScoutPatterns();
    private void CycleScoutPattern()
    {
        var patterns = ScoutPatterns; if (patterns.Count == 0) return;
        _scoutPatternIndex = (_scoutPatternIndex + 1) % patterns.Count;
        _model.SetMessage($"Scout pattern: {patterns[_scoutPatternIndex]}. Press S to scan for free.");
    }

    private void Scout()
    {
        var patterns = ScoutPatterns; if (patterns.Count == 0) return;
        _scoutPatternIndex %= patterns.Count;
        if (_model.Scout(patterns[_scoutPatternIndex]) is not null) _positionVersion++;
    }

    private void SetMatchMode(MatchMode mode)
    {
        if (IsViewingHistory || _matchMode == mode) return;
        _matchMode = mode;
        _movementFilterOwners.Clear();
        // Changing who controls each side must not alter the board or history.
        // Versioning invalidates any search started under the previous mode.
        _positionVersion++;
        _botDelayRemaining = BotMoveDelay;
        _botMoveUnavailable = false;
        if (_model.PendingPromotionPieceId is not null && IsBotTurn)
            _model.Promote(PieceKind.Queen);
    }

    private void Undo()
    {
        if (IsViewingHistory || !_model.Undo()) return;

        // From the player's turn, undo both the bot reply and the player's
        // preceding move. During the bot's delay, a single undo is sufficient.
        if (_matchMode == MatchMode.PlayerVsBot && IsBotTurn) _model.Undo();
        _positionVersion++;
        _botDelayRemaining = BotMoveDelay;
        _botMoveUnavailable = false;
        ClearTransition();
    }

    private void ClearTransition()
    {
        _falls.Clear();
        _terrainBreaks.Clear();
        _pieceRemovals.Clear();
        _preImpactTerrain = null;
        _preImpactMines = null;
        _preImpactClues = null;
        _preImpactPieces = null;
    }

    private void CompletePromotion(PieceKind kind)
    {
        if (!_model.Promote(kind)) return;
        _positionVersion++;
        _botDelayRemaining = BotMoveDelay;
        _botMoveUnavailable = false;
    }

    private void UpdateBot(float elapsed)
    {
        if (IsViewingHistory || _showHelp || _preImpactTerrain is not null) return;
        if (_botSearch is not null)
        {
            if (!_botSearch.IsCompleted) return;

            BotMove? completedMove;
            try
            {
                completedMove = _botSearch.GetAwaiter().GetResult();
            }
            catch (Exception exception)
            {
                _botMoveUnavailable = true;
                _model.SetMessage($"Bot search failed: {exception.Message}");
                _botSearch = null;
                return;
            }
            _botSearch = null;

            // Reset/undo may have replaced the position while the background
            // search was running. Never apply a result to a different state.
            if (_botSearchVersion != _positionVersion || !IsBotTurn)
            {
                _botDelayRemaining = BotMoveDelay;
                return;
            }

            if (completedMove is null)
            {
                _botMoveUnavailable = true;
                _model.SetMessage($"{_model.Turn} bot has no legal move.");
                return;
            }

            ExecuteBotMove(completedMove.Value);
            return;
        }

        if (!IsBotTurn)
        {
            _botDelayRemaining = BotMoveDelay;
            _botMoveUnavailable = false;
            return;
        }
        if (_botMoveUnavailable) return;

        _botDelayRemaining -= elapsed;
        if (_botDelayRemaining > 0) return;
        _bot.ScoutAndMark(_model);
        _positionVersion++;
        var searchPosition = _model.CloneForBotSearch();
        _botSearchVersion = _positionVersion;
        _botSearch = Task.Run(() => _bot.ChooseMove(searchPosition));
    }

    private void ExecuteBotMove(BotMove move)
    {
        var moving = _model.Pieces.First(piece => piece.Id == move.PieceId);
        var from = moving.Position;
        var terrainBefore = (bool[,,])_model.Solids.Clone();
        var minesBefore = (bool[,,])_model.Mines.Clone();
        var cluesBefore = new HashSet<Int3>(_model.RevealedClues);
        var piecesBefore = _model.Pieces.Select(piece => piece.Clone()).ToList();
        _model.SetPlane(move.Plane);
        _model.Select(move.PieceId);
        if (_model.TryMove(move.Target, move.Split))
        {
            if (_model.PendingPromotionPieceId is not null) _model.Promote(PieceKind.Queen);
            _positionVersion++;
            StartTransition(moving, from, terrainBefore, minesBefore, cluesBefore, piecesBefore);
        }
        _botDelayRemaining = BotMoveDelay;
    }

    private void SelectNextPiece(bool backwards)
    {
        var own = _model.Pieces.Where(p => p.Side == _model.Turn).OrderBy(p => p.Id).ToList();
        if (own.Count == 0) return;
        var current = own.FindIndex(p => p.Id == _model.SelectedId);
        current = backwards ? (current <= 0 ? own.Count - 1 : current - 1) : (current + 1) % own.Count;
        _model.Select(own[current].Id);
    }

    private bool IsSplitting(KeyboardState keyboard) => TerrariumModel.CanSplit(_model.Selected) &&
        (keyboard.IsKeyDown(Keys.LeftShift) || keyboard.IsKeyDown(Keys.RightShift));

    private void ToggleControls()
    {
        if (_showHelp) _showHelp = false;
        else _showControls = !_showControls;
    }

    private void HandleClick(Point point, bool split)
    {
        if (_showHelp)
        {
            if (RulesBackButton.Contains(point)) _showHelp = false;
            return;
        }
        if (ControlsButton.Contains(point)) { ToggleControls(); return; }
        if (IsViewingHistory)
        {
            if (PreviousMoveButton.Contains(point)) { StepHistory(-1); return; }
            if (NextMoveButton.Contains(point)) { StepHistory(1); return; }
        }
        else if (HistoryButton.Contains(point)) { StepHistory(-1); return; }
        if (_preImpactTerrain is not null) return;
        if (!IsViewingHistory && _model.PendingPromotionPieceId is not null)
        {
            for (var i = 0; i < _promotionButtons.Length; i++)
            {
                if (!_promotionButtons[i].Contains(point)) continue;
                CompletePromotion(PromotionKinds[i]);
                return;
            }
            return;
        }
        if (MinesButton.Contains(point)) { ToggleMinesweeper(); return; }
        if (RestartButton.Contains(point)) { ResetGame(); return; }
        if (_showControls && ControlsPanel.Contains(point)) { HandleControlsClick(point); return; }

        if (IsViewingHistory || !IsHumanTurn || point.X is < 0 or >= 1050) return;

        if (_model.Selected is not null)
        {
            var moves = _model.MoveOptions(ActiveMovementFilter(), split);
            var target = _world.PickMove(_model, moves, point.ToVector2(), split);
            if (target is { } destination)
            {
                var moving = _model.Selected!;
                var from = moving.Position;
                var terrainBefore = (bool[,,])_model.Solids.Clone();
                var minesBefore = (bool[,,])_model.Mines.Clone();
                var cluesBefore = new HashSet<Int3>(_model.RevealedClues);
                var piecesBefore = _model.Pieces.Select(piece => piece.Clone()).ToList();
                _model.SetPlane(destination.Plane);
                if (_model.TryMove(destination.Target, split))
                {
                    _positionVersion++;
                    StartTransition(moving, from, terrainBefore, minesBefore, cluesBefore, piecesBefore);
                }
                return;
            }
        }

        var clickedPiece = FindClickedPiece(point);
        var clickedCell = FindClickedCell(point);
        if (clickedPiece is { } pieceHit && (clickedCell is null || pieceHit.Distance < clickedCell.Value.Distance))
            _model.Select(pieceHit.Piece.Id);
        else if (!TryToggleCellMark(clickedCell, false)) _model.ClearSelection();
    }

    private void HandleControlsClick(Point point)
    {
        for (var i = 0; i < _modeButtons.Length; i++)
        {
            if (!_modeButtons[i].Contains(point)) continue;
            SetMatchMode((MatchMode)i);
            return;
        }
        if (UndoButton.Contains(point)) Undo();
        else if (DepthFocusButton.Contains(point)) _depthFocus = !_depthFocus;
        else if (RulesButton.Contains(point)) _showHelp = true;
        else if (_model.MinesweeperEnabled)
        {
            if (MarksButton.Contains(point)) _showBotMarks = !_showBotMarks;
            else if (!IsViewingHistory && IsHumanTurn && ScoutPatternButton.Contains(point)) CycleScoutPattern();
            else if (!IsViewingHistory && IsHumanTurn && ScanButton.Contains(point)) Scout();
        }
    }

    private (ChessPiece Piece, float Distance)? FindClickedPiece(Point point) =>
        _world.PickPiece(point.ToVector2(), _model.Pieces);

    private void HandleRightClick(Point point)
    {
        if (IsViewingHistory || _showHelp || _preImpactTerrain is not null || point.X is < 0 or >= 1050 || !IsHumanTurn) return;
        var clickedPiece = FindClickedPiece(point);
        var clickedCell = FindClickedCell(point);
        if (clickedPiece is { } pieceHit && (clickedCell is null || pieceHit.Distance < clickedCell.Value.Distance) ||
            !TryToggleCellMark(clickedCell, true))
            _model.ClearSelection();
    }

    private bool TryToggleCellMark((Int3 Cell, float Distance)? clicked, bool mineFlag)
    {
        if (!_model.MinesweeperEnabled) return false;
        return clicked is { } target && _model.ToggleCellMark(target.Cell, mineFlag);
    }

    private (Int3 Cell, float Distance)? FindClickedCell(Point point) =>
        _world.PickCell(point.ToVector2(), _model.Solids, _model.Pieces);

    private void StartTransition(ChessPiece moving, Int3 moveFrom, bool[,,] terrainBefore, bool[,,] minesBefore,
        HashSet<Int3> cluesBefore, List<ChessPiece> piecesBefore)
    {
        var movingId = moving.Id;
        var splitStep = _model.LastFalls.FirstOrDefault(fall => fall.StartsWithMove &&
            fall.Kind == PieceKind.General && fall.PieceId != moving.Id);
        if (splitStep is not null)
        {
            var original = piecesBefore.First(piece => piece.Id == movingId);
            piecesBefore.Add(new ChessPiece { Id = splitStep.PieceId, Side = original.Side, Kind = PieceKind.General,
                Position = moveFrom, GeneralComponents = original.GeneralComponents ^ moving.GeneralComponents });
            original.GeneralComponents = moving.GeneralComponents;
            movingId = splitStep.PieceId;
        }

        _falls.Clear();
        _terrainBreaks.Clear();
        _pieceRemovals.Clear();
        _preImpactTerrain = terrainBefore;
        _preImpactMines = minesBefore;
        _preImpactClues = cluesBefore;
        _preImpactPieces = piecesBefore;
        _transitionElapsed = 0;
        var delays = new Dictionary<int, float>();
        var impactEnds = new Dictionary<(int PieceId, Int3 Contact), float>();

        var firstFall = _model.LastFalls.FirstOrDefault(fall => fall.PieceId == movingId);
        var survivingMover = _model.Pieces.FirstOrDefault(piece => piece.Id == movingId);
        var moveTo = firstFall?.From ?? survivingMover?.Position ?? moveFrom;
        var moveDuration = 0f;
        if (moveFrom != moveTo)
        {
            var travel = Math.Abs(moveTo.X - moveFrom.X) + Math.Abs(moveTo.Y - moveFrom.Y) + Math.Abs(moveTo.Z - moveFrom.Z);
            moveDuration = .20f + travel * .045f;
            _falls.Add(new FallVisual
            {
                Fall = new PieceFallEvent(movingId, piecesBefore.First(p => p.Id == movingId).Side,
                    piecesBefore.First(p => p.Id == movingId).Kind, moveFrom, moveTo, false),
                Duration = moveDuration
            });
            delays[movingId] = moveDuration;
        }
        foreach (var fall in _model.LastFalls)
        {
            var distance = Math.Max(1, Math.Abs(fall.From.X - fall.To.X) +
                Math.Abs(fall.From.Y - fall.To.Y) + Math.Abs(fall.From.Z - fall.To.Z));
            var delay = fall.StartsWithMove ? delays.GetValueOrDefault(fall.PieceId)
                : Math.Max(moveDuration, delays.GetValueOrDefault(fall.PieceId));
            if (fall.AfterContact is { } contact)
                delay = Math.Max(delay, impactEnds.GetValueOrDefault(contact));
            var duration = fall.StartsWithMove ? .20f + distance * .045f : .24f + distance * .07f;
            _falls.Add(new FallVisual { Fall = fall, Delay = delay, Duration = duration });
            delays[fall.PieceId] = delay + duration;
            if (fall.StartsWithMove && fall.PieceId == movingId) moveDuration = delay + duration;
            impactEnds[(fall.PieceId, fall.To)] = delay + duration;
        }
        _impactTime = Math.Max(.08f, _falls.Count == 0 ? .08f : _falls.Max(fall => fall.Delay + fall.Duration));
        var contactBreakCounts = new Dictionary<(int?, Int3), int>();
        var contactTimes = new Dictionary<(int?, Int3), float>();
        foreach (var terrainBreak in _model.LastTerrainChanges)
        {
            var candidates = _falls.Where(animation => animation.Fall.PieceId == terrainBreak.PieceId).ToList();
            var contact = candidates.FirstOrDefault(animation => animation.Fall.To == terrainBreak.Contact) ??
                candidates.FirstOrDefault(animation => animation.Fall.To.Z <= terrainBreak.Contact.Z + 1) ?? candidates.LastOrDefault();
            var key = (terrainBreak.PieceId, terrainBreak.Contact);
            var stagger = contactBreakCounts.GetValueOrDefault(key) * .045f;
            contactBreakCounts[key] = contactBreakCounts.GetValueOrDefault(key) + 1;
            var contactAt = contact is not null ? contact.Delay + contact.Duration * .9f :
                terrainBreak.PieceId == movingId ? Math.Max(.04f, moveDuration * .9f) : _impactTime;
            contactTimes.TryAdd(key, contactAt);
            var at = contactAt + stagger;
            _terrainBreaks.Add(new TerrainBreakVisual { Cell = terrainBreak.Cell, Solid = terrainBreak.Solid, At = at });
        }
        foreach (var removal in _model.LastPieceRemovals)
        {
            var key = (removal.SourcePieceId, removal.Contact);
            var at = contactTimes.GetValueOrDefault(key);
            if (at <= 0)
            {
                var candidates = _falls.Where(animation => animation.Fall.PieceId == removal.SourcePieceId).ToList();
                var contact = candidates.FirstOrDefault(animation => animation.Fall.To == removal.Contact) ??
                    candidates.FirstOrDefault(animation => animation.Fall.To.Z <= removal.Contact.Z + 1) ?? candidates.LastOrDefault();
                at = contact is not null ? contact.Delay + contact.Duration * .9f :
                    removal.SourcePieceId == movingId ? Math.Max(.04f, moveDuration * .9f) : _impactTime;
            }
            _pieceRemovals.Add(new PieceRemovalVisual { PieceId = removal.PieceId, At = at });
        }
        if (_terrainBreaks.Count > 0) _impactTime = Math.Max(_impactTime, _terrainBreaks.Max(change => change.At + .08f));
        if (_pieceRemovals.Count > 0) _impactTime = Math.Max(_impactTime, _pieceRemovals.Max(removal => removal.At + .08f));
    }

    private FallVisual? ActiveFall(int pieceId)
    {
        var candidates = _falls.Where(fall => fall.Fall.PieceId == pieceId).OrderBy(fall => fall.Delay).ToList();
        return candidates.LastOrDefault(fall => _transitionElapsed >= fall.Delay) ?? candidates.FirstOrDefault();
    }

    private Vector3 AnimatedPosition(FallVisual animation)
    {
        var t = animation.ProgressAt(_transitionElapsed);
        var from = new Vector3(animation.Fall.From.X, animation.Fall.From.Y, animation.Fall.From.Z);
        var to = new Vector3(animation.Fall.To.X, animation.Fall.To.Y, animation.Fall.To.Z);
        var position = Vector3.Lerp(from, to, t * t);
        if (!animation.Fall.Perished && t > .78f)
            position.Z += MathF.Sin((t - .78f) / .22f * MathF.PI) * .16f;
        return position;
    }

    private List<RenderPiece> RenderPieces()
    {
        if (_historyPosition is { } historicalPosition)
            return historicalPosition.Pieces.Select(piece => new RenderPiece(piece,
                new Vector3(piece.Position.X, piece.Position.Y, piece.Position.Z), 1f)).ToList();

        var result = new List<RenderPiece>();
        foreach (var piece in _model.Pieces)
        {
            var animation = ActiveFall(piece.Id);
            var position = animation is null ? new Vector3(piece.Position.X, piece.Position.Y, piece.Position.Z) : AnimatedPosition(animation);
            var visualPiece = piece;
            var before = _preImpactPieces?.FirstOrDefault(candidate => candidate.Id == piece.Id);
            if (before is not null) visualPiece = before;
            result.Add(new RenderPiece(visualPiece, position, 1f));
        }
        var finalIds = _model.Pieces.Select(piece => piece.Id).ToHashSet();
        foreach (var pieceId in _falls.Select(fall => fall.Fall.PieceId).Distinct().Where(pieceId => !finalIds.Contains(pieceId)))
        {
            if (_pieceRemovals.Any(removal => removal.PieceId == pieceId && removal.Applied)) continue;
            var animation = ActiveFall(pieceId);
            if (animation is null) continue;
            var before = _preImpactPieces?.FirstOrDefault(piece => piece.Id == pieceId);
            var ghost = new ChessPiece { Id = animation.Fall.PieceId, Side = animation.Fall.Side, Kind = animation.Fall.Kind, Position = animation.Fall.To };
            var opacity = animation.Fall.Perished ? 1f - MathF.Pow(animation.ProgressAt(_transitionElapsed), 3) : 1f;
            result.Add(new RenderPiece(before ?? ghost, AnimatedPosition(animation), opacity));
        }
        if (_preImpactPieces is not null)
        {
            var animatedIds = _falls.Select(fall => fall.Fall.PieceId).ToHashSet();
            foreach (var piece in _preImpactPieces.Where(piece => !finalIds.Contains(piece.Id) && !animatedIds.Contains(piece.Id)))
                result.Add(new RenderPiece(piece, new Vector3(piece.Position.X, piece.Position.Y, piece.Position.Z), 1f));
        }
        return result;
    }

    protected override void Draw(GameTime gameTime)
    {
        GraphicsDevice.SetRenderTarget(_sceneTarget);
        GraphicsDevice.Viewport = new Viewport(0, 0, WindowWidth, WindowHeight);
        GraphicsDevice.Clear(new Color(7, 11, 20));
        DrawBackdrop();
        var split = IsSplitting(_oldKeyboard);
        var filter = ActiveMovementFilter();
        var legalMoves = !IsViewingHistory && !_showHelp && _preImpactTerrain is null && IsHumanTurn
            ? _model.MoveOptions(filter, split) : Array.Empty<MoveOption>();
        Vector2? hoverPoint = IsActive && !_cameraDragging ? new Vector2(525, 450) : null;
        _world.Draw(_historyPosition ?? _model, _preImpactTerrain, _preImpactMines, _preImpactClues,
            RenderPieces(), legalMoves, _showBotMarks, hoverPoint, split);
        DrawInterface(split, filter);

        GraphicsDevice.SetRenderTarget(null);
        GraphicsDevice.Clear(new Color(3, 6, 12));
        var destination = AspectFitRectangle(GraphicsDevice.PresentationParameters.BackBufferWidth,
            GraphicsDevice.PresentationParameters.BackBufferHeight);
        _spriteBatch.Begin(samplerState: SamplerState.LinearClamp);
        _spriteBatch.Draw(_sceneTarget, destination, Color.White);
        _spriteBatch.End();
        _spriteBatch.Begin(samplerState: SamplerState.PointClamp);
        DrawCrosshair(destination);
        _spriteBatch.End();
        base.Draw(gameTime);
    }

    private void DrawCrosshair(Rectangle destination)
    {
        var cx = destination.X + destination.Width / 2;
        var cy = destination.Y + destination.Height / 2;
        var scale = destination.Width / (float)WindowWidth;
        var gap = Math.Max(3, (int)(5 * scale));
        var length = Math.Max(7, (int)(10 * scale));
        var color = new Color(238, 226, 200);
        _spriteBatch.Draw(_pixel, new Rectangle(cx - length, cy, length - gap, Math.Max(1, (int)scale)), color);
        _spriteBatch.Draw(_pixel, new Rectangle(cx + gap, cy, length - gap, Math.Max(1, (int)scale)), color);
        _spriteBatch.Draw(_pixel, new Rectangle(cx, cy - length, Math.Max(1, (int)scale), length - gap), color);
        _spriteBatch.Draw(_pixel, new Rectangle(cx, cy + gap, Math.Max(1, (int)scale), length - gap), color);
    }

    private Texture2D CreateCursorTexture()
    {
        string[] pixels =
        [
            "X...................",
            "XX..................",
            "XOX.................",
            "XOOX................",
            "XOOOX...............",
            "XOOOOX..............",
            "XOOOOOX.............",
            "XOOOOOOX............",
            "XOOOOOOOX...........",
            "XOOOOOOOOX..........",
            "XOOOOOOOOOX.........",
            "XOOOOOOOOOOX........",
            "XOOOOOOXXXXXX.......",
            "XOOOXOOX............",
            "XOOX.XOOX...........",
            "XXX..XOOX...........",
            "XX....XOOX..........",
            "......XOOX..........",
            ".......XX..........."
        ];
        var texture = new Texture2D(GraphicsDevice, pixels[0].Length, pixels.Length);
        var colors = new Color[texture.Width * texture.Height];
        for (var y = 0; y < texture.Height; y++)
        for (var x = 0; x < texture.Width; x++)
            colors[y * texture.Width + x] = pixels[y][x] switch
            {
                'X' => new Color(3, 8, 14),
                'O' => new Color(238, 226, 200),
                _ => Color.Transparent
            };
        texture.SetData(colors);
        return texture;
    }

    private void DrawSoftwareCursor(Point position)
    {
        var width = GraphicsDevice.PresentationParameters.BackBufferWidth;
        var height = GraphicsDevice.PresentationParameters.BackBufferHeight;
        if (!IsActive || position.X < 0 || position.Y < 0 || position.X >= width || position.Y >= height) return;

        // Keep the pointer a consistent physical size at any fullscreen or
        // resized-window resolution. PointClamp preserves its crisp outline.
        _spriteBatch.Draw(_cursor, position.ToVector2(), null, Color.White, 0f,
            Vector2.Zero, 1.35f, SpriteEffects.None, 0f);
    }

    private void DrawBackdrop()
    {
        _spriteBatch.Begin();
        _spriteBatch.Draw(_pixel, new Rectangle(0, 0, 1050, 900), new Color(8, 13, 24));
        for (var i = 0; i < 22; i++)
        {
            var x = 24 + i * 193 % 990; var y = 19 + i * 107 % 845;
            _spriteBatch.Draw(_pixel, new Rectangle(x, y, i % 4 == 0 ? 2 : 1, i % 4 == 0 ? 2 : 1), new Color(67, 222, 214, 72));
        }
        _spriteBatch.Draw(_pixel, new Rectangle(1050, 0, 390, 900), new Color(13, 19, 31));
        _spriteBatch.Draw(_pixel, new Rectangle(1050, 0, 2, 900), new Color(45, 211, 198, 90));
        _spriteBatch.End();
    }

    private void DrawInterface(bool split, MovementFilter filter)
    {
        _spriteBatch.Begin(samplerState: SamplerState.PointClamp);
        DrawText("TERRARIUM", new Vector2(1090, 27), new Color(82, 241, 216), .88f);
        DrawText("GLADIATORS", new Vector2(1090, 58), new Color(236, 226, 200), .88f);
        DrawSmallButton(ControlsButton, _showControls ? "X" : "...");

        var shownPosition = _historyPosition ?? _model;
        var drawReason = shownPosition.DrawReason;
        var sideColor = drawReason is not null || shownPosition.Turn == Side.White ? new Color(238, 224, 191) : new Color(239, 98, 118);
        var headline = shownPosition.Winner is { } winner
            ? $"{winner.ToString().ToUpper()} WINS"
            : drawReason is not null ? "DRAW"
            : $"{shownPosition.Turn.ToString().ToUpper()} {(!IsViewingHistory && IsBotTurn ? "BOT THINKING" : "TO MOVE")}";
        DrawText(headline, new Vector2(1090, 110), sideColor, .78f);
        if (drawReason is not null)
            DrawText(drawReason, new Vector2(1090, 135), new Color(179, 197, 194), .55f);
        else if (shownPosition.KingTurnsRemaining is { } turnsRemaining)
        {
            var goal = shownPosition.Pieces.Any(piece => piece.Kind == PieceKind.King && piece.Promoted)
                ? "to mate" : "to promote";
            DrawText($"50 moves per side {goal} · {turnsRemaining} turns left", new Vector2(1090, 135),
                new Color(132, 165, 165), .42f);
        }
        DrawSmallButton(MinesButton, $"MINESWEEPER: {(_model.MinesweeperEnabled ? "ON" : "OFF")}");
        if (IsViewingHistory)
        {
            DrawSmallButton(PreviousMoveButton, "BACK", _viewedMove > 0);
            DrawSmallButton(NextMoveButton, _viewedMove + 1 == _model.MoveCount ? "LIVE" : "NEXT");
            DrawText($"MOVE {_viewedMove} / {_model.MoveCount}", new Vector2(1090, 258), new Color(119, 150, 155), .40f);
        }
        else DrawSmallButton(HistoryButton, "MOVE HISTORY", _model.MoveCount > 0);
        DrawSmallButton(RestartButton, "RESTART");

        if (_showControls) DrawControlsPanel(split, filter);
        if (_showHelp) DrawHelpOverlay();
        else if (!IsViewingHistory && _model.PendingPromotionPieceId is not null && _preImpactTerrain is null) DrawPromotionOverlay();
        _spriteBatch.End();
    }

    private void DrawControlsPanel(bool split, MovementFilter filter)
    {
        DrawPanel(ControlsPanel);
        var muted = new Color(119, 150, 155);
        DrawText("GAME CONTROLS", new Vector2(1090, 294), new Color(82, 241, 216), .61f);
        for (var i = 0; i < _modeButtons.Length; i++)
            DrawModeButton(_modeButtons[i], ModeLabels[i], (int)_matchMode == i);

        var selection = (_historyPosition ?? _model).Selected switch
        {
            null => "No piece selected",
            { Kind: PieceKind.General } general =>
                $"General {TerrariumModel.GeneralComponentId(general.GeneralComponents)}{(general.Promoted ? " / LOCKED" : "")}  ·  {TerrariumModel.CellName(general.Position)}",
            var piece => $"{piece.Kind}{(piece.Promoted ? " / TRUE 3D" : piece.PawnOrigin ? " / RETURN HOME" : "")}  ·  {TerrariumModel.CellName(piece.Position)}"
        };
        DrawText(selection, new Vector2(1090, 372), new Color(139, 170, 173), .55f);

        DrawText("MOVE FILTERS (HOLD)", new Vector2(1090, 401), muted, .48f);
        if (!IsViewingHistory && TerrariumModel.CanSplit(_model.Selected))
            DrawText(split ? "CHOOSE SPLIT DESTINATION" : "SHIFT-CLICK TO SPLIT", new Vector2(1221, 403),
                split ? new Color(82, 241, 216) : new Color(129, 162, 167), .40f);
        for (var i = 0; i < MovementFilters.Length; i++)
            DrawFilterChip(_filterChips[i], MovementFilters[i].Label, filter.HasFlag(MovementFilters[i].Filter), i + 1);
        DrawText("TEAL safe   ·   AMBER dig/crater   ·   RED capture/fatal", new Vector2(1090, 479), muted, .38f);

        var status = IsViewingHistory ? "Press or hold Left and Right to browse moves. Esc returns to the live position." : _model.Message;
        DrawWrapped(status, new Rectangle(1090, 514, 282, 82), new Color(206, 214, 202), .53f, 19);
        if (_model.MinesweeperEnabled)
        {
            DrawSmallButton(MarksButton, $"B  MARKS: {(_showBotMarks ? "ON" : "OFF")}");
            var patterns = IsViewingHistory ? Array.Empty<string>() : ScoutPatterns;
            if (patterns.Count > 0)
            {
                DrawSmallButton(ScoutPatternButton, $"X  {patterns[_scoutPatternIndex % patterns.Count].ToUpper()}");
                DrawSmallButton(ScanButton, "S  SCAN");
            }
        }

        DrawText($"CAMERA  {_world.ElevationDegrees:00}°   ·   ZOOM {_world.Zoom * 100:000}%", new Vector2(1090, 689), muted, .43f);
        DrawSmallButton(DepthFocusButton, _depthFocus ? $"LAYER FOCUS: Z{_selectedDepth:00}–{_selectedDepth + 1:00}" : "LAYER FOCUS: OFF");
        DrawText(_depthFocus ? "Wheel to select depth" : "WASD move · Space/Shift fly", new Vector2(1090, 756), muted, .43f);
        DrawText(_mousePanning ? "RMB: mouse pan ON · Wheel zoom" : "RMB: mouse pan OFF · Wheel zoom", new Vector2(1090, 779), muted, .43f);
        DrawSmallButton(UndoButton, "U  UNDO", !IsViewingHistory && _model.MoveCount > 0);
        DrawSmallButton(RulesButton, "RULES");
    }

    private void DrawPromotionOverlay()
    {
        _spriteBatch.Draw(_pixel, new Rectangle(0, 0, 1050, 900), new Color(2, 5, 11, 205));
        var panel = new Rectangle(155, 314, 742, 292);
        _spriteBatch.Draw(_pixel, panel, new Color(16, 25, 39));
        Border(panel, new Color(242, 179, 87), 2);
        DrawText("CHOOSE YOUR PROMOTION", new Vector2(246, 351), new Color(242, 179, 87), 1.02f);
        DrawText("Choose a piece, then return it home to awaken true-3D movement.", new Vector2(245, 401), new Color(169, 190, 188), .58f);
        for (var i = 0; i < _promotionButtons.Length; i++)
        {
            var rect = _promotionButtons[i];
            _spriteBatch.Draw(_pixel, rect, new Color(28, 49, 59));
            Border(rect, new Color(77, 208, 190), 1);
            var key = PromotionKinds[i] == PieceKind.Knight ? "N" : PromotionKinds[i].ToString()[0].ToString();
            DrawText(PromotionKinds[i].ToString().ToUpper(), new Vector2(rect.X + 18, rect.Y + 15), new Color(235, 225, 199), .53f);
            DrawText(key, new Vector2(rect.Right - 24, rect.Y + 6), new Color(242, 179, 87), .38f);
        }
        DrawText("Keyboard: Q  R  B  N  T", new Vector2(390, 561), new Color(112, 150, 153), .48f);
    }

    private void DrawHelpOverlay()
    {
        _spriteBatch.Draw(_pixel, new Rectangle(0, 0, WindowWidth, WindowHeight), new Color(2, 5, 11, 225));
        var panel = new Rectangle(290, 120, 860, 660);
        _spriteBatch.Draw(_pixel, panel, new Color(16, 25, 39)); Border(panel, new Color(72, 224, 207), 2);
        DrawText("THE TERRARIUM IN TRUE 3D", new Vector2(350, 171), new Color(82, 241, 216), 1.05f);
        DrawText("0–1 cell drop: safe · 2+ cells: impact · 4+ cells onto terrain: fatal", new Vector2(350, 213), new Color(175, 192, 188), .56f);
        DrawText("Capture or crush the enemy king to win. Kings promote on the enemy back rank.",
            new Vector2(350, 232), new Color(175, 192, 188), .49f);
        DrawText("50 moves each to promote; then 50 moves each to mate. Both promoted kings draw.",
            new Vector2(350, 248), new Color(175, 192, 188), .49f);
        DrawHelpStep(1, 350, 267, "SELECT AND FILTER", "Click a piece to see all its moves. Hold 1/2/3 for planes or 4 for true 3D.");
        DrawHelpStep(2, 350, 340, "MOVE THE CAMERA", "WASD moves across the board. Space and Shift fly. Right-click toggles mouse panning; aim with the crosshair.");
        DrawHelpStep(3, 350, 413, "ISOLATE DEPTH", "Middle-click, then scroll through adjacent two-layer windows. Other layers are hidden.");
        DrawHelpStep(4, 350, 486, "CLIMB OR EXCAVATE", "Pawns hop vertically anywhere; YZ climbs and upward digging still use walls.");
        DrawText("Generals excavate in any direction their mask allows.", new Vector2(417, 533), new Color(143, 165, 166), .49f);
        DrawHelpStep(5, 350, 559, "CUSHION IMPACT", "Floating Generals can sink on impact. Each absorbs three cells of fall damage.");
        DrawHelpStep(6, 350, 632, "COMBINE AND PROMOTE", "Move onto a disjoint ally to merge. Shift-click a move to split off its component.");
        DrawText("At the enemy back rank one component advances and locks into 1-1-1.", new Vector2(417, 679), new Color(143, 165, 166), .49f);
        DrawSmallButton(RulesBackButton, "BACK / ESC");
        DrawText("Press or hold Left and Right to browse move history.", new Vector2(515, 734), new Color(143, 165, 166), .49f);
    }

    private void DrawHelpStep(int number, int x, int y, string title, string body)
    {
        var badge = new Rectangle(x, y, 46, 46); _spriteBatch.Draw(_pixel, badge, new Color(31, 69, 74));
        DrawText(number.ToString("00"), new Vector2(x + 10, y + 10), new Color(76, 233, 214), .62f);
        DrawText(title, new Vector2(x + 67, y - 1), new Color(236, 224, 195), .66f);
        DrawText(body, new Vector2(x + 67, y + 27), new Color(143, 165, 166), .49f);
    }

    private void DrawFilterChip(Rectangle rect, string label, bool active, int key)
    {
        _spriteBatch.Draw(_pixel, rect, active ? new Color(37, 100, 99) : new Color(25, 35, 49));
        Border(rect, active ? new Color(77, 239, 215) : new Color(52, 72, 83), active ? 2 : 1);
        DrawText(label, new Vector2(rect.X + 15, rect.Y + 12), active ? new Color(239, 231, 201) : new Color(134, 159, 164), .58f);
        DrawText(key.ToString(), new Vector2(rect.Right - 18, rect.Y + 5), new Color(96, 129, 135), .36f);
    }

    private void DrawSmallButton(Rectangle rect, string label, bool enabled = true)
    {
        _spriteBatch.Draw(_pixel, rect, enabled ? new Color(24, 37, 51) : new Color(17, 25, 36));
        Border(rect, enabled ? new Color(56, 86, 94) : new Color(40, 58, 67), 1);
        const float scale = .52f;
        DrawText(label, new Vector2(rect.X + 12, rect.Center.Y - _font.LineSpacing * scale / 2),
            enabled ? new Color(179, 197, 194) : new Color(105, 125, 130), scale);
    }

    private void DrawModeButton(Rectangle rect, string label, bool active)
    {
        _spriteBatch.Draw(_pixel, rect, active ? new Color(37, 100, 99) : new Color(24, 37, 51));
        Border(rect, active ? new Color(77, 239, 215) : new Color(56, 86, 94), active ? 2 : 1);
        var width = _font.MeasureString(label).X * .35f;
        DrawText(label, new Vector2(rect.Center.X - width / 2, rect.Y + 7),
            active ? new Color(239, 231, 201) : new Color(134, 159, 164), .35f);
    }

    private void DrawPanel(Rectangle rect) { _spriteBatch.Draw(_pixel, rect, new Color(9, 15, 25)); Border(rect, new Color(42, 72, 80), 1); }

    private void DrawWrapped(string text, Rectangle area, Color color, float scale, int lineHeight)
    {
        var words = text.Split(' ', StringSplitOptions.RemoveEmptyEntries); var line = string.Empty; var y = area.Y;
        foreach (var word in words)
        {
            var candidate = line.Length == 0 ? word : line + " " + word;
            if (_font.MeasureString(candidate).X * scale > area.Width && line.Length > 0)
            {
                DrawText(line, new Vector2(area.X, y), color, scale); y += lineHeight; line = word;
                if (y + lineHeight > area.Bottom) break;
            }
            else line = candidate;
        }
        if (line.Length > 0 && y + lineHeight <= area.Bottom) DrawText(line, new Vector2(area.X, y), color, scale);
    }

    private void DrawText(string text, Vector2 position, Color color, float scale) =>
        _spriteBatch.DrawString(_font, text, position, color, 0, Vector2.Zero, scale, SpriteEffects.None, 0);

    private void Border(Rectangle rect, Color color, int thickness)
    {
        _spriteBatch.Draw(_pixel, new Rectangle(rect.X, rect.Y, rect.Width, thickness), color);
        _spriteBatch.Draw(_pixel, new Rectangle(rect.X, rect.Bottom - thickness, rect.Width, thickness), color);
        _spriteBatch.Draw(_pixel, new Rectangle(rect.X, rect.Y, thickness, rect.Height), color);
        _spriteBatch.Draw(_pixel, new Rectangle(rect.Right - thickness, rect.Y, thickness, rect.Height), color);
    }
}
