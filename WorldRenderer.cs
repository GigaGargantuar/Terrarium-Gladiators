using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;

namespace TerrariumGladiators;

public readonly record struct RenderPiece(ChessPiece Piece, Vector3 Position, float Opacity);

public sealed class WorldRenderer : IDisposable
{
    private const float GeneralHalfSize = .31f;
    private const float GeneralRailWidth = .06f;
    private const float MoveHintSize = .34f;
    private static readonly Color ExcavationColor = new(255, 185, 72);
    private static readonly Color CaptureColor = new(255, 76, 86);

    private readonly record struct Triangle(VertexPositionColor A, VertexPositionColor B, VertexPositionColor C, Vector3 Center);
    private readonly record struct MoveHint(MoveOption Move, Vector3 Center, Vector3 U, Vector3 V,
        Vector3 Normal, bool IsCube, bool IsHiddenExcavation);

    private readonly GraphicsDevice _graphics;
    private readonly BasicEffect _effect;
    private readonly PieceModelLibrary _pieceModels;
    private readonly List<Triangle> _opaque = new(20_000);
    private readonly List<Triangle> _transparent = new(20_000);
    private readonly List<Triangle> _overlay = new();
    private Viewport _worldViewport;
    private Matrix _view;
    private Matrix _projection;
    private Vector3 _cameraPosition;
    private Vector3 _cameraRight;
    private Vector3 _cameraUp;

    public float Yaw { get; set; }
    public float HeightOffset { get; set; }
    public Vector3 CameraTargetOffset { get; set; }
    public float ElevationDegrees { get; set; } = 45f;
    public float Zoom { get; set; } = 1f;
    public float CameraZ => _cameraPosition.Z;
    public bool LayerFocus { get; set; }
    public int FocusLayer { get; set; } = 8;
    private int FocusStart => Math.Clamp(FocusLayer, 0, TerrariumModel.BoardHeight - 2);
    private bool InFocusWindow(int z) => z >= FocusStart && z <= FocusStart + 1;

    public WorldRenderer(GraphicsDevice graphics)
    {
        _graphics = graphics;
        _pieceModels = PieceModelLibrary.Load(System.IO.Path.Combine(AppContext.BaseDirectory, "Content", "Pieces"));
        _effect = new BasicEffect(graphics)
        {
            VertexColorEnabled = true,
            LightingEnabled = false,
            World = Matrix.Identity
        };
        UpdateCamera();
    }

    public void Draw(TerrariumModel model, bool[,,]? terrainOverride, bool[,,]? mineOverride,
        IReadOnlySet<Int3>? clueOverride, IReadOnlyList<RenderPiece> pieces, IReadOnlyList<MoveOption> legalMoves,
        bool showBotMarks, Vector2? hoverPoint = null, bool split = false)
    {
        UpdateCamera();
        _opaque.Clear();
        _transparent.Clear();
        _overlay.Clear();

        var solids = terrainOverride ?? model.Solids;
        var hints = BuildHintGeometry(model, legalMoves);
        var hoveredMove = hoverPoint is { } point ? PickMove(model, hints, point, split) : null;
        var highlightedCell = hoveredMove is { } move && model.IsSolid(move.Target) &&
            hints.Any(hint => hint.Move == move && !hint.IsHiddenExcavation) ? move.Target : (Int3?)null;
        var highlightedPiece = hoveredMove is { } capture ? model.CapturablePiece(capture, split)?.Id : null;
        BuildTerrain(solids, highlightedCell);
        BuildLayerGuide();
        BuildCellMarks(model, solids, showBotMarks);
        BuildClues(model, solids, mineOverride ?? model.Mines, clueOverride ?? model.RevealedClues);
        BuildMoveHints(model, hints, highlightedCell);
        foreach (var rendered in pieces.OrderBy(p => Vector3.DistanceSquared(p.Position, _cameraPosition)).Reverse())
            BuildPiece(rendered, rendered.Piece.Id == model.SelectedId, rendered.Piece.Id == highlightedPiece);

        var previousViewport = _graphics.Viewport;
        _graphics.Viewport = _worldViewport;
        _effect.View = _view;
        _effect.Projection = _projection;
        _graphics.RasterizerState = RasterizerState.CullNone;

        Flush(_opaque, BlendState.Opaque, DepthStencilState.Default, false);
        Flush(_transparent, BlendState.AlphaBlend, DepthStencilState.DepthRead, true);
        Flush(_overlay, BlendState.AlphaBlend, DepthStencilState.None, true);
        _graphics.Viewport = previousViewport;
    }

    public Vector2 Project(Vector3 world)
    {
        UpdateCamera();
        var projected = _worldViewport.Project(world, _projection, _view, Matrix.Identity);
        return new Vector2(projected.X, projected.Y);
    }

    public Vector2 ProjectTarget(TerrariumModel model, MoveOption move)
    {
        UpdateCamera();
        var center = DescribeMoveHint(model, move).Center;
        var projected = _worldViewport.Project(center, _projection, _view, Matrix.Identity);
        return new Vector2(projected.X, projected.Y);
    }

    public MoveOption? PickMove(TerrariumModel model, IReadOnlyList<MoveOption> moves, Vector2 screen, bool split)
    {
        if (moves.Count == 0) return null;
        UpdateCamera();
        return PickMove(model, BuildHintGeometry(model, moves), screen, split);
    }

    private MoveOption? PickMove(TerrariumModel model, IReadOnlyList<MoveHint> hints, Vector2 screen, bool split)
    {
        if (hints.Count == 0) return null;
        var (origin, direction) = ScreenRay(screen);
        var ray = new Ray(origin, direction);
        var terrain = PickCell(ray, model.Solids);
        var piece = PickPiece(origin, direction, model.Pieces);
        var terrainDistance = terrain?.Distance ?? float.MaxValue;
        var pieceDistance = piece?.Distance ?? float.MaxValue;

        if (piece is { } frontPiece && pieceDistance < terrainDistance)
            foreach (var hint in hints)
                if (model.CapturablePiece(hint.Move, split)?.Id == frontPiece.Piece.Id) return hint.Move;

        MoveOption? hidden = null;
        var hiddenDistance = float.MaxValue;
        foreach (var hint in hints)
        {
            if (!hint.IsHiddenExcavation) continue;
            var distance = HintDistance(ray, hint);
            if (distance >= hiddenDistance) continue;
            hidden = hint.Move;
            hiddenDistance = distance;
        }
        if (hidden is not null) return hidden;

        if (terrain is { } frontCell && terrainDistance < pieceDistance)
            foreach (var hint in hints)
                if (hint.Move.Target == frontCell.Cell && !hint.IsHiddenExcavation) return hint.Move;

        MoveOption? nearest = null;
        var nearestDistance = MathF.Min(terrainDistance, pieceDistance);
        foreach (var hint in hints)
        {
            if (hint.IsHiddenExcavation || model.IsSolid(hint.Move.Target)) continue;
            var distance = HintDistance(ray, hint);
            if (distance >= nearestDistance) continue;
            nearest = hint.Move;
            nearestDistance = distance;
        }
        return nearest;
    }

