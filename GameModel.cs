using System;
using System.Collections.Generic;
using System.Linq;

namespace TerrariumGladiators;

public enum Side { White, Black }
public enum PieceKind { Pawn, Knight, Bishop, Rook, Queen, King, Trishop, General }
[Flags]
public enum GeneralComponent { None = 0, Orthogonal = 1, PlaneDiagonal = 2, SpaceDiagonal = 4 }
public enum MovementPlane { XY, XZ, YZ }
[Flags]
public enum MovementFilter { All = 0, XY = 1, XZ = 2, YZ = 4, True3D = 8 }
public enum MoveOutcome { Safe, CraterSurvived, Excavation, Fatal }
public readonly record struct MoveOption(Int3 Target, MovementPlane Plane, bool IsTrue3D);

public readonly record struct Int3(int X, int Y, int Z)
{
    public static Int3 operator +(Int3 a, Int3 b) => new(a.X + b.X, a.Y + b.Y, a.Z + b.Z);
    public static Int3 operator -(Int3 a, Int3 b) => new(a.X - b.X, a.Y - b.Y, a.Z - b.Z);
    public static Int3 operator *(Int3 a, int n) => new(a.X * n, a.Y * n, a.Z * n);
}

public sealed class ChessPiece
{
    public int Id { get; init; }
    public Side Side { get; init; }
    public PieceKind Kind { get; set; }
    public Int3 Position { get; set; }
    public bool HasMoved { get; set; }
    public bool Promoted { get; set; }
    public bool PawnOrigin { get; set; }
    public GeneralComponent GeneralComponents { get; set; }

    public ChessPiece Clone() => new()
    {
        Id = Id, Side = Side, Kind = Kind, Position = Position, HasMoved = HasMoved,
        Promoted = Promoted, PawnOrigin = PawnOrigin, GeneralComponents = GeneralComponents
    };
}

public sealed record PieceFallEvent(int PieceId, Side Side, PieceKind Kind, Int3 From, Int3 To,
    bool Perished, bool StartsWithMove = false, (int PieceId, Int3 Contact)? AfterContact = null);
public sealed record TerrainChangeEvent(Int3 Cell, bool Solid, int? PieceId, Int3 Contact);
public sealed record PieceRemovalEvent(int PieceId, int? SourcePieceId, Int3 Contact);
public sealed class ScanObservation
{
    public required Side Side { get; init; }
    public required Int3 Origin { get; init; }
    public required string Pattern { get; init; }
    public required HashSet<Int3> Cells { get; init; }
    public int MineCount { get; set; }
    public ScanObservation Clone() => new()
    {
        Side = Side, Origin = Origin, Pattern = Pattern,
        Cells = new HashSet<Int3>(Cells), MineCount = MineCount
    };
}

public sealed class TerrariumModel
{
    public const int BoardSide = 8;
    public const int BoardHeight = 24;

    private const GeneralComponent FullGeneralMask = GeneralComponent.SpaceDiagonal |
        GeneralComponent.PlaneDiagonal | GeneralComponent.Orthogonal;

    internal static readonly IReadOnlyList<(Int3 Offset, GeneralComponent Component)> GeneralSteps =
        (from x in new[] { -1, 0, 1 }
         from y in new[] { -1, 0, 1 }
         from z in new[] { -1, 0, 1 }
         let axes = Math.Abs(x) + Math.Abs(y) + Math.Abs(z)
         where axes > 0
         select (new Int3(x, y, z), (GeneralComponent)(1 << (axes - 1)))).ToArray();

    private sealed record TowerTransport(List<(ChessPiece Piece, Int3 Destination)> Members, int KnockedOff);
    private sealed record PieceImpact(List<ChessPiece> Survivors, int BaseZ, ChessPiece? Crushed, int GeneralCount);

    private sealed record Snapshot(bool[,,] Solids, bool[,,] Mines, HashSet<Int3> RevealedClues, List<ScanObservation> ScanObservations, HashSet<Int3> CavernProtected, HashSet<Int3> DisturbedTerrain, List<ChessPiece> Pieces, Side Turn,
        MovementPlane Plane, Side? Winner, int? KingTurnsRemaining, string Message, int? SelectedId,
        int? EnPassantPawnId, Int3? EnPassantTarget, int? PendingPromotionPieceId, int NextId);

    private readonly List<Snapshot> _history = new();
    private int _nextId;
    private int? _kingTurnsRemaining;
    private bool _testingKingEscape;
    private const int KingTurnLimit = 100;

    public bool[,,] Solids { get; private set; } = new bool[BoardSide, BoardSide, BoardHeight];
    public bool[,,] Mines { get; private set; } = new bool[BoardSide, BoardSide, BoardHeight];
    public HashSet<Int3> RevealedClues { get; private set; } = new();
    public HashSet<Int3> SafeMarks { get; private set; } = new();
    public HashSet<Int3> MineFlags { get; private set; } = new();
    public HashSet<Int3> BotSafeMarks { get; private set; } = new();
    public HashSet<Int3> BotMineFlags { get; private set; } = new();
    public List<ScanObservation> ScanObservations { get; private set; } = new();
    public bool MinesweeperEnabled { get; private set; }
    private HashSet<Int3> CavernProtected { get; set; } = new();
    private HashSet<Int3> DisturbedTerrain { get; set; } = new();
    public List<ChessPiece> Pieces { get; private set; } = new();
    public Side Turn { get; private set; }
    public MovementPlane Plane { get; private set; }
    public Side? Winner { get; private set; }
    public int? KingTurnsRemaining
    {
        get => Winner is null && Pieces.Count == 2 &&
               Pieces.All(piece => piece.Kind == PieceKind.King) &&
               !Pieces.All(piece => piece.Promoted) &&
               Pieces[0].Side != Pieces[1].Side
            ? _kingTurnsRemaining ?? KingTurnLimit
            : null;
        private set => _kingTurnsRemaining = value;
    }
    public string? DrawReason
    {
        get
        {
            if (_testingKingEscape || Winner is not null || PendingPromotionPieceId is not null || Pieces.Count != 2 ||
                Pieces[0].Kind != PieceKind.King || Pieces[1].Kind != PieceKind.King || Pieces[0].Side == Pieces[1].Side)
                return null;

            var mover = Pieces[0].Side == Turn ? 0 : 1;
            var king = Pieces[mover];
            var enemy = Pieces[1 - mover];
            if (king.Promoted && enemy.Promoted) return "Insufficient mating material";
            var hasEscape = HasKingEscape(mover);
            if (!hasEscape && !KingAttacks(enemy, king.Position)) return "Stalemate";
            if (KingTurnsRemaining == 0) return "50-move limit";
            return null;
        }
    }
    public bool IsDraw => DrawReason is not null;
    public bool IsGameOver => Winner is not null || IsDraw;
    public string Message { get; private set; } = string.Empty;
    public int? SelectedId { get; private set; }
    public List<PieceFallEvent> LastFalls { get; } = new();
    public List<TerrainChangeEvent> LastTerrainChanges { get; } = new();
    public List<PieceRemovalEvent> LastPieceRemovals { get; } = new();
    public int? PendingPromotionPieceId { get; private set; }
    private int? EnPassantPawnId { get; set; }
    private Int3? EnPassantTarget { get; set; }
    public ChessPiece? Selected => Pieces.FirstOrDefault(p => p.Id == SelectedId);
    internal int MoveCount => _history.Count;
    internal IReadOnlyList<IReadOnlyList<ChessPiece>> RecentPositions { get; private set; } = [];

    public TerrariumModel() => Reset();

    private TerrariumModel(bool initialize)
    {
        if (initialize) Reset();
    }

    internal TerrariumModel CloneForSimulation() => new(false)
    {
        _testingKingEscape = _testingKingEscape,
        Solids = (bool[,,])Solids.Clone(),
        Mines = (bool[,,])Mines.Clone(),
        RevealedClues = new HashSet<Int3>(RevealedClues),
        SafeMarks = new HashSet<Int3>(SafeMarks),
        MineFlags = new HashSet<Int3>(MineFlags),
        BotSafeMarks = new HashSet<Int3>(BotSafeMarks),
        BotMineFlags = new HashSet<Int3>(BotMineFlags),
        ScanObservations = ScanObservations.Select(observation => observation.Clone()).ToList(),
        CavernProtected = new HashSet<Int3>(CavernProtected),
        DisturbedTerrain = new HashSet<Int3>(DisturbedTerrain),
        MinesweeperEnabled = MinesweeperEnabled,
        Pieces = Pieces.Select(piece => piece.Clone()).ToList(),
        Turn = Turn,
        Plane = Plane,
        Winner = Winner,
        KingTurnsRemaining = _kingTurnsRemaining,
        Message = Message,
        SelectedId = SelectedId,
        EnPassantPawnId = EnPassantPawnId,
        EnPassantTarget = EnPassantTarget,
        PendingPromotionPieceId = PendingPromotionPieceId,
        _nextId = _nextId
    };

    internal TerrariumModel CloneForBotSearch()
    {
        var copy = CloneForSimulation();
        // Snapshots never change. Keep only piece layouts for repetition
        // scoring, without sharing the minefields kept for undo.
        copy.RecentPositions = _history.Count == 0 ? RecentPositions :
            _history.TakeLast(12).Select(snapshot => snapshot.Pieces).ToArray();
        copy.Mines = new bool[BoardSide, BoardSide, BoardHeight];
        foreach (var cell in BotMineFlags.Where(cell => IsInside(cell) && Solids[cell.X, cell.Y, cell.Z]))
            copy.Mines[cell.X, cell.Y, cell.Z] = true;
        return copy;
    }