    public (Int3 Cell, float Distance)? PickCell(Vector2 screen, bool[,,] solids, IReadOnlyList<ChessPiece> pieces)
    {
        UpdateCamera();
        var (origin, direction) = ScreenRay(screen);
        var occupied = pieces.Select(piece => piece.Position).ToHashSet();
        return PickCell(new Ray(origin, direction), solids, occupied: occupied);
    }

    private (Int3 Cell, float Distance)? PickCell(Ray ray, bool[,,] solids, float limit = float.MaxValue, HashSet<Int3>? occupied = null)
    {
        Int3? best = null;
        var bestDistance = limit;
        var bottom = LayerFocus ? FocusStart : 0;
        var top = LayerFocus ? FocusStart + 2 : TerrariumModel.BoardHeight;

        for (var x = 0; x < TerrariumModel.BoardSide; x++)
        for (var y = 0; y < TerrariumModel.BoardSide; y++)
        {
            var min = new Vector3(x - .5f, y - .5f, bottom);
            var max = new Vector3(x + .5f, y + .5f, top);
            if (ray.Intersects(new BoundingBox(min, max)) is not { } columnDistance || columnDistance >= bestDistance)
                continue;
            for (var z = bottom; z < top; z++)
            {
                if (!solids[x, y, z]) continue;
                var cell = new Int3(x, y, z);
                if (occupied?.Contains(cell) == true) continue;
                var box = new BoundingBox(min with { Z = z }, max with { Z = z + 1 });
                if (ray.Intersects(box) is not { } distance || distance >= bestDistance) continue;
                best = cell;
                bestDistance = distance;
            }
        }
        return best is { } cellHit ? (cellHit, bestDistance) : null;
    }

    public (ChessPiece Piece, float Distance)? PickPiece(Vector2 screen, IReadOnlyList<ChessPiece> pieces)
    {
        UpdateCamera();
        var (origin, direction) = ScreenRay(screen);
        return PickPiece(origin, direction, pieces);
    }

    private static (ChessPiece Piece, float Distance)? PickPiece(Vector3 origin, Vector3 direction,
        IReadOnlyList<ChessPiece> pieces)
    {
        ChessPiece? best = null;
        var bestDistance = float.MaxValue;
        foreach (var piece in pieces)
        {
            var distance = piece.Kind == PieceKind.General
                ? RayGeneralDistance(origin, direction, piece.Position)
                : RayPieceDistance(origin, direction, piece);
            if (distance >= bestDistance) continue;
            best = piece;
            bestDistance = distance;
        }
        return best is not null ? (best, bestDistance) : null;
    }

    private (Vector3 Origin, Vector3 Direction) ScreenRay(Vector2 screen)
    {
        var near = _worldViewport.Unproject(new Vector3(screen, 0f), _projection, _view, Matrix.Identity);
        var far = _worldViewport.Unproject(new Vector3(screen, 1f), _projection, _view, Matrix.Identity);
        return (_cameraPosition, Vector3.Normalize(far - near));
    }

    private static float RayGeneralDistance(Vector3 origin, Vector3 direction, Int3 position)
    {
        var center = new Vector3(position.X, position.Y, position.Z + .5f);
        var extent = new Vector3(GeneralHalfSize + .06f);
        var bounds = new BoundingBox(center - extent, center + extent);
        return new Ray(origin, direction).Intersects(bounds) ?? float.MaxValue;
    }

    private static float RayPieceDistance(Vector3 origin, Vector3 direction, ChessPiece piece)
    {
        var position = new Vector3(piece.Position.X, piece.Position.Y, piece.Position.Z);
        var pedestal = RayCylinderDistance(origin, direction, position, .34f, .18f);
        var body = RayCylinderDistance(origin, direction, position + Vector3.UnitZ * .18f, .22f, .42f);
        var crown = RayCylinderDistance(origin, direction, position + Vector3.UnitZ * .45f,
            piece.Kind == PieceKind.Knight ? .36f : .24f, piece.Kind == PieceKind.Pawn ? .28f : .57f);
        return MathF.Min(pedestal, MathF.Min(body, crown));
    }

    private static float RayCylinderDistance(Vector3 origin, Vector3 direction, Vector3 position,
        float radius, float height)
    {
        var best = float.MaxValue;
        var ox = origin.X - position.X;
        var oy = origin.Y - position.Y;
        var a = direction.X * direction.X + direction.Y * direction.Y;
        if (a > .000001f)
        {
            var b = 2f * (ox * direction.X + oy * direction.Y);
            var c = ox * ox + oy * oy - radius * radius;
            var discriminant = b * b - 4f * a * c;
            if (discriminant >= 0f)
            {
                var root = MathF.Sqrt(discriminant);
                foreach (var distance in new[] { (-b - root) / (2f * a), (-b + root) / (2f * a) })
                {
                    var z = origin.Z + direction.Z * distance;
                    if (distance > 0f && z >= position.Z && z <= position.Z + height)
                        best = MathF.Min(best, distance);
                }
            }
        }
        if (MathF.Abs(direction.Z) > .000001f)
        {
            foreach (var z in new[] { (float)position.Z, position.Z + height })
            {
                var distance = (z - origin.Z) / direction.Z;
                var x = ox + direction.X * distance;
                var y = oy + direction.Y * distance;
                if (distance > 0f && x * x + y * y <= radius * radius)
                    best = MathF.Min(best, distance);
            }
        }
        return best;
    }

    private void UpdateCamera()
    {
        _worldViewport = new Viewport(0, 0, 1050, 900);
        var target = new Vector3(3.5f, 3.5f, 7.4f + HeightOffset) + CameraTargetOffset;
        const float orbitDistance = 18.384777f;
        var elevation = MathHelper.ToRadians(MathHelper.Clamp(ElevationDegrees, -90f, 90f));
        var horizontal = new Vector3(MathF.Sin(Yaw), -MathF.Cos(Yaw), 0);
        var right = new Vector3(MathF.Cos(Yaw), MathF.Sin(Yaw), 0);
        var radial = horizontal * MathF.Cos(elevation) + Vector3.UnitZ * MathF.Sin(elevation);
        _cameraPosition = target + radial * orbitDistance;
        _cameraRight = right;
        _cameraUp = Vector3.Normalize(Vector3.Cross(radial, right));
        _view = Matrix.CreateLookAt(_cameraPosition, target, _cameraUp);
        // Match the former 17.6-unit orthographic framing at the orbit target,
        // then narrow or widen the perspective field of view for zoom.
        var zoom = MathHelper.Clamp(Zoom, .55f, 2.5f);
        var fieldOfView = 2f * MathF.Atan(8.8f / (orbitDistance * zoom));
        _projection = Matrix.CreatePerspectiveFieldOfView(fieldOfView, _worldViewport.AspectRatio, .1f, 80f);
    }

    private void BuildTerrain(bool[,,] solids, Int3? highlightedCell)
    {
        if (!LayerFocus)
        {
            for (var x = 0; x < TerrariumModel.BoardSide; x++)
            for (var y = 0; y < TerrariumModel.BoardSide; y++)
            for (var z = 0; z < TerrariumModel.BoardHeight; z++)
            {
                if (!solids[x, y, z]) continue;
                AddExposedCube(solids, x, y, z, highlightedCell == new Int3(x, y, z));
            }
            return;
        }

        // Layer focus is true isolation: only the chosen Z slice is rendered.
        for (var x = 0; x < TerrariumModel.BoardSide; x++)
        for (var y = 0; y < TerrariumModel.BoardSide; y++)
        for (var z = FocusStart; z <= FocusStart + 1; z++)
        {
            if (!solids[x, y, z]) continue;
            AddSliceCube(solids, x, y, z, highlightedCell == new Int3(x, y, z));
        }
    }

    private void AddExposedCube(bool[,,] solids, int x, int y, int z, bool highlighted)
    {
        var top = highlighted ? ExcavationColor : TerrainColor(x, y, z, 1f, 1f);
        var sideA = highlighted ? ShadeOpaque(ExcavationColor, .87f) : TerrainColor(x, y, z, .68f, 1f);
        var sideB = highlighted ? ShadeOpaque(ExcavationColor, .75f) : TerrainColor(x, y, z, .51f, 1f);
        if (!Solid(solids, x, y, z + 1)) AddCellFace(x, y, z, Face.Top, top, false);
        if (!Solid(solids, x, y, z - 1)) AddCellFace(x, y, z, Face.Bottom, sideB, false);
        if (!Solid(solids, x + 1, y, z)) AddCellFace(x, y, z, Face.East, sideA, false);
        if (!Solid(solids, x - 1, y, z)) AddCellFace(x, y, z, Face.West, sideB, false);
        if (!Solid(solids, x, y + 1, z)) AddCellFace(x, y, z, Face.South, sideA, false);
        if (!Solid(solids, x, y - 1, z)) AddCellFace(x, y, z, Face.North, sideB, false);
    }

    private void AddSliceCube(bool[,,] solids, int x, int y, int z, bool highlighted)
    {
        var top = highlighted ? ExcavationColor : TerrainColor(x, y, z, 1.18f, 1f);
        var side = highlighted ? ShadeOpaque(ExcavationColor, .87f) : TerrainColor(x, y, z, .78f, 1f);
        if (!RenderedSolid(solids, x, y, z + 1)) AddCellFace(x, y, z, Face.Top, top, false);
        if (!RenderedSolid(solids, x, y, z - 1)) AddCellFace(x, y, z, Face.Bottom, side, false);
        if (!RenderedSolid(solids, x + 1, y, z)) AddCellFace(x, y, z, Face.East, side, false);
        if (!RenderedSolid(solids, x - 1, y, z)) AddCellFace(x, y, z, Face.West, side, false);
        if (!RenderedSolid(solids, x, y + 1, z)) AddCellFace(x, y, z, Face.South, side, false);
        if (!RenderedSolid(solids, x, y - 1, z)) AddCellFace(x, y, z, Face.North, side, false);
    }

    private void BuildLayerGuide()
    {
        if (!LayerFocus) return;
        var color = new Color(65, 235, 213, 22);
        for (var layer = FocusStart; layer <= FocusStart + 1; layer++)
        {
            var z = layer + .012f;
            AddQuad(new Vector3(-.55f, -.55f, z), new Vector3(7.55f, -.55f, z),
                new Vector3(7.55f, 7.55f, z), new Vector3(-.55f, 7.55f, z), color, true);
            AddFrame(new Vector3(3.5f, 3.5f, z), new Vector2(8.18f), new Color(93, 255, 229, 155), .035f);
        }
    }

    private void BuildCellMarks(TerrariumModel model, bool[,,] solids, bool showBotMarks)
    {
        foreach (var cell in model.SafeMarks)
        {
            if (!Solid(solids, cell.X, cell.Y, cell.Z) || LayerFocus && !InFocusWindow(cell.Z)) continue;
            foreach (var geometry in CellFaces(cell, solids))
                AddPlaneFrame(geometry.Center + geometry.Normal * .018f, geometry.U, geometry.V,
                    .56f, new Color(73, 235, 207, 235), .055f);
        }
        foreach (var cell in model.MineFlags)
        {
            if (!Solid(solids, cell.X, cell.Y, cell.Z) || LayerFocus && !InFocusWindow(cell.Z)) continue;
            foreach (var geometry in CellFaces(cell, solids))
            {
                var diagonalA = Vector3.Normalize(geometry.U + geometry.V);
                var diagonalB = Vector3.Normalize(geometry.U - geometry.V);
                var center = geometry.Center + geometry.Normal * .035f;
                AddPlaneBox(center, diagonalA, diagonalB, new Vector3(.58f, .075f, .055f), new Color(247, 73, 97));
                AddPlaneBox(center, diagonalB, diagonalA, new Vector3(.58f, .075f, .055f), new Color(247, 73, 97));
            }
        }
        if (!showBotMarks) return;
        foreach (var cell in model.BotSafeMarks)
        {
            if (!Solid(solids, cell.X, cell.Y, cell.Z) || LayerFocus && !InFocusWindow(cell.Z)) continue;
            foreach (var geometry in CellFaces(cell, solids))
                AddPlaneFrame(geometry.Center + geometry.Normal * .022f, geometry.U, geometry.V,
                    .43f, new Color(86, 169, 255, 235), .045f);
        }
        foreach (var cell in model.BotMineFlags)
        {
            if (!Solid(solids, cell.X, cell.Y, cell.Z) || LayerFocus && !InFocusWindow(cell.Z)) continue;
            foreach (var geometry in CellFaces(cell, solids))
            {
                var diagonalA = Vector3.Normalize(geometry.U + geometry.V);
                var diagonalB = Vector3.Normalize(geometry.U - geometry.V);
                var center = geometry.Center + geometry.Normal * .041f;
                var color = new Color(255, 166, 72);
                AddPlaneBox(center, diagonalA, diagonalB, new Vector3(.43f, .06f, .05f), color);
                AddPlaneBox(center, diagonalB, diagonalA, new Vector3(.43f, .06f, .05f), color);
            }
        }
    }