    public void Reset(int? mineSeed = null)
    {
        Solids = new bool[BoardSide, BoardSide, BoardHeight];
        for (var x = 0; x < 8; x++)
        for (var y = 0; y < 8; y++)
        for (var z = 0; z < 8; z++)
            Solids[x, y, z] = true;

        if (MinesweeperEnabled) GenerateMinefield(mineSeed);
        else { Mines = new bool[BoardSide, BoardSide, BoardHeight]; RevealedClues = new HashSet<Int3>(); CavernProtected = new HashSet<Int3>(); DisturbedTerrain = new HashSet<Int3>(); }
        SafeMarks = new HashSet<Int3>();
        MineFlags = new HashSet<Int3>();
        BotSafeMarks = new HashSet<Int3>();
        BotMineFlags = new HashSet<Int3>();
        ScanObservations = new List<ScanObservation>();

        Pieces = new List<ChessPiece>();
        _nextId = 1;
        AddArmy(Side.White, 0, 1);
        AddArmy(Side.Black, 7, 6);
        AddGenerals(Side.White, 0);
        AddGenerals(Side.Black, 7);
        Turn = Side.White;
        Plane = MovementPlane.XY;
        Winner = null;
        KingTurnsRemaining = null;
        SelectedId = null;
        EnPassantPawnId = null;
        EnPassantTarget = null;
        PendingPromotionPieceId = null;
        Message = "White to move — select a piece, then a glowing cell.";
        LastFalls.Clear();
        LastTerrainChanges.Clear();
        LastPieceRemovals.Clear();
        _history.Clear();
    }

    public void SetMinesweeperEnabled(bool enabled, int? mineSeed = null)
    {
        MinesweeperEnabled = enabled;
        Reset(mineSeed);
    }