    private bool RenderedSolid(bool[,,] solids, int x, int y, int z) =>
        Solid(solids, x, y, z) && (!LayerFocus || InFocusWindow(z));

    private IEnumerable<(Vector3 Center, Vector3 U, Vector3 V, Vector3 Normal)> CellFaces(Int3 cell, bool[,,] solids)
    {
        var normals = new[] { Vector3.UnitX, -Vector3.UnitX, Vector3.UnitY, -Vector3.UnitY, Vector3.UnitZ, -Vector3.UnitZ };
        foreach (var normal in normals)
        {
            var neighbor = cell + new Int3((int)normal.X, (int)normal.Y, (int)normal.Z);
            if (!RenderedSolid(solids, neighbor.X, neighbor.Y, neighbor.Z)) yield return CellFace(cell, normal);
        }
    }

    private static (Vector3 Center, Vector3 U, Vector3 V, Vector3 Normal) CellFace(Int3 cell, Vector3 normal)
    {
        var cellCenter = new Vector3(cell.X, cell.Y, cell.Z + .5f);
        Vector3 u, v;
        if (normal.X != 0)
        {
            u = normal.X > 0 ? Vector3.UnitY : -Vector3.UnitY; v = Vector3.UnitZ;
        }
        else if (normal.Y != 0)
        {
            u = normal.Y > 0 ? -Vector3.UnitX : Vector3.UnitX; v = Vector3.UnitZ;
        }
        else
        {
            u = Vector3.UnitX; v = normal.Z > 0 ? Vector3.UnitY : -Vector3.UnitY;
        }
        return (cellCenter + normal * .5f, u, v, normal);
    }

    private MoveHint[] BuildHintGeometry(TerrariumModel model, IReadOnlyList<MoveOption> moves) =>
        moves.Select(move => DescribeMoveHint(model, move)).ToArray();

    private MoveHint DescribeMoveHint(TerrariumModel model, MoveOption move)
    {
        var target = move.Target;
        var center = new Vector3(target.X, target.Y, target.Z + .49f);
        if (model.IsSolid(target))
        {
            var face = VisibleExcavationFace(target, model.Solids);
            return face is { } exposed
                ? new MoveHint(move, exposed.Center, exposed.U, exposed.V, exposed.Normal, false, false)
                : new MoveHint(move, center, default, default, default, true, true);
        }
        if (move.IsTrue3D || model.Selected?.Kind == PieceKind.General)
            return new MoveHint(move, center, default, default, default, true, false);

        var plane = MoveHintGeometry(move.Plane, target);
        return new MoveHint(move, plane.Center, plane.U, plane.V, plane.Normal, false, false);
    }

    private (Vector3 Center, Vector3 U, Vector3 V, Vector3 Normal)? VisibleExcavationFace(Int3 target, bool[,,] solids)
    {
        if (LayerFocus && !InFocusWindow(target.Z)) return null;
        foreach (var face in CellFaces(target, solids).OrderByDescending(face => Vector3.Dot(_cameraPosition - face.Center, face.Normal)))
        {
            if (Vector3.Dot(_cameraPosition - face.Center, face.Normal) <= 0f) continue;
            var surface = face.Center + face.Normal * .012f;
            foreach (var sample in FaceSamples(surface, face.U, face.V))
            {
                var offset = sample - _cameraPosition;
                var distance = offset.Length();
                if (PickCell(new Ray(_cameraPosition, Vector3.Normalize(offset)), solids, distance) is null)
                    return (sample, face.U, face.V, face.Normal);
            }
        }
        return null;
    }

    private static IEnumerable<Vector3> FaceSamples(Vector3 center, Vector3 u, Vector3 v)
    {
        yield return center;
        yield return center + (u + v) * .3f;
        yield return center + (u - v) * .3f;
        yield return center + (-u + v) * .3f;
        yield return center - (u + v) * .3f;
    }

    private static float HintDistance(Ray ray, MoveHint hint)
    {
        const float halfSize = MoveHintSize * .5f;
        if (hint.IsCube)
        {
            var halfExtent = new Vector3(halfSize);
            return ray.Intersects(new BoundingBox(hint.Center - halfExtent, hint.Center + halfExtent)) ?? float.MaxValue;
        }
        var denominator = Vector3.Dot(ray.Direction, hint.Normal);
        if (MathF.Abs(denominator) < .00001f) return float.MaxValue;
        var distance = Vector3.Dot(hint.Center - ray.Position, hint.Normal) / denominator;
        if (distance <= 0f) return float.MaxValue;
        var offset = ray.Position + ray.Direction * distance - hint.Center;
        return MathF.Abs(Vector3.Dot(offset, hint.U)) <= halfSize && MathF.Abs(Vector3.Dot(offset, hint.V)) <= halfSize
            ? distance : float.MaxValue;
    }