    private void GenerateMinefield(int? seed = null)
    {
        Mines = new bool[BoardSide, BoardSide, BoardHeight];
        RevealedClues = new HashSet<Int3>(); CavernProtected = new HashSet<Int3>(); DisturbedTerrain = new HashSet<Int3>();
        var random = seed is { } value ? new Random(value) : Random.Shared;
        var eligible = new List<Int3>(8 * 8 * 7);
        for (var x = 0; x < 8; x++) for (var y = 0; y < 8; y++) for (var z = 0; z < 7; z++)
            eligible.Add(new Int3(x, y, z));
        for (var i = eligible.Count - 1; i > 0; i--)
        {
            var swap = random.Next(i + 1);
            (eligible[i], eligible[swap]) = (eligible[swap], eligible[i]);
        }
        var mineCount = (int)Math.Round(eligible.Count * .2, MidpointRounding.AwayFromZero);
        foreach (var cell in eligible.Take(mineCount)) Mines[cell.X, cell.Y, cell.Z] = true;
        for (var x = -1; x <= BoardSide; x++) for (var y = -1; y <= BoardSide; y++) for (var z = -1; z <= BoardHeight; z++)
        {
            var shellCell = new Int3(x, y, z);
            if (!IsInside(shellCell)) RevealedClues.Add(shellCell);
        }
        CarveZeroCaverns();
        for (var x = 0; x < 8; x++) for (var y = 0; y < 8; y++) for (var z = 0; z < 8; z++)
        {
            if (!Solids[x, y, z]) continue;
            for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) for (var dz = -1; dz <= 1; dz++)
            {
                var n = new Int3(x + dx, y + dy, z + dz);
                if (n.X is >= 0 and < 8 && n.Y is >= 0 and < 8 && n.Z is >= 0 and < 7 && !Solids[n.X, n.Y, n.Z]) CavernProtected.Add(new Int3(x, y, z));
            }
        }
    }

    public bool IsMine(Int3 p) => IsInside(p) && Mines[p.X, p.Y, p.Z];

    public bool ToggleCellMark(Int3 cell, bool mineFlag)
    {
        if (!MinesweeperEnabled || IsGameOver || !IsInside(cell) || PieceAt(cell) is not null) return false;
        var selected = mineFlag ? MineFlags : SafeMarks;
        var other = mineFlag ? SafeMarks : MineFlags;
        other.Remove(cell);
        var enabled = selected.Add(cell);
        if (!enabled) selected.Remove(cell);
        Message = enabled
            ? $"{CellName(cell)} marked {(mineFlag ? "as a suspected mine" : "safe to reveal")}. Marking is free."
            : $"Marker removed from {CellName(cell)}.";
        return true;
    }

    public int? ClueAt(Int3 p)
    {
        if (!IsInClueVolume(p) || IsMine(p)) return null;
        var count = 0;
        for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) for (var dz = -1; dz <= 1; dz++)
            if ((dx != 0 || dy != 0 || dz != 0) && IsMine(p + new Int3(dx, dy, dz))) count++;
        return count;
    }

    private void CarveZeroCaverns()
    {
        var zeros = new HashSet<Int3>();
        for (var x = 0; x < 8; x++) for (var y = 0; y < 8; y++) for (var z = 0; z < 7; z++)
        {
            var p = new Int3(x, y, z);
            if (!IsMine(p) && ClueAt(p) == 0) zeros.Add(p);
        }
        var visited = new HashSet<Int3>();
        foreach (var start in zeros)
        {
            if (!visited.Add(start)) continue;
            var queue = new Queue<Int3>(); queue.Enqueue(start);
            while (queue.TryDequeue(out var cell))
            {
                Solids[cell.X, cell.Y, cell.Z] = false; RevealedClues.Add(cell);
                for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) for (var dz = -1; dz <= 1; dz++)
                {
                    if (dx == 0 && dy == 0 && dz == 0) continue;
                    var n = cell + new Int3(dx, dy, dz);
                    if (n.X is < 0 or > 7 || n.Y is < 0 or > 7 || n.Z is < 0 or >= 7 || IsMine(n)) continue;
                    Solids[n.X, n.Y, n.Z] = false; RevealedClues.Add(n);
                    if (zeros.Contains(n) && visited.Add(n)) queue.Enqueue(n);
                }
            }
        }
    }

    private void AddArmy(Side side, int homeY, int pawnY)
    {
        PieceKind[] back =
        [
            PieceKind.Rook, PieceKind.Knight, PieceKind.Bishop, PieceKind.Queen,
            PieceKind.King, PieceKind.Bishop, PieceKind.Knight, PieceKind.Rook
        ];
        for (var x = 0; x < 8; x++)
        {
            Pieces.Add(new ChessPiece { Id = _nextId++, Side = side, Kind = back[x], Position = new Int3(x, homeY, 8) });
            Pieces.Add(new ChessPiece { Id = _nextId++, Side = side, Kind = PieceKind.Pawn, Position = new Int3(x, pawnY, 8) });
        }
    }

    private void AddGenerals(Side side, int homeY)
    {
        GeneralComponent[] canopy =
        [
            GeneralComponent.SpaceDiagonal,
            GeneralComponent.PlaneDiagonal,
            GeneralComponent.Orthogonal,
            FullGeneralMask, FullGeneralMask,
            GeneralComponent.Orthogonal,
            GeneralComponent.PlaneDiagonal,
            GeneralComponent.SpaceDiagonal
        ];
        for (var i = 0; i < canopy.Length; i++)
            Pieces.Add(new ChessPiece { Id = _nextId++, Side = side, Kind = PieceKind.General,
                Position = new Int3(i, homeY, 10), GeneralComponents = canopy[i] });
    }

    public void SetPlane(MovementPlane plane)
    {
        Plane = plane;
        if (!IsGameOver) Message = $"Movement plane rotated to {plane}.";
    }

    public bool Select(int id)
    {
        var piece = Pieces.FirstOrDefault(p => p.Id == id);
        if (piece is null || IsGameOver) return false;
        if (piece.Side != Turn)
        {
            Message = $"It is {Turn}'s turn.";
            return false;
        }
        SelectedId = id;
        Message = piece.Kind == PieceKind.General
            ? $"{piece.Side} General selected. Components {GeneralComponentId(piece.GeneralComponents)}{(piece.Promoted ? " (locked)" : "")}."
            : $"{piece.Side} {piece.Kind} selected.";
        return true;
    }

    public void ClearSelection() => SelectedId = null;

    internal void SetMessage(string message) => Message = message;

    public IReadOnlyList<Int3> LegalMoves(ChessPiece? piece = null, bool split = false) =>
        LegalMoves(piece, true, split);

    public IReadOnlyList<MoveOption> MoveOptions(MovementFilter filter = MovementFilter.All, bool split = false)
    {
        if (Selected is not { } piece || IsGameOver || PendingPromotionPieceId is not null)
            return Array.Empty<MoveOption>();

        var moves = new List<MoveOption>();
        var seen = new HashSet<Int3>();
        var originalPlane = Plane;
        var onlyTrue3D = filter.HasFlag(MovementFilter.True3D);
        try
        {
            foreach (var plane in Enum.GetValues<MovementPlane>())
            {
                var planeFilter = (MovementFilter)(1 << (int)plane);
                if (!onlyTrue3D && filter != MovementFilter.All && !filter.HasFlag(planeFilter)) continue;
                Plane = plane;
                foreach (var target in LegalMoves(piece, split))
                {
                    var delta = target - piece.Position;
                    var isTrue3D = delta.X != 0 && delta.Y != 0 && delta.Z != 0;
                    var inPlane = plane switch
                    {
                        MovementPlane.XY => delta.Z == 0,
                        MovementPlane.XZ => delta.Y == 0,
                        _ => delta.X == 0
                    };
                    var visible = onlyTrue3D ? isTrue3D : inPlane || (isTrue3D && filter == MovementFilter.All);
                    if (visible && seen.Add(target)) moves.Add(new MoveOption(target, plane, isTrue3D));
                }
                if (onlyTrue3D) break;
            }
        }
        finally { Plane = originalPlane; }
        return moves;
    }

    private IReadOnlyList<Int3> LegalMoves(ChessPiece? piece, bool includeCastling, bool split)
    {
        piece ??= Selected;
        if (piece is null || IsGameOver) return Array.Empty<Int3>();

        var result = new List<Int3>();
        if (split && !CanSplit(piece)) return result;
        if (piece.Kind == PieceKind.General)
        {
            HashSet<int> carried = split ? [] : UpwardCarriedIds(piece);
            foreach (var (offset, component) in GeneralSteps)
            {
                if (!piece.GeneralComponents.HasFlag(component)) continue;
                var target = piece.Position + offset;
                if (!IsInside(target)) continue;

                var promotes = PromotesGeneral(piece, target);
                var detaches = split || (promotes && CanSplit(piece));
                var occupant = PieceAt(target);
                if (occupant is not null && occupant.Side == piece.Side)
                {
                    if (promotes) continue;
                    var movesWithTower = !detaches && carried.Contains(occupant.Id);
                    if (!movesWithTower && !CanMerge(piece, occupant, detaches ? component : piece.GeneralComponents))
                        continue;
                }

                if (detaches || CanTransportTower(piece, target)) result.Add(target);
            }
            return result;
        }

        var (a, b) = PlaneAxes(Plane);
        var tri = SpaceDiagonalDirections();
        switch (piece.Kind)
        {
            case PieceKind.Rook:
                AddSliding(piece, result, [a, a * -1, b, b * -1]);
                if (piece.Promoted) AddSliding(piece, result, tri);
                break;
            case PieceKind.Bishop:
                AddSliding(piece, result, [a + b, a + b * -1, a * -1 + b, a * -1 + b * -1]);
                if (piece.Promoted) AddSliding(piece, result, tri);
                break;
            case PieceKind.Queen:
                AddSliding(piece, result,
                [
                    a, a * -1, b, b * -1,
                    a + b, a + b * -1, a * -1 + b, a * -1 + b * -1
                ]);
                if (piece.Promoted) AddSliding(piece, result, tri);
                break;
            case PieceKind.Trishop:
                AddSliding(piece, result, tri);
                break;
            case PieceKind.King:
                AddStepping(piece, result,
                [
                    a, a * -1, b, b * -1,
                    a + b, a + b * -1, a * -1 + b, a * -1 + b * -1
                ]);
                if (piece.Promoted) AddStepping(piece, result, tri);
                if (includeCastling) AddCastlingMoves(piece, result);
                break;
            case PieceKind.Knight:
                AddStepping(piece, result,
                [
                    a * 2 + b, a * 2 + b * -1, a * -2 + b, a * -2 + b * -1,
                    b * 2 + a, b * 2 + a * -1, b * -2 + a, b * -2 + a * -1
                ]);
                if (piece.Promoted) AddStepping(piece, result, SpaceKnightOffsets());
                break;
            case PieceKind.Pawn:
                AddPawnMoves(piece, result);
                break;
        }
        return result.Distinct().Where(target => CanTransportTower(piece, target)).ToList();
    }

    public static bool CanSplit(ChessPiece? piece) => piece is { Kind: PieceKind.General, Promoted: false } &&
        piece.GeneralComponents is not (GeneralComponent.None or GeneralComponent.Orthogonal or
            GeneralComponent.PlaneDiagonal or GeneralComponent.SpaceDiagonal);

    internal static bool SplitsToPromote(ChessPiece piece, Int3 target) =>
        CanSplit(piece) && PromotesGeneral(piece, target);

    private static bool PromotesGeneral(ChessPiece piece, Int3 target) =>
        piece is { Kind: PieceKind.General, Promoted: false } &&
        target.Y == (piece.Side == Side.White ? 7 : 0);

    private static bool CanMerge(ChessPiece mover, ChessPiece occupant, GeneralComponent components) =>
        !mover.Promoted && !occupant.Promoted && components != GeneralComponent.None && occupant.Kind == PieceKind.General &&
        (components & occupant.GeneralComponents) == GeneralComponent.None;

    public static string GeneralComponentId(GeneralComponent components) =>
        $"{(components.HasFlag(GeneralComponent.SpaceDiagonal) ? 1 : 0)}-" +
        $"{(components.HasFlag(GeneralComponent.PlaneDiagonal) ? 1 : 0)}-" +
        $"{(components.HasFlag(GeneralComponent.Orthogonal) ? 1 : 0)}";

    private static Int3[] SpaceDiagonalDirections() =>
        (from x in new[] { -1, 1 } from y in new[] { -1, 1 } from z in new[] { -1, 1 } select new Int3(x, y, z)).ToArray();

    private static Int3[] SpaceKnightOffsets()
    {
        var result = new List<Int3>();
        for (var axis = 0; axis < 3; axis++) foreach (var two in new[] { -2, 2 }) foreach (var a in new[] { -1, 1 }) foreach (var b in new[] { -1, 1 })
        {
            var values = new List<int> { a, b }; values.Insert(axis, two);
            result.Add(new Int3(values[0], values[1], values[2]));
        }
        return result.ToArray();
    }

    public IReadOnlyList<string> ScoutPatterns(ChessPiece? piece = null)
    {
        piece ??= Selected; if (piece is null) return Array.Empty<string>(); var result = new List<string>();
        if (piece.Kind is PieceKind.Rook or PieceKind.Queen or PieceKind.King || piece.GeneralComponents.HasFlag(GeneralComponent.Orthogonal)) result.Add("orthogonal");
        if (piece.Kind is PieceKind.Bishop or PieceKind.Queen or PieceKind.King || piece.GeneralComponents.HasFlag(GeneralComponent.PlaneDiagonal)) result.Add("plane-diagonal");
        if (piece.Kind == PieceKind.Trishop || piece.Promoted && piece.Kind is PieceKind.Rook or PieceKind.Bishop or PieceKind.Queen or PieceKind.King || piece.GeneralComponents.HasFlag(GeneralComponent.SpaceDiagonal)) result.Add("space-diagonal");
        return result;
    }

    public int? Scout(string pattern)
    {
        var piece = Selected; if (!MinesweeperEnabled || piece is null || !ScoutPatterns(piece).Contains(pattern) || IsGameOver) return null;
        IEnumerable<Int3> directions = pattern switch
        {
            "orthogonal" =>
            [
                new Int3(1, 0, 0), new Int3(-1, 0, 0),
                new Int3(0, 1, 0), new Int3(0, -1, 0),
                new Int3(0, 0, 1), new Int3(0, 0, -1)
            ],
            "plane-diagonal" =>
                from x in new[] { -1, 0, 1 }
                from y in new[] { -1, 0, 1 }
                from z in new[] { -1, 0, 1 }
                where Math.Abs(x) + Math.Abs(y) + Math.Abs(z) == 2
                select new Int3(x, y, z),
            _ => SpaceDiagonalDirections()
        };
        var cells = directions.Select(direction => piece.Position + direction)
            .Where(IsInside).ToHashSet();
        var mineCount = cells.Count(IsMine);
        ScanObservations.RemoveAll(observation =>
            observation.Side == piece.Side && observation.Origin == piece.Position && observation.Pattern == pattern);
        ScanObservations.Add(new ScanObservation
        {
            Side = piece.Side, Origin = piece.Position, Pattern = pattern,
            Cells = cells, MineCount = mineCount
        });
        Message = $"{piece.Side} {piece.Kind} scouted {pattern}: {mineCount} mine(s). Scouting is free.";
        return mineCount;
    }

    private void AddPawnMoves(ChessPiece piece, List<Int3> result)
    {
        var forward = new Int3(0, piece.Side == Side.White ? 1 : -1, 0);
        var lateral = new Int3(1, 0, 0);

        if (Plane != MovementPlane.XY)
        {
            AddWallPawnMoves(piece, result, forward);
            return;
        }

        var one = piece.Position + forward;
        if (IsEmpty(one))
        {
            result.Add(one);
            var two = one + forward;
            var startingRank = piece.Side == Side.White ? 1 : 6;
            if (!piece.HasMoved && piece.Position.Y == startingRank && IsEmpty(two))
                result.Add(two);
        }

        foreach (var diagonal in new[] { one + lateral, one + lateral * -1 })
        {
            var target = PieceAt(diagonal);
            if (IsInside(diagonal) && target is not null && target.Side != piece.Side)
                result.Add(diagonal);
        }

        if (EnPassantTarget is { } enPassantTarget &&
            Math.Abs(enPassantTarget.X - piece.Position.X) == 1 && enPassantTarget == one + lateral * Math.Sign(enPassantTarget.X - piece.Position.X))
        {
            var vulnerable = EnPassantPawnId is { } pawnId ? Pieces.FirstOrDefault(candidate => candidate.Id == pawnId) : null;
            if (vulnerable is { Kind: PieceKind.Pawn } && vulnerable.Side != piece.Side &&
                vulnerable.Position == new Int3(enPassantTarget.X, piece.Position.Y, piece.Position.Z) && IsEmpty(enPassantTarget))
                result.Add(enPassantTarget);
        }
    }

    private void AddWallPawnMoves(ChessPiece piece, List<Int3> result, Int3 forward)
    {
        // Straight vertical hops are intrinsic XZ/YZ pawn moves and never need
        // a wall. Plane-specific climbs and upward excavation still use a latch.
        var wallLatched = IsWallLatched(piece.Position);
        var carriedIds = UpwardCarriedIds(piece);
        bool VacatedByTower(Int3 cell) => PieceAt(cell) is { } occupant && carriedIds.Contains(occupant.Id);
        var oneUp = piece.Position + new Int3(0, 0, 1);
        if (IsEmpty(oneUp) || VacatedByTower(oneUp))
        {
            result.Add(oneUp);
            var twoUp = piece.Position + new Int3(0, 0, 2);
            if (!piece.HasMoved && (IsEmpty(twoUp) || VacatedByTower(twoUp))) result.Add(twoUp);
        }
        else if (wallLatched && IsSolid(oneUp))
        {
            // Pawns are the only pieces allowed to excavate directly upward.
            result.Add(oneUp);
        }

        if (Plane != MovementPlane.YZ) return;

        // In YZ, advancing one rank while changing one layer is the actual
        // climb/slide. Empty destinations must still provide a wall latch or a
        // standing surface; enemy occupants may be captured above or below.
        foreach (var dz in new[] { -1, 1 })
        {
            var target = piece.Position + forward + new Int3(0, 0, dz);
            if (!IsInside(target)) continue;
            var occupant = PieceAt(target);
            if (occupant is not null)
            {
                if (occupant.Side != piece.Side) result.Add(target);
            }
            else if (wallLatched && !IsSolid(target) && CanPawnRest(target))
            {
                result.Add(target);
            }
        }
    }

    private List<ChessPiece> TowerAbove(ChessPiece piece)
    {
        var result = new List<ChessPiece>();
        for (var z = piece.Position.Z + 1; z < BoardHeight; z++)
        {
            var above = PieceAt(new Int3(piece.Position.X, piece.Position.Y, z));
            if (above is null || above.Kind == PieceKind.General) break;
            result.Add(above);
        }
        return result;
    }

    private HashSet<int> UpwardCarriedIds(ChessPiece piece)
    {
        var tower = TowerAbove(piece);
        return tower.Count > 0 && (piece.Kind == PieceKind.Pawn || tower[0].Side == piece.Side)
            ? tower.Select(member => member.Id).ToHashSet()
            : [];
    }

    private bool CanTransportTower(ChessPiece piece, Int3 target)
    {
        var destination = MoveDestination(piece, target, IsSolid(target));
        var transport = PlanTowerTransport(piece, destination);
        if (transport.Members.Count == 0) return true;
        var carriedIds = transport.Members.Select(move => move.Piece.Id).ToHashSet();
        var occupiedDestinations = new HashSet<Int3> { destination };
        foreach (var (member, carriedTo) in transport.Members)
        {
            if (!IsInside(carriedTo) || IsSolid(carriedTo) || !occupiedDestinations.Add(carriedTo)) return false;
            var occupant = PieceAt(carriedTo);
            if (occupant is not null && !carriedIds.Contains(occupant.Id) &&
                occupant.Id != piece.Id && occupant.Side == member.Side)
                return false;
        }
        return true;
    }

    private TowerTransport PlanTowerTransport(ChessPiece piece, Int3 destination)
    {
        var tower = TowerAbove(piece);
        if (tower.Count == 0) return new TowerTransport([], 0);
        var movingIds = tower.Select(member => member.Id).Append(piece.Id).ToHashSet();
        bool Obstructed(ChessPiece member, Int3 cell, bool landing) => IsSolid(cell) ||
            PieceAt(cell) is { } occupant && !movingIds.Contains(occupant.Id) &&
            (!landing || occupant.Side == member.Side);

        var delta = destination - piece.Position;
        if (delta == new Int3(0, 0, 0))
            return new TowerTransport(tower.Select(member => (member, member.Position)).ToList(), 0);

        if (piece.Kind == PieceKind.Knight)
        {
            // A knight jumps rather than sweeping a path, but the carried
            // section must remain contiguous. It carries members bottom-up
            // until the first translated cell is obstructed; that member and
            // the entire section above it stay in the original column.
            var obstructionIndex = tower.FindIndex(member =>
                Obstructed(member, member.Position + delta, true));
            var members = tower.Select((member, index) =>
            {
                var carried = obstructionIndex < 0 || index < obstructionIndex;
                return (member, carried ? member.Position + delta : member.Position);
            }).ToList();
            var leftBehind = obstructionIndex < 0 ? 0 : tower.Count - obstructionIndex;
            return new TowerTransport(members, leftBehind);
        }

        if (piece.Kind is not (PieceKind.Rook or PieceKind.Bishop or PieceKind.Queen or PieceKind.Trishop))
        {
            var obstructionIndex = tower.FindIndex(member =>
                Obstructed(member, member.Position + delta, true));
            var members = tower.Select((member, index) =>
                (member, obstructionIndex < 0 || index < obstructionIndex
                    ? member.Position + delta
                    : member.Position)).ToList();
            var leftBehind = obstructionIndex < 0 ? 0 : tower.Count - obstructionIndex;
            return new TowerTransport(members, leftBehind);
        }

        // Sliding stacks sweep through every intermediate cell. Any piece or
        // terrain blocks that sweep; at the landing step, only terrain or a
        // same-side piece blocks the carried member. The blocked member and
        // everything above it detach while lower members keep travelling.
        var direction = StepToward(piece.Position, destination);
        var distance = Math.Max(Math.Abs(delta.X), Math.Max(Math.Abs(delta.Y), Math.Abs(delta.Z)));
        var active = tower.ToList();
        var destinations = new Dictionary<int, Int3>();
        var knockedOff = 0;
        for (var step = 1; step <= distance && active.Count > 0; step++)
        {
            var collisionIndex = active.FindIndex(member =>
                Obstructed(member, member.Position + direction * step, step == distance));
            if (collisionIndex < 0) continue;

            for (var index = collisionIndex; index < active.Count; index++)
                destinations[active[index].Id] = active[index].Position + direction * (step - 1);
            knockedOff += active.Count - collisionIndex;
            active.RemoveRange(collisionIndex, active.Count - collisionIndex);
        }
        foreach (var member in active) destinations[member.Id] = member.Position + delta;
        return new TowerTransport(tower.Select(member => (member, destinations[member.Id])).ToList(), knockedOff);
    }

    private void AddCastlingMoves(ChessPiece king, List<Int3> result)
    {
        if (Plane != MovementPlane.XY || king.HasMoved || king.Position.X != 4) return;
        var homeRank = king.Side == Side.White ? 0 : 7;
        if (king.Position.Y != homeRank) return;
        if (IsKingAttackedAt(king, king.Position)) return;

        foreach (var direction in new[] { -1, 1 })
        {
            var rookX = direction < 0 ? 0 : 7;
            var rook = PieceAt(new Int3(rookX, king.Position.Y, king.Position.Z));
            if (rook is not { Kind: PieceKind.Rook } || rook.Side != king.Side || rook.HasMoved) continue;

            var clear = true;
            for (var x = king.Position.X + direction; x != rookX; x += direction)
            {
                var cell = new Int3(x, king.Position.Y, king.Position.Z);
                if (!IsEmpty(cell)) { clear = false; break; }
            }
            if (!clear) continue;
            var crossing = king.Position + new Int3(direction, 0, 0);
            var destination = king.Position + new Int3(direction * 2, 0, 0);
            if (IsEmpty(destination) &&
                !IsKingAttackedAt(king, crossing) &&
                !IsKingAttackedAt(king, destination))
                result.Add(destination);
        }
    }

    private bool IsKingAttackedAt(ChessPiece king, Int3 position)
    {
        var originalPosition = king.Position;
        var originalPlane = Plane;
        king.Position = position;
        try
        {
            foreach (var plane in Enum.GetValues<MovementPlane>())
            {
                Plane = plane;
                foreach (var opponent in Pieces.Where(piece => piece.Side != king.Side))
                    if (LegalMoves(opponent, false, false).Contains(position) ||
                        CanSplit(opponent) && LegalMoves(opponent, false, true).Contains(position)) return true;
            }
            return false;
        }
        finally
        {
            king.Position = originalPosition;
            Plane = originalPlane;
        }
    }

    private void AddSliding(ChessPiece piece, List<Int3> result, IEnumerable<Int3> directions)
    {
        var carriedIds = UpwardCarriedIds(piece);
        foreach (var direction in directions)
        {
            for (var distance = 1; distance < BoardHeight; distance++)
            {
                var target = piece.Position + direction * distance;
                if (!IsInside(target)) break;
                if (IsSolid(target))
                {
                    if (CanExcavate(piece, target)) result.Add(target);
                    break;
                }
                var occupant = PieceAt(target);
                if (occupant is null || carriedIds.Contains(occupant.Id))
                {
                    result.Add(target);
                    continue;
                }
                if (occupant.Side != piece.Side) result.Add(target);
                break;
            }
        }
    }

    private void AddStepping(ChessPiece piece, List<Int3> result, IEnumerable<Int3> offsets)
    {
        var carriedIds = UpwardCarriedIds(piece);
        foreach (var offset in offsets)
        {
            var target = piece.Position + offset;
            if (!IsInside(target)) continue;
            if (IsSolid(target))
            {
                if (CanExcavate(piece, target)) result.Add(target);
                continue;
            }
            var occupant = PieceAt(target);
            if (occupant is null || carriedIds.Contains(occupant.Id) || occupant.Side != piece.Side) result.Add(target);
        }
    }

    public bool TryMove(Int3 target, bool split = false)
    {
        if (IsGameOver) return false;
        LastFalls.Clear();
        LastTerrainChanges.Clear();
        LastPieceRemovals.Clear();
        var piece = Selected;
        if (piece is null || PendingPromotionPieceId is not null || !LegalMoves(piece, split).Contains(target))
        {
            Message = "That cell is not reachable on the current plane.";
            return false;
        }

        PushHistory();
        return ApplyGeneratedMove(piece, target, split);
    }

    // The bot already enumerated legal targets on an identical position.
    // Its one-use simulation clones don't need validation or undo snapshots.
    internal bool ApplyGeneratedMove(ChessPiece piece, Int3 target, bool split)
    {
        var promotionClockWasRunning = Pieces.Count == 2 &&
            Pieces.All(candidate => candidate.Kind == PieceKind.King && !candidate.Promoted) &&
            Pieces[0].Side != Pieces[1].Side;
        if (KingTurnsRemaining is { } remaining) KingTurnsRemaining = remaining - 1;
        var from = piece.Position;
        var events = new List<string>();
        split |= SplitsToPromote(piece, target);
        if (split)
        {
            var component = GeneralSteps.First(step => step.Offset == target - from).Component;
            piece.GeneralComponents &= ~component;
            piece = new ChessPiece { Id = _nextId++, Side = piece.Side, Kind = PieceKind.General,
                Position = from, GeneralComponents = component };
            Pieces.Add(piece);
            LastFalls.Add(new PieceFallEvent(piece.Id, piece.Side, piece.Kind, from, target, false, true));
            events.Add($"Split off {GeneralComponentId(component)}.");
        }

        var excavating = IsSolid(target);
        var destination = target;
        var previousEnPassantPawnId = EnPassantPawnId;
        var previousEnPassantTarget = EnPassantTarget;
        EnPassantPawnId = null;
        EnPassantTarget = null;
        var releasesWallLatch = piece.Kind == PieceKind.Pawn && Plane != MovementPlane.XY &&
                                target.X == from.X && target.Y == from.Y && target.Z > from.Z && !excavating;
        var castling = piece.Kind == PieceKind.King && Plane == MovementPlane.XY &&
                       target.Y == from.Y && target.Z == from.Z && Math.Abs(target.X - from.X) == 2;

        if (excavating)
        {
            RemoveTerrain(target, events, piece.Id);
            destination = MoveDestination(piece, target, true);
            events.Add($"{piece.Kind} excavated {CellName(target)}.");
            if (!Pieces.Contains(piece))
            {
                if (piece.Kind == PieceKind.General)
                {
                    if (!split)
                        LastFalls.Add(new PieceFallEvent(piece.Id, piece.Side, piece.Kind, from, target, false, true));
                    if (Winner is null) ResolveGravity(events);
                }
                if (Winner is null) Message = string.Join("  ", events);
                return FinishMove(promotionClockWasRunning);
            }
        }
        else
        {
            var captured = PieceAt(target);
            if (captured is not null && !split && UpwardCarriedIds(piece).Contains(captured.Id)) captured = null;
            if (captured is null && piece.Kind == PieceKind.Pawn && previousEnPassantTarget == target &&
                previousEnPassantPawnId is { } vulnerableId)
                captured = Pieces.FirstOrDefault(candidate => candidate.Id == vulnerableId);
            if (captured is not null && captured.Side == piece.Side && CanMerge(piece, captured, piece.GeneralComponents))
            {
                piece.GeneralComponents |= captured.GeneralComponents;
                Pieces.Remove(captured);
                LastPieceRemovals.Add(new PieceRemovalEvent(captured.Id, piece.Id, target));
                events.Add($"{piece.Side} Generals merged at {CellName(target)}.");
            }
            else if (captured is not null)
            {
                if (piece.Kind == PieceKind.General)
                    LastPieceRemovals.Add(new PieceRemovalEvent(captured.Id, piece.Id, target));
                DestroyPiece(captured, $"{piece.Kind} captured {captured.Kind}.");
                events.Add(previousEnPassantTarget == target
                    ? $"En passant captured {captured.Side} {captured.Kind}."
                    : $"Captured {captured.Side} {captured.Kind}.");
            }
        }

        var transport = split ? new TowerTransport([], 0) : PlanTowerTransport(piece, destination);
        var transportedCount = transport.Members.Count(move => move.Piece.Position != move.Destination);
        var movingIds = transport.Members.Select(move => move.Piece.Id).Append(piece.Id).ToHashSet();
        foreach (var (member, carriedTo) in transport.Members.Where(move => move.Piece.Position != move.Destination))
        {
            var collided = PieceAt(carriedTo);
            if (collided is null || movingIds.Contains(collided.Id) || collided.Side == member.Side) continue;
            DestroyPiece(collided, $"{member.Kind} in the moving tower captured {collided.Kind}.");
            events.Add($"Carried {member.Side} {member.Kind} captured {collided.Side} {collided.Kind}.");
        }
        piece.Position = destination;
        piece.HasMoved = true;
        if (PromotesGeneral(piece, destination))
        {
            piece.GeneralComponents = FullGeneralMask;
            piece.Promoted = true;
            events.Add($"{piece.Side} General promoted to a locked 1-1-1 General.");
        }
        foreach (var (member, carriedTo) in transport.Members)
        {
            var carriedFrom = member.Position;
            member.Position = carriedTo;
            if (carriedFrom == carriedTo) continue;
            member.HasMoved = true;
            LastFalls.Add(new PieceFallEvent(member.Id, member.Side, member.Kind,
                carriedFrom, carriedTo, false, true));
        }
        if (transportedCount > 0)
            events.Add($"{transportedCount + 1}-piece section moved together.");
        if (transport.KnockedOff > 0)
            events.Add(piece.Kind == PieceKind.Knight
                ? $"An obstruction left {transport.KnockedOff} tower piece(s) behind!"
                : $"An obstruction knocked {transport.KnockedOff} piece(s) off the moving tower!");

        if (castling)
        {
            var direction = Math.Sign(target.X - from.X);
            var rookFrom = new Int3(direction < 0 ? 0 : 7, from.Y, from.Z);
            var rook = PieceAt(rookFrom);
            if (rook is not null)
            {
                var rookTo = new Int3(target.X - direction, from.Y, from.Z);
                rook.Position = rookTo;
                rook.HasMoved = true;
                LastFalls.Add(new PieceFallEvent(rook.Id, rook.Side, rook.Kind, rookFrom, rookTo, false, true));
                events.Add(direction > 0 ? "Castled kingside." : "Castled queenside.");
            }
        }
        if (piece.Kind == PieceKind.Pawn && Plane == MovementPlane.XY && from.Z == target.Z &&
            Math.Abs(target.Y - from.Y) == 2)
        {
            EnPassantPawnId = piece.Id;
            EnPassantTarget = new Int3(from.X, (from.Y + target.Y) / 2, from.Z);
        }
        if (Winner is not null) return FinishMove(promotionClockWasRunning);
        ResolveGravity(events, releasesWallLatch ? piece.Id : null);
        if (Winner is not null) return FinishMove(promotionClockWasRunning);

        if (Pieces.Contains(piece) && piece.Kind == PieceKind.Pawn && OnEnemyBackRank(piece))
        {
            PendingPromotionPieceId = piece.Id;
            events.Add("Pawn reached the far rank — choose a promotion, then return it home to awaken true-3D movement.");
        }
        foreach (var candidate in Pieces.Where(p => p.Kind is not (PieceKind.Pawn or PieceKind.General) && !p.Promoted &&
                     (p.PawnOrigin ? OnOwnHomeRank(p) : OnEnemyBackRank(p))))
        {
            candidate.Promoted = true;
            events.Add(candidate.PawnOrigin
                ? $"{candidate.Side} {candidate.Kind} returned home and awakened its true-3D movement."
                : $"{candidate.Side} {candidate.Kind} awakened its true-3D movement.");
        }

        var moved = excavating ? $"{piece.Side} {piece.Kind} excavated " +
            (piece.Kind == PieceKind.General ? $"{CellName(target)}." : $"along {Plane}.") :
            $"{piece.Side} {piece.Kind}: {CellName(from)} → {CellName(target)}" +
            (piece.Kind == PieceKind.General ? "." : $" on {Plane}.");
        Message = events.Count == 0 ? moved : moved + "  " + string.Join("  ", events);
        return FinishMove(promotionClockWasRunning);
    }

    private bool FinishMove(bool promotionClockWasRunning)
    {
        SelectedId = null;
        if (promotionClockWasRunning && Pieces.Count == 2 &&
            Pieces.All(piece => piece.Kind == PieceKind.King) &&
            Pieces.Any(piece => piece.Promoted) && !Pieces.All(piece => piece.Promoted))
            KingTurnsRemaining = KingTurnLimit;
        if (Winner is null && PendingPromotionPieceId is null)
        {
            Turn = Turn == Side.White ? Side.Black : Side.White;
            if (!_testingKingEscape && Pieces.Count == 2 && Pieces.All(piece => piece.Kind == PieceKind.King))
            {
                var mover = Pieces[0].Side == Turn ? 0 : 1;
                var king = Pieces[mover];
                var enemy = Pieces[1 - mover];
                if (king.Promoted && enemy.Promoted)
                {
                    Message = "Draw — insufficient mating material.";
                }
                else
                {
                    var hasEscape = HasKingEscape(mover);
                    if (!hasEscape && KingAttacks(enemy, king.Position))
                    {
                        Winner = enemy.Side;
                        Message = $"{king.Side} is checkmated. {enemy.Side} wins!";
                    }
                    else if (DrawReason is { } reason)
                    {
                        Message = $"Draw — {reason.ToLowerInvariant()}.";
                    }
                }
            }
        }
        return true;
    }

    private static bool KingAttacks(ChessPiece king, Int3 target)
    {
        var delta = target - king.Position;
        return Math.Abs(delta.X) <= 1 && Math.Abs(delta.Y) <= 1 && Math.Abs(delta.Z) <= 1 &&
               (king.Promoted || delta.X == 0 || delta.Y == 0 || delta.Z == 0);
    }

    private bool HasKingEscape(int mover)
    {
        var king = Pieces[mover];
        var enemy = Pieces[1 - mover];
        // A supported, empty step on the settled surface cannot disturb
        // terrain. Most positions have one well clear of the opposing king.
        for (var dx = -1; dx <= 1; dx++)
        for (var dy = -1; dy <= 1; dy++)
        {
            if (dx == 0 && dy == 0) continue;
            var to = king.Position + new Int3(dx, dy, 0);
            if (Math.Abs(to.X - enemy.Position.X) <= 1 && Math.Abs(to.Y - enemy.Position.Y) <= 1 &&
                Math.Abs(to.Z - enemy.Position.Z) <= 1) continue;
            if (IsEmpty(to) && (to.Z == 0 || IsSolid(to with { Z = to.Z - 1 }))) return true;
        }

        // Use the usual legal targets and physics, but never adjudicate a
        // second draw inside these probes. Count the actual landing of a hop.
        var probe = CloneForSimulation();
        probe._testingKingEscape = true;
        probe.SelectedId = king.Id;
        foreach (var move in probe.MoveOptions())
        {
            var next = probe.CloneForSimulation();
            next.Plane = move.Plane;
            var moved = next.Pieces[mover];
            var opponent = next.Pieces[1 - mover];
            next.ApplyGeneratedMove(moved, move.Target, split: false);
            if (next.Winner == Turn) return true;
            if (next.Winner is not null || KingAttacks(opponent, moved.Position)) continue;
            if (moved.Position != king.Position || opponent.Position != enemy.Position ||
                moved.Promoted != king.Promoted || opponent.Promoted != enemy.Promoted ||
                next.LastTerrainChanges.Count != 0) return true;
        }
        return false;
    }

    public bool Promote(PieceKind kind)
    {
        if (IsGameOver || kind is not (PieceKind.Queen or PieceKind.Rook or PieceKind.Bishop or PieceKind.Knight or PieceKind.Trishop) ||
            PendingPromotionPieceId is not { } pieceId) return false;
        var pawn = Pieces.FirstOrDefault(piece => piece.Id == pieceId && piece.Kind == PieceKind.Pawn);
        if (pawn is null) return false;
        pawn.Kind = kind;
        pawn.Promoted = false;
        pawn.PawnOrigin = true;
        PendingPromotionPieceId = null;
        Message = $"{pawn.Side} Pawn promoted to {kind}. Return it to its own home rank to awaken true-3D movement.";
        if (Winner is null) Turn = Turn == Side.White ? Side.Black : Side.White;
        return true;
    }

    private static bool OnEnemyBackRank(ChessPiece piece) => piece.Side == Side.White ? piece.Position.Y == 7 : piece.Position.Y == 0;
    private static bool OnOwnHomeRank(ChessPiece piece) => piece.Side == Side.White ? piece.Position.Y == 0 : piece.Position.Y == 7;

    private bool RemoveTerrain(Int3 p, List<string> events, int? pieceId = null, Int3? contact = null)
    {
        if (!IsSolid(p)) return false;
        Solids[p.X, p.Y, p.Z] = false; LastTerrainChanges.Add(new TerrainChangeEvent(p, false, pieceId, contact ?? p)); DisturbedTerrain.Add(p); RevealedClues.Add(p);
        if (IsMine(p)) DetonateMine(p, events, pieceId, contact ?? p);
        return true;
    }

    private void DetonateMine(Int3 p, List<string> events, int? sourcePieceId, Int3 contact)
    {
        Mines[p.X, p.Y, p.Z] = false; var casualties = 0;
        foreach (var observation in ScanObservations.Where(observation => observation.Cells.Contains(p)))
            observation.MineCount = Math.Max(0, observation.MineCount - 1);
        for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) for (var dz = -1; dz <= 1; dz++)
        {
            var blast = p + new Int3(dx, dy, dz); RevealedClues.Add(blast);
            foreach (var victim in Pieces.Where(piece => piece.Position == blast).ToList())
            {
                LastPieceRemovals.Add(new PieceRemovalEvent(victim.Id, sourcePieceId, contact));
                DestroyPiece(victim, $"{victim.Kind} was caught in a mine blast."); casualties++;
            }
        }
        events.Add($"Mine detonated at {CellName(p)}: {casualties} piece(s) hit; terrain outside the dent was untouched.");
    }

    private void ResolveGravity(List<string> events, int? releasedPawnId = null)
    {
        int? environmentPieceId = null;
        Int3? environmentContact = null;
        // Work bottom-up until terrain and every piece column are stable.
        for (var pass = 0; pass < 256; pass++)
        {
            // Treat each falling tower as a projectile. Resolve the environment
            // cascade caused by its last collision before tracing its next fall.
            var changed = ResolveTerrainGravity(events, environmentPieceId, environmentContact);
            if (changed) continue;
            environmentPieceId = null;
            environmentContact = null;
            for (var x = 0; x < 8 && !changed; x++)
            for (var y = 0; y < 8 && !changed; y++)
            {
                var column = Pieces.Where(p => p.Position.X == x && p.Position.Y == y)
                    .OrderBy(p => p.Position.Z).ToList();
                for (var i = 0; i < column.Count; i++)
                {
                    var bottom = column[i];
                    if (bottom.Position.Z == 0 || HasSupport(bottom.Position, releasedPawnId)) continue;

                    var tower = new List<ChessPiece> { bottom };
                    var nextZ = bottom.Position.Z + 1;
                    while (true)
                    {
                        var above = column.FirstOrDefault(p => p.Position.Z == nextZ);
                        if (above is null || above.Kind == PieceKind.General) break;
                        tower.Add(above);
                        nextZ++;
                    }

                    var supportZ = FindSupportZ(x, y, bottom.Position.Z - 1);
                    var landingZ = supportZ + 1;
                    var fall = bottom.Position.Z - landingZ;
                    if (fall <= 0) continue;

                    if (fall == 1)
                    {
                        foreach (var member in tower)
                        {
                            var from = member.Position;
                            member.Position = member.Position with { Z = member.Position.Z - 1 };
                            LastFalls.Add(new PieceFallEvent(member.Id, member.Side, member.Kind, from, member.Position, false));
                        }
                        events.Add(tower.Count > 1 ? "Tower settled safely by 1 cell." : "Piece settled safely by 1 cell.");
                    }
                    else
                    {
                        var impactPiece = supportZ >= 0 ? PieceAt(new Int3(x, y, supportZ)) : null;
                        var pieceBrokeFall = impactPiece is not null;
                        var impactBaseZ = Math.Max(0, supportZ);
                        (int PieceId, Int3 Contact)? afterContact = null;
                        if (supportZ >= 0 && Solids[x, y, supportZ])
                        {
                            var contact = new Int3(x, y, supportZ);
                            var mineContact = IsMine(contact);
                            RemoveTerrain(contact, events, bottom.Id, contact);
                            environmentPieceId = bottom.Id;
                            environmentContact = contact;
                            events.Add($"Impact shattered cube {CellName(contact)}!");
                            if (mineContact)
                            {
                                for (var projectileIndex = 0; projectileIndex < tower.Count; projectileIndex++)
                                {
                                    var member = tower[projectileIndex];
                                    var from = member.Position;
                                    var at = new Int3(x, y, Math.Min(BoardHeight - 1, contact.Z + projectileIndex));
                                    var perished = projectileIndex <= 1;
                                    LastFalls.Add(new PieceFallEvent(member.Id, member.Side, member.Kind, from, at, perished));
                                    if (perished) DestroyPiece(member, $"{member.Kind} was destroyed by a mine during its fall.");
                                    else member.Position = at;
                                }
                                events.Add($"The falling projectile struck a mine at {CellName(contact)} and stopped at the blast.");
                                changed = true;
                                break;
                            }
                        }
                        else if (impactPiece is not null)
                        {
                            var impact = PlanPieceImpact(impactPiece, fall);
                            var settledBaseZ = impact.BaseZ;
                            if (impact.GeneralCount > 0)
                            {
                                for (var t = 0; t < tower.Count; t++)
                                    MoveImpactMember(tower[t], new Int3(x, y, landingZ + t), null);
                                afterContact = (bottom.Id, new Int3(x, y, landingZ));
                                events.Add($"{impact.GeneralCount} floating General(s) cushioned the impact.");
                            }

                            if (impact.Crushed is { } crushedBottom)
                            {
                                var crushContact = impact.GeneralCount > 0
                                    ? new Int3(x, y, settledBaseZ) : impactPiece.Position;
                                LastPieceRemovals.Add(new PieceRemovalEvent(crushedBottom.Id, bottom.Id, crushContact));
                                DestroyPiece(crushedBottom, $"The bottom {crushedBottom.Kind} was squashed beneath its tower!");
                                events.Add($"{crushedBottom.Side} {crushedBottom.Kind} at the tower base was squashed!");
                                var craterZ = ExcavateCraterBelow(x, y, settledBaseZ - 1, events, bottom.Id);
                                if (craterZ >= 0)
                                {
                                    settledBaseZ = craterZ;
                                    environmentPieceId = bottom.Id;
                                    environmentContact = new Int3(x, y, craterZ);
                                    events.Add($"The squashed piece left a crater at {CellName(new Int3(x, y, craterZ))}!");
                                }
                            }

                            for (var standingIndex = 0; standingIndex < impact.Survivors.Count; standingIndex++)
                                MoveImpactMember(impact.Survivors[standingIndex],
                                    new Int3(x, y, settledBaseZ + standingIndex), afterContact);
                            impactBaseZ = settledBaseZ + impact.Survivors.Count;
                        }

                        // Towers always lose their bottom piece on a long drop. A lone piece
                        // also perishes at 4+ cells unless another piece absorbed the impact.
                        var baseZ = impactBaseZ;
                        if (!pieceBrokeFall && (tower.Count > 1 || fall >= 4))
                        {
                            var casualty = tower[0];
                            LastFalls.Add(new PieceFallEvent(casualty.Id, casualty.Side, casualty.Kind,
                                casualty.Position, new Int3(x, y, baseZ), true));
                            DestroyPiece(casualty, tower.Count > 1
                                ? $"The bottom {casualty.Kind} perished in a long tower fall."
                                : $"{casualty.Kind} perished in a {fall}-cell fall.");
                            tower.RemoveAt(0);
                            events.Add(tower.Count > 0 ? "The tower's bottom piece perished." : $"The falling piece perished after {fall} cells.");
                        }

                        for (var t = 0; t < tower.Count; t++)
                            MoveImpactMember(tower[t], new Int3(x, y, baseZ + t), afterContact);
                    }
                    if (releasedPawnId is { } pawnId && tower.Any(member => member.Id == pawnId))
                        releasedPawnId = null;
                    changed = true;
                    break;
                }
            }
            if (!changed || Winner is not null) break;
        }
    }

    private List<ChessPiece> StationaryTower(ChessPiece top)
    {
        var result = new List<ChessPiece>();
        for (var z = top.Position.Z; z >= 0; z--)
        {
            if (PieceAt(top.Position with { Z = z }) is not { } member) break;
            result.Insert(0, member);
        }
        return result;
    }

    private PieceImpact PlanPieceImpact(ChessPiece contact, int pressure)
    {
        const int cushioningPerGeneral = 3;
        var supported = new List<ChessPiece>();
        var generalCount = 0;
        while (true)
        {
            var tower = StationaryTower(contact);
            var lowestGeneral = tower.FindIndex(member => member.Kind == PieceKind.General);
            if (lowestGeneral < 0)
            {
                supported.InsertRange(0, tower.Skip(1));
                return new PieceImpact(supported, tower[0].Position.Z, tower[0], generalCount);
            }

            // The lowest General suspends all riders, including any other
            // Generals in the same section. Each body cushions once.
            var section = tower.GetRange(lowestGeneral, tower.Count - lowestGeneral);
            supported.InsertRange(0, section);
            var count = section.Count(member => member.Kind == PieceKind.General);
            generalCount += count;
            var bottom = section[0].Position;
            var supportZ = FindSupportZ(bottom.X, bottom.Y, bottom.Z - 1);
            var drop = Math.Min(pressure, bottom.Z - supportZ - 1);
            if (drop == pressure || pressure - cushioningPerGeneral * count < 2)
                return new PieceImpact(supported, bottom.Z - drop, null, generalCount);

            // Once the gap closes, any remaining impact reaches the next
            // stack. Terrain and the arena floor instead squash this General.
            pressure -= cushioningPerGeneral * count;
            if (supportZ >= 0 && PieceAt(bottom with { Z = supportZ }) is { } obstruction)
            {
                contact = obstruction;
                continue;
            }

            supported.RemoveAt(0);
            return new PieceImpact(supported, supportZ + 1, section[0], generalCount);
        }
    }

    private void MoveImpactMember(ChessPiece member, Int3 destination, (int PieceId, Int3 Contact)? afterContact)
    {
        if (member.Position == destination || !Pieces.Contains(member)) return;
        var from = member.Position;
        member.Position = destination;
        LastFalls.Add(new PieceFallEvent(member.Id, member.Side, member.Kind, from, destination, false,
            AfterContact: afterContact));
    }

    private bool ResolveTerrainGravity(List<string> events, int? pieceId = null, Int3? contact = null)
    {
        // A flat solid 3x3 shelf with an entirely empty 3x3 layer beneath it
        // loses its center cube to gravity. One cell is resolved per pass so
        // larger collapses cascade predictably.
        for (var z = 1; z < BoardHeight; z++)
        for (var x = 1; x < 7; x++)
        for (var y = 1; y < 7; y++)
        {
            if (!Solids[x, y, z]) continue;
            var flatPatch = true;
            var supportedBelow = false;
            for (var dx = -1; dx <= 1; dx++)
            for (var dy = -1; dy <= 1; dy++)
            {
                flatPatch &= Solids[x + dx, y + dy, z];
                supportedBelow |= Solids[x + dx, y + dy, z - 1];
            }
            if (!flatPatch || supportedBelow) continue;
            var center = new Int3(x, y, z);
            var disturbedNearby = DisturbedTerrain.Any(p => Math.Max(Math.Max(Math.Abs(p.X - x), Math.Abs(p.Y - y)), Math.Abs(p.Z - z)) <= 1);
            if (CavernProtected.Contains(center) && !disturbedNearby) continue;

            RemoveTerrain(center, events, pieceId, contact ?? center);
            var hitZ = -1;
            ChessPiece? hitPiece = null;
            for (var scan = z - 1; scan >= 0; scan--)
            {
                hitPiece = PieceAt(new Int3(x, y, scan));
                if (hitPiece is not null || Solids[x, y, scan])
                {
                    hitZ = scan;
                    break;
                }
            }

            int landingZ;
            if (hitPiece is not null)
            {
                LastPieceRemovals.Add(new PieceRemovalEvent(hitPiece.Id, pieceId, contact ?? center));
                DestroyPiece(hitPiece, $"{hitPiece.Kind} was squashed by a falling cube cell.");
                events.Add($"Falling terrain squashed {hitPiece.Side} {hitPiece.Kind}!");
                var craterZ = ExcavateCraterBelow(x, y, hitZ - 1, events, pieceId);
                landingZ = craterZ >= 0 ? craterZ : hitZ;
                if (craterZ >= 0)
                    events.Add($"The crushed piece left a crater at {CellName(new Int3(x, y, craterZ))}!");
            }
            else
            {
                landingZ = Math.Max(0, hitZ + 1);
            }
            Solids[x, y, landingZ] = true;
            LastTerrainChanges.Add(new TerrainChangeEvent(new Int3(x, y, landingZ), true, pieceId, contact ?? center));
            events.Add($"Unsupported 3×3 shelf collapsed: center cube fell {z - landingZ} cell(s).");
            return true;
        }
        return false;
    }

    private int ExcavateCraterBelow(int x, int y, int startZ, List<string> events, int? pieceId = null)
    {
        for (var z = startZ; z >= 0; z--)
        {
            if (!Solids[x, y, z]) continue;
            RemoveTerrain(new Int3(x, y, z), events, pieceId);
            return z;
        }
        return -1;
    }

    private bool HasSupport(Int3 p, int? releasedPawnId = null)
    {
        if (p.Z <= 0) return true;
        var below = p with { Z = p.Z - 1 };
        var piece = PieceAt(p);
        return piece?.Kind == PieceKind.General || IsSolid(below) || PieceAt(below) is not null ||
               (piece?.Kind == PieceKind.Pawn && piece.Id != releasedPawnId && IsWallLatched(p));
    }

    private bool CanPawnRest(Int3 p)
    {
        if (!IsInside(p)) return false;
        if (p.Z == 0) return true;
        var below = p with { Z = p.Z - 1 };
        return IsSolid(below) || PieceAt(below) is not null || IsWallLatched(p);
    }

    private bool IsWallLatched(Int3 p)
    {
        Int3[] neighbors =
        [
            new(p.X + 1, p.Y, p.Z), new(p.X - 1, p.Y, p.Z),
            new(p.X, p.Y + 1, p.Z), new(p.X, p.Y - 1, p.Z)
        ];
        return neighbors.Any(IsSolid);
    }

    private int FindSupportZ(int x, int y, int startZ, int? excludedPieceId = null)
    {
        for (var z = startZ; z >= 0; z--)
        {
            if (Solids[x, y, z]) return z;
            var occupant = PieceAt(new Int3(x, y, z));
            if (occupant is not null && occupant.Id != excludedPieceId) return z;
        }
        return -1;
    }

    private void DestroyPiece(ChessPiece piece, string reason)
    {
        Pieces.Remove(piece);
        if (piece.Kind == PieceKind.King)
        {
            Winner = piece.Side == Side.White ? Side.Black : Side.White;
            Message = reason + $"  {Winner} wins!";
        }
    }

    public bool Undo()
    {
        if (_history.Count == 0) return false;
        var snapshot = _history[^1];
        _history.RemoveAt(_history.Count - 1);
        Solids = (bool[,,])snapshot.Solids.Clone();
        Mines = (bool[,,])snapshot.Mines.Clone();
        RevealedClues = new HashSet<Int3>(snapshot.RevealedClues);
        ScanObservations = snapshot.ScanObservations.Select(observation => observation.Clone()).ToList();
        CavernProtected = new HashSet<Int3>(snapshot.CavernProtected);
        DisturbedTerrain = new HashSet<Int3>(snapshot.DisturbedTerrain);
        Pieces = snapshot.Pieces.Select(p => p.Clone()).ToList();
        Turn = snapshot.Turn;
        Plane = snapshot.Plane;
        Winner = snapshot.Winner;
        KingTurnsRemaining = snapshot.KingTurnsRemaining;
        Message = "Move undone.";
        SelectedId = snapshot.SelectedId;
        EnPassantPawnId = snapshot.EnPassantPawnId;
        EnPassantTarget = snapshot.EnPassantTarget;
        PendingPromotionPieceId = snapshot.PendingPromotionPieceId;
        _nextId = snapshot.NextId;
        LastFalls.Clear();
        LastTerrainChanges.Clear();
        LastPieceRemovals.Clear();
        return true;
    }

    private void PushHistory() => _history.Add(new Snapshot((bool[,,])Solids.Clone(), (bool[,,])Mines.Clone(),
        new HashSet<Int3>(RevealedClues), ScanObservations.Select(observation => observation.Clone()).ToList(),
        new HashSet<Int3>(CavernProtected), new HashSet<Int3>(DisturbedTerrain), Pieces.Select(p => p.Clone()).ToList(), Turn, Plane, Winner, KingTurnsRemaining, Message, SelectedId,
        EnPassantPawnId, EnPassantTarget, PendingPromotionPieceId, _nextId));

    internal TerrariumModel HistoricalPosition(int move)
    {
        var snapshot = _history[move];
        return new TerrariumModel(false)
        {
            Solids = (bool[,,])snapshot.Solids.Clone(),
            Mines = (bool[,,])snapshot.Mines.Clone(),
            RevealedClues = new HashSet<Int3>(snapshot.RevealedClues),
            MinesweeperEnabled = MinesweeperEnabled,
            Pieces = snapshot.Pieces.Select(piece => piece.Clone()).ToList(),
            Turn = snapshot.Turn,
            Winner = snapshot.Winner,
            KingTurnsRemaining = snapshot.KingTurnsRemaining
        };
    }

    public ChessPiece? PieceAt(Int3 p) => Pieces.FirstOrDefault(piece => piece.Position == p);
    public bool IsSolid(Int3 p) => IsInside(p) && Solids[p.X, p.Y, p.Z];
    public bool IsEmpty(Int3 p) => IsInside(p) && !IsSolid(p) && PieceAt(p) is null;
    public static bool IsInside(Int3 p) => p.X is >= 0 and < BoardSide &&
        p.Y is >= 0 and < BoardSide && p.Z is >= 0 and < BoardHeight;

    internal static bool IsInClueVolume(Int3 p) => p.X is >= -1 and <= BoardSide &&
        p.Y is >= -1 and <= BoardSide && p.Z is >= -1 and <= BoardHeight;

    public int SurfaceZ(int x, int y)
    {
        for (var z = BoardHeight - 1; z >= 0; z--)
            if (Solids[x, y, z]) return z;
        return -1;
    }

    public int PredictedFall(Int3 p)
    {
        if (!IsInside(p) || Selected?.Kind == PieceKind.General) return 0;
        var support = FindSupportZ(p.X, p.Y, p.Z - 1, SelectedId);
        return Math.Max(0, p.Z - (support + 1));
    }

    public MoveOutcome PredictOutcome(Int3 target)
    {
        if (IsExcavationTarget(target)) return MoveOutcome.Excavation;
        var moving = Selected;
        if (moving?.Kind == PieceKind.General) return MoveOutcome.Safe;
        var releasesWallLatch = moving is { Kind: PieceKind.Pawn } && Plane != MovementPlane.XY &&
                                target.X == moving.Position.X && target.Y == moving.Position.Y &&
                                target.Z > moving.Position.Z;
        if (moving is { Kind: PieceKind.Pawn } && !releasesWallLatch && CanPawnRest(target))
            return MoveOutcome.Safe;
        var supportZ = FindSupportZ(target.X, target.Y, target.Z - 1, SelectedId);
        var fall = Math.Max(0, target.Z - (supportZ + 1));
        if (fall < 2) return MoveOutcome.Safe;

        // A 2–3 cell impact creates a crater but is survivable. At 4+ cells,
        // only another piece at the impact point can break the fall.
        var impactPiece = supportZ >= 0 ? PieceAt(new Int3(target.X, target.Y, supportZ)) : null;
        if (moving is not null && impactPiece is not null &&
            StationaryTower(impactPiece).Any(member => member.Kind == PieceKind.General))
        {
            // Use the impact resolver for cushioning previews. Hidden mines
            // remain unknown until the player actually triggers or scouts them.
            var simulation = CloneForSimulation();
            simulation.Mines = new bool[BoardSide, BoardSide, BoardHeight];
            if (simulation.TryMove(target))
            {
                if (simulation.Pieces.All(piece => piece.Id != moving.Id)) return MoveOutcome.Fatal;
                return simulation.LastTerrainChanges.Count > 0 || simulation.LastPieceRemovals.Count > 0
                    ? MoveOutcome.CraterSurvived : MoveOutcome.Safe;
            }
        }

        var pieceBreaksFall = impactPiece is not null && impactPiece.Id != SelectedId;
        var movingTower = moving is not null &&
                          PlanTowerTransport(moving, target).Members.Any(move =>
                              move.Destination == target + new Int3(0, 0, 1));
        return !pieceBreaksFall && (movingTower || fall >= 4)
            ? MoveOutcome.Fatal
            : MoveOutcome.CraterSurvived;
    }

    public MoveOutcome PredictOutcome(MoveOption move)
    {
        var previousPlane = Plane;
        Plane = move.Plane;
        try { return PredictOutcome(move.Target); }
        finally { Plane = previousPlane; }
    }

    public static string CellName(Int3 p) => $"{(char)('A' + p.X)}{p.Y + 1}·{p.Z}";

    public bool IsExcavationTarget(Int3 p) => Selected is { } piece && IsSolid(p) && CanExcavate(piece, p);

    internal ChessPiece? CapturablePiece(MoveOption move, bool split = false)
    {
        if (Selected is not { } piece || IsSolid(move.Target)) return null;
        var occupant = PieceAt(move.Target);
        if (occupant is null && piece.Kind == PieceKind.Pawn && move.Plane == MovementPlane.XY &&
            EnPassantTarget == move.Target && EnPassantPawnId is { } pawnId)
            occupant = Pieces.FirstOrDefault(candidate => candidate.Id == pawnId);
        if (occupant is null || occupant.Side == piece.Side) return null;
        return split || SplitsToPromote(piece, move.Target) || !UpwardCarriedIds(piece).Contains(occupant.Id)
            ? occupant : null;
    }

    private bool CanExcavate(ChessPiece piece, Int3 target)
    {
        if (piece.Kind == PieceKind.General)
            return GeneralSteps.Any(step => step.Offset == target - piece.Position &&
                piece.GeneralComponents.HasFlag(step.Component));
        if (piece.Kind != PieceKind.Pawn) return target.Z >= piece.Position.Z;
        return Plane != MovementPlane.XY && IsWallLatched(piece.Position) &&
               target == piece.Position + new Int3(0, 0, 1);
    }

    private static Int3 MoveDestination(ChessPiece piece, Int3 target, bool excavating)
    {
        if (!excavating) return target;
        return piece.Kind switch
        {
            PieceKind.Knight => piece.Position,
            PieceKind.King or PieceKind.General => target,
            PieceKind.Rook or PieceKind.Bishop or PieceKind.Queen or PieceKind.Trishop => target - StepToward(piece.Position, target),
            _ => piece.Position
        };
    }

    private static Int3 StepToward(Int3 from, Int3 to) => new(
        Math.Sign(to.X - from.X), Math.Sign(to.Y - from.Y), Math.Sign(to.Z - from.Z));

    private static (Int3, Int3) PlaneAxes(MovementPlane plane) => plane switch
    {
        MovementPlane.XY => (new Int3(1, 0, 0), new Int3(0, 1, 0)),
        MovementPlane.XZ => (new Int3(1, 0, 0), new Int3(0, 0, 1)),
        _ => (new Int3(0, 1, 0), new Int3(0, 0, 1))
    };
}