    private void BuildMoveHints(TerrariumModel model, IReadOnlyList<MoveHint> hints, Int3? highlightedCell)
    {
        foreach (var hint in hints)
        {
            if (hint.Move.Target == highlightedCell) continue;
            var outcome = model.PredictOutcome(hint.Move);
            var color = outcome switch
            {
                MoveOutcome.Excavation or MoveOutcome.CraterSurvived => ApplyOpacity(ExcavationColor, .82f),
                MoveOutcome.Fatal => new Color(255, 76, 86, 215),
                _ => new Color(72, 245, 209, 190)
            };
            if (hint.IsCube)
            {
                AddBox(hint.Center, new Vector3(MoveHintSize), color, true, hint.IsHiddenExcavation ? _overlay : null);
                continue;
            }
            const float halfSize = MoveHintSize * .5f;
            AddQuad(hint.Center - hint.U * halfSize - hint.V * halfSize,
                hint.Center + hint.U * halfSize - hint.V * halfSize,
                hint.Center + hint.U * halfSize + hint.V * halfSize,
                hint.Center - hint.U * halfSize + hint.V * halfSize, color, true);
            AddPlaneFrame(hint.Center + hint.Normal * .006f, hint.U, hint.V,
                MoveHintSize, Color.Multiply(color, 1.3f), .011f);
        }
    }

    private void BuildClues(TerrariumModel model, bool[,,] solids, bool[,,] mines, IReadOnlySet<Int3> revealedClues)
    {
        foreach (var cell in revealedClues)
        {
            var clue = ClueAt(cell, mines);
            if (clue is null || (!LayerFocus && clue == 0) || (LayerFocus && !InFocusWindow(cell.Z)) ||
                Solid(solids, cell.X, cell.Y, cell.Z)) continue;

            var digits = clue.Value.ToString();
            var scale = digits.Length > 1 ? .68f : 1f;
            var color = clue >= 4 ? new Color(255, 102, 122) :
                clue >= 2 ? new Color(255, 209, 102) : clue == 0 ? new Color(54, 115, 119) : new Color(127, 255, 240);
            for (var index = 0; index < digits.Length; index++)
            {
                var offset = (index - (digits.Length - 1) / 2f) * .38f * scale;
                foreach (var segment in DigitSegments(digits[index]))
                {
                    var (x, y, horizontal) = segment switch
                    {
                        'a' => (0f, .25f, true), 'b' => (.16f, .13f, false),
                        'c' => (.16f, -.13f, false), 'd' => (0f, -.25f, true),
                        'e' => (-.16f, -.13f, false), 'f' => (-.16f, .13f, false),
                        _ => (0f, 0f, true)
                    };
                    var center = new Vector3(cell.X, cell.Y, cell.Z + .49f) +
                                 _cameraRight * (offset + x * scale) + _cameraUp * (y * scale);
                    var size = horizontal ? new Vector3(.30f * scale, .065f * scale, .07f) :
                        new Vector3(.065f * scale, .23f * scale, .07f);
                    AddPlaneBox(center, _cameraRight, _cameraUp, size, color);
                }
            }
        }
    }

    private static int? ClueAt(Int3 cell, bool[,,] mines)
    {
        if (!TerrariumModel.IsInClueVolume(cell) || MineAt(cell, mines)) return null;
        var count = 0;
        for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) for (var dz = -1; dz <= 1; dz++)
            if (MineAt(cell + new Int3(dx, dy, dz), mines)) count++;
        return count;
    }

    private static bool MineAt(Int3 cell, bool[,,] mines) => TerrariumModel.IsInside(cell) && mines[cell.X, cell.Y, cell.Z];

    private static string DigitSegments(char digit) => digit switch
    {
        '0' => "abcdef", '1' => "bc", '2' => "abdeg", '3' => "abcdg", '4' => "bcfg",
        '5' => "acdfg", '6' => "acdefg", '7' => "abc", '8' => "abcdefg", '9' => "abcdfg",
        _ => string.Empty
    };

    private void AddPlaneBox(Vector3 center, Vector3 u, Vector3 v, Vector3 size, Color color)
    {
        var hu = u * size.X / 2f; var hv = v * size.Y / 2f;
        var hw = Vector3.Normalize(Vector3.Cross(u, v)) * size.Z / 2f;
        var b00 = center - hu - hv - hw; var b10 = center + hu - hv - hw;
        var b11 = center + hu + hv - hw; var b01 = center - hu + hv - hw;
        var t00 = b00 + hw * 2; var t10 = b10 + hw * 2; var t11 = b11 + hw * 2; var t01 = b01 + hw * 2;
        AddQuad(t00, t10, t11, t01, color, false);
        AddQuad(b01, b11, b10, b00, Color.Multiply(color, .48f), false);
        AddQuad(b10, b11, t11, t10, Color.Multiply(color, .72f), false);
        AddQuad(b01, b00, t00, t01, Color.Multiply(color, .58f), false);
        AddQuad(b00, b10, t10, t00, Color.Multiply(color, .57f), false);
        AddQuad(b11, b01, t01, t11, Color.Multiply(color, .68f), false);
    }

    private (Vector3 Center, Vector3 U, Vector3 V, Vector3 Normal) MoveHintGeometry(
        MovementPlane plane, Int3 target)
    {
        // XY destinations sit on the landing surface. Vertical destinations
        // occupy the center of their cell and face the selected movement plane.
        if (plane == MovementPlane.XZ)
        {
            var normal = CameraFacingNormal(Vector3.UnitY, target.Y);
            return (new Vector3(target.X, target.Y, target.Z + .49f) + normal * .012f,
                Vector3.UnitX, Vector3.UnitZ, normal);
        }
        if (plane == MovementPlane.YZ)
        {
            var normal = CameraFacingNormal(Vector3.UnitX, target.X);
            return (new Vector3(target.X, target.Y, target.Z + .49f) + normal * .012f,
                Vector3.UnitY, Vector3.UnitZ, normal);
        }

        var above = _cameraPosition.Z >= target.Z + .5f;
        var normalZ = above ? Vector3.UnitZ : -Vector3.UnitZ;
        var z = target.Z + (above ? .025f : -.025f);
        return (new Vector3(target.X, target.Y, z), Vector3.UnitX, above ? Vector3.UnitY : -Vector3.UnitY, normalZ);
    }

    private Vector3 CameraFacingNormal(Vector3 axis, float coordinate)
    {
        var cameraCoordinate = axis.X != 0 ? _cameraPosition.X : _cameraPosition.Y;
        return cameraCoordinate >= coordinate ? axis : -axis;
    }

    private void BuildPiece(RenderPiece rendered, bool selected, bool captured)
    {
        var p = rendered.Piece;
        var opacity = rendered.Opacity;
        var transparent = opacity < .98f;
        var body = ApplyOpacity(captured ? CaptureColor : p.Side == Side.White ? new Color(235, 225, 199) : new Color(35, 41, 55), opacity);
        var trim = ApplyOpacity(captured ? ShadeOpaque(CaptureColor, .88f) : p.Side == Side.White ? new Color(73, 218, 200) : new Color(231, 83, 109), opacity);
        var dark = ApplyOpacity(captured ? ShadeOpaque(CaptureColor, .7f) : p.Side == Side.White ? new Color(154, 158, 146) : new Color(12, 16, 24), opacity);
        var at = rendered.Position;

        if (selected)
        {
            AddDisc(at + new Vector3(0, 0, .015f), .48f, 24, ApplyOpacity(new Color(78, 255, 224, 115), opacity), true);
            AddRing(at + new Vector3(0, 0, .021f), .49f, .035f, 28, ApplyOpacity(new Color(119, 255, 233), opacity), true);
        }

        if (p.Kind == PieceKind.General)
        {
            BuildGeneral(rendered, body, trim, transparent, captured);
            return;
        }

        if (_pieceModels.TryGet(p.Side, p.Kind, out var model))
        {
            BuildImportedPiece(rendered, model, transparent, captured);
            return;
        }

        AddCylinder(at, .34f, .11f, 20, trim, transparent);
        AddCylinder(at + new Vector3(0, 0, .09f), .28f, .10f, 20, body, transparent);
        AddCone(at + new Vector3(0, 0, .18f), .22f, .42f, 20, dark, transparent);

        var crown = at + new Vector3(0, 0, .57f);
        switch (p.Kind)
        {
            case PieceKind.Pawn:
                AddSphere(crown, .16f, 10, 8, body, transparent);
                break;
            case PieceKind.Rook:
                AddCylinder(crown - new Vector3(0, 0, .03f), .22f, .26f, 12, body, transparent);
                for (var i = 0; i < 4; i++)
                {
                    var a = i * MathHelper.PiOver2;
                    AddBox(crown + new Vector3(MathF.Cos(a) * .15f, MathF.Sin(a) * .15f, .17f), new Vector3(.14f, .14f, .16f), trim, transparent);
                }
                break;
            case PieceKind.Knight:
                AddSphere(crown + new Vector3(0, 0, .02f), .19f, 9, 7, body, transparent);
                AddCone(crown + new Vector3(0, -.04f, .05f), .18f, .42f, 12, body, transparent, Matrix.CreateRotationX(-.72f));
                AddSphere(crown + new Vector3(0, -.24f, .31f), .12f, 9, 7, body, transparent);
                break;
            case PieceKind.Bishop:
                AddSphere(crown, .19f, 12, 8, body, transparent);
                AddCone(crown + new Vector3(0, 0, .16f), .12f, .30f, 12, trim, transparent);
                break;
            case PieceKind.Trishop:
                AddSphere(crown, .18f, 12, 8, body, transparent);
                for (var i = 0; i < 3; i++)
                {
                    var a = i * MathHelper.TwoPi / 3f;
                    AddCone(crown + new Vector3(MathF.Cos(a) * .12f, MathF.Sin(a) * .12f, .10f), .08f, .30f, 8, trim, transparent);
                }
                break;
            case PieceKind.Queen:
                AddCone(crown - new Vector3(0, 0, .02f), .25f, .28f, 16, body, transparent);
                for (var i = 0; i < 5; i++)
                {
                    var a = i * MathHelper.TwoPi / 5f;
                    AddSphere(crown + new Vector3(MathF.Cos(a) * .20f, MathF.Sin(a) * .20f, .27f), .065f, 7, 5, trim, transparent);
                }
                break;
            case PieceKind.King:
                AddSphere(crown, .18f, 12, 8, body, transparent);
                AddBox(crown + new Vector3(0, 0, .28f), new Vector3(.07f, .07f, .33f), trim, transparent);
                AddBox(crown + new Vector3(0, 0, .34f), new Vector3(.28f, .07f, .07f), trim, transparent);
                break;
        }
    }

    private void BuildImportedPiece(RenderPiece rendered, PieceMesh model, bool transparent, bool captured)
    {
        var piece = rendered.Piece;
        var materialStrength = captured ? 1f : .70f + .30f *
            (model.MaterialColor.X + model.MaterialColor.Y + model.MaterialColor.Z) / 3f;
        var baseColor = captured ? CaptureColor : piece.Side == Side.White
            ? new Color(235, 225, 199)
            : new Color(70, 77, 96);
        var lightDirection = Vector3.Normalize(new Vector3(-.35f, -.55f, .95f));
        var anchor = rendered.Position;

        Vector3 ToArena(Vector3 point) => piece.Side == Side.White
            ? new Vector3(anchor.X + point.X, anchor.Y - point.Z, anchor.Z + point.Y - model.MinimumY)
            : new Vector3(anchor.X - point.X, anchor.Y + point.Z, anchor.Z + point.Y - model.MinimumY);

        foreach (var triangle in model.Triangles)
        {
            var a = ToArena(triangle.A);
            var b = ToArena(triangle.B);
            var c = ToArena(triangle.C);
            var normal = Vector3.Normalize(Vector3.Cross(b - a, c - a));
            var light = .58f + .42f * MathF.Max(0f, Vector3.Dot(normal, lightDirection));
            var color = ApplyOpacity(Color.Multiply(baseColor, materialStrength * light), rendered.Opacity);
            AddTriangle(a, b, c, color, transparent);
        }
    }

    private void BuildGeneral(RenderPiece rendered, Color body, Color sideTint, bool transparent, bool captured)
    {
        var piece = rendered.Piece;
        var center = rendered.Position + Vector3.UnitZ * .5f;
        var frame = ApplyOpacity(captured ? ShadeOpaque(CaptureColor, .7f) : piece.Side == Side.White ? new Color(74, 133, 138) : new Color(146, 78, 96),
            rendered.Opacity);
        var marker = piece.Promoted && !captured ? ApplyOpacity(new Color(255, 204, 104), rendered.Opacity) : sideTint;
        var fill = captured || piece.Side == Side.White ? body : ApplyOpacity(new Color(60, 70, 87), rendered.Opacity);
        AddBox(center, new Vector3(.61f), fill, transparent);
        const float railLength = GeneralHalfSize * 2 + GeneralRailWidth;
        for (var first = -1; first <= 1; first += 2)
        for (var second = -1; second <= 1; second += 2)
        {
            var a = first * GeneralHalfSize;
            var b = second * GeneralHalfSize;
            AddBox(center + new Vector3(0, a, b), new Vector3(railLength, GeneralRailWidth, GeneralRailWidth), frame, transparent);
            AddBox(center + new Vector3(a, 0, b), new Vector3(GeneralRailWidth, railLength, GeneralRailWidth), frame, transparent);
            AddBox(center + new Vector3(a, b, 0), new Vector3(GeneralRailWidth, GeneralRailWidth, railLength), frame, transparent);
        }

        foreach (var (offset, component) in TerrariumModel.GeneralSteps)
        {
            if (!piece.GeneralComponents.HasFlag(component)) continue;
            var markerSize = component switch
            {
                GeneralComponent.SpaceDiagonal => new Vector3(.108f),
                GeneralComponent.PlaneDiagonal => new Vector3(offset.X == 0 ? .132f : .085f,
                    offset.Y == 0 ? .132f : .085f, offset.Z == 0 ? .132f : .085f),
                _ => new Vector3(offset.X != 0 ? .055f : .132f,
                    offset.Y != 0 ? .055f : .132f, offset.Z != 0 ? .055f : .132f)
            };
            var markerDistance = component == GeneralComponent.Orthogonal ? GeneralHalfSize + .012f : GeneralHalfSize;
            var markerCenter = center + new Vector3(offset.X, offset.Y, offset.Z) * markerDistance;
            AddBox(markerCenter, markerSize, marker, transparent);
        }
    }

    private enum Face { Top, Bottom, East, West, North, South }

    private void AddCellFace(int x, int y, int z, Face face, Color color, bool transparent)
    {
        var min = new Vector3(x - .5f, y - .5f, z);
        var max = new Vector3(x + .5f, y + .5f, z + 1f);
        switch (face)
        {
            case Face.Top: AddQuad(new(min.X, min.Y, max.Z), new(max.X, min.Y, max.Z), new(max.X, max.Y, max.Z), new(min.X, max.Y, max.Z), color, transparent); break;
            case Face.Bottom: AddQuad(new(min.X, max.Y, min.Z), new(max.X, max.Y, min.Z), new(max.X, min.Y, min.Z), new(min.X, min.Y, min.Z), color, transparent); break;
            case Face.East: AddQuad(new(max.X, min.Y, min.Z), new(max.X, max.Y, min.Z), new(max.X, max.Y, max.Z), new(max.X, min.Y, max.Z), color, transparent); break;
            case Face.West: AddQuad(new(min.X, max.Y, min.Z), new(min.X, min.Y, min.Z), new(min.X, min.Y, max.Z), new(min.X, max.Y, max.Z), color, transparent); break;
            case Face.North: AddQuad(new(min.X, min.Y, min.Z), new(max.X, min.Y, min.Z), new(max.X, min.Y, max.Z), new(min.X, min.Y, max.Z), color, transparent); break;
            case Face.South: AddQuad(new(max.X, max.Y, min.Z), new(min.X, max.Y, min.Z), new(min.X, max.Y, max.Z), new(max.X, max.Y, max.Z), color, transparent); break;
        }
    }

    private static bool Solid(bool[,,] solids, int x, int y, int z) =>
        TerrariumModel.IsInside(new Int3(x, y, z)) && solids[x, y, z];

    private static Color TerrainColor(int x, int y, int z, float shade, float opacity)
    {
        // Including Z in the parity reverses the checkerboard on every layer.
        var baseColor = (x + y + z) % 2 == 0
            ? new Color(237, 214, 176)
            : new Color(184, 135, 98);
        return ApplyOpacity(Color.Multiply(baseColor, shade), opacity);
    }

    private static Color ApplyOpacity(Color color, float opacity) =>
        new(color.R, color.G, color.B, (byte)Math.Clamp((int)(color.A * opacity), 0, 255));

    private void AddCylinder(Vector3 center, float radius, float height, int segments, Color color, bool transparent)
    {
        var top = center.Z + height;
        for (var i = 0; i < segments; i++)
        {
            var a = i * MathHelper.TwoPi / segments;
            var b = (i + 1) * MathHelper.TwoPi / segments;
            var p0 = center + new Vector3(MathF.Cos(a) * radius, MathF.Sin(a) * radius, 0);
            var p1 = center + new Vector3(MathF.Cos(b) * radius, MathF.Sin(b) * radius, 0);
            var p2 = new Vector3(p1.X, p1.Y, top);
            var p3 = new Vector3(p0.X, p0.Y, top);
            var shade = .68f + .25f * MathF.Max(0, MathF.Sin(a));
            AddQuad(p0, p1, p2, p3, Color.Multiply(color, shade), transparent);
            AddTriangle(new Vector3(center.X, center.Y, top), p3, p2, color, transparent);
        }
    }

    private void AddCone(Vector3 center, float radius, float height, int segments, Color color, bool transparent, Matrix? rotation = null)
    {
        var transform = rotation ?? Matrix.Identity;
        var tipLocal = new Vector3(0, 0, height);
        for (var i = 0; i < segments; i++)
        {
            var a = i * MathHelper.TwoPi / segments;
            var b = (i + 1) * MathHelper.TwoPi / segments;
            var p0 = Vector3.Transform(new Vector3(MathF.Cos(a) * radius, MathF.Sin(a) * radius, 0), transform) + center;
            var p1 = Vector3.Transform(new Vector3(MathF.Cos(b) * radius, MathF.Sin(b) * radius, 0), transform) + center;
            var tip = Vector3.Transform(tipLocal, transform) + center;
            AddTriangle(p0, p1, tip, Color.Multiply(color, .72f + .24f * MathF.Max(0, MathF.Sin(a))), transparent);
        }
    }

    private void AddSphere(Vector3 center, float radius, int longitude, int latitude, Color color, bool transparent)
    {
        for (var lat = 0; lat < latitude; lat++)
        {
            var p0 = -MathHelper.PiOver2 + lat * MathHelper.Pi / latitude;
            var p1 = -MathHelper.PiOver2 + (lat + 1) * MathHelper.Pi / latitude;
            for (var lon = 0; lon < longitude; lon++)
            {
                var a0 = lon * MathHelper.TwoPi / longitude;
                var a1 = (lon + 1) * MathHelper.TwoPi / longitude;
                Vector3 Point(float p, float a) => center + new Vector3(MathF.Cos(p) * MathF.Cos(a), MathF.Cos(p) * MathF.Sin(a), MathF.Sin(p)) * radius;
                AddQuad(Point(p0, a0), Point(p0, a1), Point(p1, a1), Point(p1, a0), Color.Multiply(color, .82f + .18f * MathF.Sin(p1)), transparent);
            }
        }
    }

    private void AddBox(Vector3 center, Vector3 size, Color color, bool transparent, List<Triangle>? layer = null)
    {
        var min = center - size / 2f; var max = center + size / 2f;
        AddQuad(new(min.X, min.Y, max.Z), new(max.X, min.Y, max.Z), new(max.X, max.Y, max.Z), new(min.X, max.Y, max.Z), color, transparent, layer);
        AddQuad(new(min.X, max.Y, min.Z), new(max.X, max.Y, min.Z), new(max.X, min.Y, min.Z), new(min.X, min.Y, min.Z), Color.Multiply(color, .48f), transparent, layer);
        AddQuad(new(max.X, min.Y, min.Z), new(max.X, max.Y, min.Z), new(max.X, max.Y, max.Z), new(max.X, min.Y, max.Z), Color.Multiply(color, .72f), transparent, layer);
        AddQuad(new(min.X, max.Y, min.Z), new(min.X, min.Y, min.Z), new(min.X, min.Y, max.Z), new(min.X, max.Y, max.Z), Color.Multiply(color, .58f), transparent, layer);
        AddQuad(new(min.X, min.Y, min.Z), new(max.X, min.Y, min.Z), new(max.X, min.Y, max.Z), new(min.X, min.Y, max.Z), Color.Multiply(color, .57f), transparent, layer);
        AddQuad(new(max.X, max.Y, min.Z), new(min.X, max.Y, min.Z), new(min.X, max.Y, max.Z), new(max.X, max.Y, max.Z), Color.Multiply(color, .68f), transparent, layer);
    }

    private void AddDisc(Vector3 center, float radius, int segments, Color color, bool transparent)
    {
        for (var i = 0; i < segments; i++)
        {
            var a = i * MathHelper.TwoPi / segments; var b = (i + 1) * MathHelper.TwoPi / segments;
            AddTriangle(center, center + new Vector3(MathF.Cos(a) * radius, MathF.Sin(a) * radius, 0), center + new Vector3(MathF.Cos(b) * radius, MathF.Sin(b) * radius, 0), color, transparent);
        }
    }

    private void AddRing(Vector3 center, float radius, float width, int segments, Color color, bool transparent)
    {
        for (var i = 0; i < segments; i++)
        {
            var a = i * MathHelper.TwoPi / segments; var b = (i + 1) * MathHelper.TwoPi / segments;
            Vector3 P(float angle, float r) => center + new Vector3(MathF.Cos(angle) * r, MathF.Sin(angle) * r, 0);
            AddQuad(P(a, radius), P(b, radius), P(b, radius - width), P(a, radius - width), color, transparent);
        }
    }

    private void AddFrame(Vector3 center, Vector2 size, Color color, float width)
    {
        var x = size.X / 2; var y = size.Y / 2;
        AddQuad(new(center.X - x, center.Y - y, center.Z), new(center.X + x, center.Y - y, center.Z), new(center.X + x, center.Y - y + width, center.Z), new(center.X - x, center.Y - y + width, center.Z), color, true);
        AddQuad(new(center.X - x, center.Y + y - width, center.Z), new(center.X + x, center.Y + y - width, center.Z), new(center.X + x, center.Y + y, center.Z), new(center.X - x, center.Y + y, center.Z), color, true);
        AddQuad(new(center.X - x, center.Y - y, center.Z), new(center.X - x + width, center.Y - y, center.Z), new(center.X - x + width, center.Y + y, center.Z), new(center.X - x, center.Y + y, center.Z), color, true);
        AddQuad(new(center.X + x - width, center.Y - y, center.Z), new(center.X + x, center.Y - y, center.Z), new(center.X + x, center.Y + y, center.Z), new(center.X + x - width, center.Y + y, center.Z), color, true);
    }

    private void AddPlaneFrame(Vector3 center, Vector3 u, Vector3 v, float size, Color color, float width)
    {
        var half = size / 2f;
        AddQuad(center - u * half - v * half, center + u * half - v * half,
            center + u * half - v * (half - width), center - u * half - v * (half - width), color, true);
        AddQuad(center - u * half + v * (half - width), center + u * half + v * (half - width),
            center + u * half + v * half, center - u * half + v * half, color, true);
        AddQuad(center - u * half - v * half, center - u * (half - width) - v * half,
            center - u * (half - width) + v * half, center - u * half + v * half, color, true);
        AddQuad(center + u * (half - width) - v * half, center + u * half - v * half,
            center + u * half + v * half, center + u * (half - width) + v * half, color, true);
    }

    private void AddQuad(Vector3 a, Vector3 b, Vector3 c, Vector3 d, Color color, bool transparent, List<Triangle>? layer = null)
    {
        AddTriangle(a, b, c, color, transparent, layer); AddTriangle(a, c, d, color, transparent, layer);
    }

    private void AddTriangle(Vector3 a, Vector3 b, Vector3 c, Color color, bool transparent, List<Triangle>? layer = null)
    {
        var triangle = new Triangle(new(a, color), new(b, color), new(c, color), (a + b + c) / 3f);
        (layer ?? (transparent ? _transparent : _opaque)).Add(triangle);
    }

    private static Color ShadeOpaque(Color color, float shade) => Color.Multiply(color, shade) with { A = color.A };

    private void Flush(List<Triangle> triangles, BlendState blend, DepthStencilState depth, bool sort)
    {
        if (triangles.Count == 0) return;
        IEnumerable<Triangle> ordered = sort ? triangles.OrderByDescending(t => Vector3.DistanceSquared(t.Center, _cameraPosition)) : triangles;
        var vertices = new VertexPositionColor[triangles.Count * 3];
        var index = 0;
        foreach (var triangle in ordered)
        {
            vertices[index++] = triangle.A; vertices[index++] = triangle.B; vertices[index++] = triangle.C;
        }
        _graphics.BlendState = blend;
        _graphics.DepthStencilState = depth;
        foreach (var pass in _effect.CurrentTechnique.Passes)
        {
            pass.Apply();
            _graphics.DrawUserPrimitives(PrimitiveType.TriangleList, vertices, 0, triangles.Count);
        }
    }

    public void Dispose() => _effect.Dispose();
}
