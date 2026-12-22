using System;
using System.Collections.Generic;
using System.Linq;
using System.Numerics;

namespace TerrariumGladiators;

public readonly record struct BotMove(int PieceId, MovementPlane Plane, Int3 Target, bool Split = false);

/// <summary>
/// Evaluates moves and replies with the game's terrain and gravity rules,
/// extending the search for forced wins against a lone king.
/// </summary>
public sealed class TerrariumBot
{
    private const int MateScore = 1_000_000;

    private static readonly IReadOnlyDictionary<PieceKind, int> PieceValues =
        new Dictionary<PieceKind, int>
        {
            [PieceKind.Pawn] = 100,
            [PieceKind.Knight] = 320,
            [PieceKind.Bishop] = 330,
            [PieceKind.Trishop] = 360,
            [PieceKind.Rook] = 500,
            [PieceKind.Queen] = 900,
            [PieceKind.King] = 20_000
        };

    public void ScoutAndMark(TerrariumModel position)
    {
        if (!position.MinesweeperEnabled || position.IsGameOver) return;

        var originalSelection = position.SelectedId;
        var side = position.Turn;
        var scans = 0;

        // Scouting is plane-agnostic: one use of a pattern covers its range-one
        // neighborhood across XY, XZ, and YZ.
        foreach (var piece in position.Pieces.Where(piece => piece.Side == side).ToList())
        {
            if (!position.Select(piece.Id)) continue;
            foreach (var pattern in position.ScoutPatterns(piece).ToList())
                if (position.Scout(pattern) is not null) scans++;
        }

        DeduceMineKnowledge(position);
        if (originalSelection is { } selected && position.Select(selected)) { }
        else position.ClearSelection();
        position.SetMessage(
            $"{side} bot used {scans} free scans and now marks " +
            $"{position.BotSafeMarks.Count} clear / {position.BotMineFlags.Count} mined cells.");
    }

    public BotMove? ChooseMove(TerrariumModel position)
    {
        if (position.IsGameOver || position.PendingPromotionPieceId is not null) return null;

        // Search only on clones so move generation cannot alter the displayed
        // movement plane, selection, message, or undo history.
        // The search receives only mines established by scouting or visible
        // clue deduction. The hidden mine array is deliberately discarded.
        var root = position.CloneForBotSearch();
        var botSide = root.Turn;
        var opponent = Other(botSide);
        var moves = GenerateMoves(root, botSide);
        if (moves.Count == 0) return null;

        var branches = new List<(BotMove Move, TerrariumModel Position)>(moves.Count);
        foreach (var move in moves)
        {
            var afterMove = ApplyMove(root, move);

            // Always take mate in one, whether it is a direct capture or a
            // king destroyed by the resulting terrain/gravity cascade.
            if (afterMove.Winner == botSide) return move;
            branches.Add((move, afterMove));
        }

        // Root branches share no mutable state, so reply searches can use the
        // available CPU cores without complicating the model itself.
        var start = Material(root, botSide);
        var analyses = branches.AsParallel().AsOrdered()
            .WithDegreeOfParallelism(Math.Max(1, Environment.ProcessorCount))
            .Select(branch =>
            {
                var score = EvaluateOpponentReplies(root, branch.Position, botSide, opponent, start);
                // In otherwise equal lines, prefer developing or promoting.
                var tieBreak = Evaluate(branch.Position, botSide, start);
                return (branch.Move, Score: score, TieBreak: tieBreak);
            })
            .ToList();

        return analyses.MaxBy(analysis => (analysis.Score, analysis.TieBreak)).Move;
    }

    private static void DeduceMineKnowledge(TerrariumModel position)
    {
        position.BotMineFlags.RemoveWhere(cell =>
            !TerrariumModel.IsInside(cell) || !position.IsSolid(cell) || cell.Z >= 7);
        position.BotSafeMarks.RemoveWhere(cell =>
            !TerrariumModel.IsInside(cell) || !position.IsSolid(cell));

        var knownMines = new HashSet<Int3>(position.BotMineFlags);
        var knownSafe = new HashSet<Int3>(position.BotSafeMarks);
        knownSafe.UnionWith(position.RevealedClues.Where(TerrariumModel.IsInside));

        var changed = true;
        while (changed)
        {
            changed = false;
            var constraints = VisibleConstraints(position, knownSafe, knownMines);
            foreach (var constraint in constraints)
            {
                if (constraint.Remaining == 0)
                    foreach (var cell in constraint.Cells)
                        changed |= knownSafe.Add(cell);
                else if (constraint.Remaining == constraint.Cells.Count)
                    foreach (var cell in constraint.Cells)
                        changed |= knownMines.Add(cell);
            }

            if (changed) continue;
            for (var i = 0; i < constraints.Count && !changed; i++)
            for (var j = 0; j < constraints.Count && !changed; j++)
            {
                if (i == j || constraints[i].Cells.Count >= constraints[j].Cells.Count ||
                    !constraints[i].Cells.IsSubsetOf(constraints[j].Cells)) continue;
                var difference = new HashSet<Int3>(constraints[j].Cells);
                difference.ExceptWith(constraints[i].Cells);
                var remaining = constraints[j].Remaining - constraints[i].Remaining;
                if (remaining == 0)
                    foreach (var cell in difference) changed |= knownSafe.Add(cell);
                else if (remaining == difference.Count)
                    foreach (var cell in difference) changed |= knownMines.Add(cell);
            }
        }

        knownSafe.ExceptWith(knownMines);
        position.BotMineFlags.UnionWith(knownMines);
        position.BotSafeMarks.UnionWith(knownSafe.Where(position.IsSolid));
        position.BotSafeMarks.ExceptWith(position.BotMineFlags);
    }

    private static List<ClueConstraint> VisibleConstraints(
        TerrariumModel position, HashSet<Int3> knownSafe, HashSet<Int3> knownMines)
    {
        var constraints = new List<ClueConstraint>();
        foreach (var clueCell in position.RevealedClues)
        {
            if (position.ClueAt(clueCell) is not { } clue) continue;
            var cells = new HashSet<Int3>();
            var adjacentKnownMines = 0;
            for (var dx = -1; dx <= 1; dx++)
            for (var dy = -1; dy <= 1; dy++)
            for (var dz = -1; dz <= 1; dz++)
            {
                if (dx == 0 && dy == 0 && dz == 0) continue;
                var cell = clueCell + new Int3(dx, dy, dz);
                if (!TerrariumModel.IsInside(cell) || cell.Z >= 7 || !position.IsSolid(cell)) continue;
                if (knownMines.Contains(cell)) adjacentKnownMines++;
                else if (!knownSafe.Contains(cell)) cells.Add(cell);
            }
            var remaining = clue - adjacentKnownMines;
            if (cells.Count > 0 && remaining >= 0 && remaining <= cells.Count)
                constraints.Add(new ClueConstraint(cells, remaining));
        }
        foreach (var observation in position.ScanObservations)
        {
            var cells = observation.Cells
                .Where(cell => cell.Z < 7 && position.IsSolid(cell) && !knownSafe.Contains(cell) && !knownMines.Contains(cell))
                .ToHashSet();
            var adjacentKnownMines = observation.Cells.Count(knownMines.Contains);
            var remaining = observation.MineCount - adjacentKnownMines;
            if (cells.Count > 0 && remaining >= 0 && remaining <= cells.Count)
                constraints.Add(new ClueConstraint(cells, remaining));
        }
        return constraints;
    }

    private static int EvaluateOpponentReplies(
        TerrariumModel root, TerrariumModel position, Side botSide, Side opponent, (int Balance, int Enemy) start)
    {
        if (position.Winner == opponent) return -MateScore;
        if (position.IsDraw) return 0;
        var defender = BareKing(position, opponent);
        if (defender is not null && Endgame.DefenderDistance(position) is { } distance)
            return MateScore - distance;

        var escapes = new HashSet<Int3>();
        var worstScore = int.MaxValue;
        var canDraw = false;
        var replies = GenerateMoves(position, opponent);
        foreach (var reply in replies)
        {
            var afterReply = ApplyMove(position, reply);
            if (afterReply.Winner == opponent) return -MateScore;
            if (afterReply.Winner == botSide) continue;
            if (afterReply.IsDraw)
            {
                canDraw = true;
                continue;
            }
            if (defender is not null)
            {
                // Several king steps can fall to the same cell. Score every
                // resulting position but count the escape square only once.
                var king = afterReply.Pieces.First(piece => piece.Id == defender.Id);
                if (CanFinish(afterReply, botSide, king.Position)) continue;
                escapes.Add(king.Position);
            }
            worstScore = Math.Min(worstScore, Evaluate(afterReply, botSide, start));
        }

        if (replies.Count == 0) worstScore = Evaluate(position, botSide, start);
        if (worstScore == int.MaxValue) return canDraw ? 0 : MateScore - 2;
        if (defender is not null) worstScore += (9 - escapes.Count) * 24;
        if (RepeatsFormation(root, position, botSide)) worstScore -= defender is null ? 38 : 135;
        return canDraw ? Math.Min(0, worstScore) : worstScore;
    }

    private static bool CanFinish(TerrariumModel position, Side attacker, Int3 king)
    {
        // A landing over the king can squash it. Let gravity resolve the
        // actual impact, including any intervening pieces or Generals.
        foreach (var move in GenerateMoves(position, attacker))
            if (move.Target.X == king.X && move.Target.Y == king.Y &&
                (move.Target.Z == king.Z || move.Target.Z >= king.Z + 3) &&
                ApplyMove(position, move).Winner == attacker)
                return true;
        return false;
    }

    private static bool RepeatsFormation(TerrariumModel root, TerrariumModel position, Side side)
    {
        if (position.LastTerrainChanges.Count > 0 || position.Pieces.Count != root.Pieces.Count) return false;

        static IEnumerable<(int, PieceKind, Int3, bool, GeneralComponent)> Formation(
            IEnumerable<ChessPiece> pieces, Side side) =>
            pieces.Where(p => p.Side == side)
                .Select(p => (p.Id, p.Kind, p.Position, p.Promoted, p.GeneralComponents));

        var current = Formation(position.Pieces, side).ToArray();
        return Formation(root.Pieces, side).SequenceEqual(current) ||
               root.RecentPositions.Any(pieces => Formation(pieces, side).SequenceEqual(current));
    }

    private static (int Balance, int Enemy) Material(TerrariumModel position, Side side)
    {
        int own = 0, enemy = 0;
        foreach (var piece in position.Pieces)
        {
            if (piece.Side == side) own += Value(piece);
            else enemy += Value(piece);
        }
        return (own - enemy, enemy);
    }

    private static int Value(ChessPiece piece) => piece.Kind == PieceKind.General
        ? 200 * BitOperations.PopCount((uint)piece.GeneralComponents)
        : PieceValues[piece.Kind];

    private static ChessPiece? BareKing(TerrariumModel position, Side side)
    {
        ChessPiece? king = null;
        foreach (var piece in position.Pieces)
        {
            if (piece.Side != side) continue;
            if (piece.Kind != PieceKind.King || king is not null) return null;
            king = piece;
        }
        return king;
    }

    private static int Center(Int3 p) => 14 - Math.Abs(p.X * 2 - 7) - Math.Abs(p.Y * 2 - 7);

    private static int Distance(Int3 a, Int3 b) => Math.Min(7,
        Math.Max(Math.Abs(a.X - b.X), Math.Max(Math.Abs(a.Y - b.Y), Math.Abs(a.Z - b.Z))));

    private static int RookPressure(TerrariumModel position, Side side, Int3 defender)
    {
        if (position.Pieces.Count != 3 ||
            position.Pieces.Find(p => p.Side == side && p.Kind == PieceKind.Rook)?.Position is not { } rook ||
            position.Pieces.Find(p => p.Side == side && p.Kind == PieceKind.King)?.Position is not { } king ||
            rook.Z != defender.Z || king.Z != defender.Z) return 0;

        // Shrink the rectangle beyond the rook's rank and file. Bring our
        // king into opposition, two steps from the defender on its way to an edge.
        static int Span(int line, int square) => line == square ? 8 : line < square ? 7 - line : line;
        var area = Span(rook.X, defender.X) * Span(rook.Y, defender.Y);
        var dx = Math.Abs(king.X - defender.X);
        var dy = Math.Abs(king.Y - defender.Y);
        var gap = Math.Min(
            2 * Math.Min(defender.X, 7 - defender.X) + dy + Math.Abs(dx - 2),
            2 * Math.Min(defender.Y, 7 - defender.Y) + dx + Math.Abs(dy - 2));
        return 2 * (49 - area) + 8 * (12 - gap);
    }

    private static int Evaluate(TerrariumModel position, Side botSide, (int Balance, int Enemy) start)
    {
        var (balance, enemy) = Material(position, botSide);
        var score = balance - 3 * Math.Max(0, start.Balance - balance);
        // Simplify when ahead, only if the exchange preserves the lead.
        if (start.Balance >= 100 && balance >= start.Balance)
            score += Math.Clamp((start.Enemy - enemy) / 10, 0, 60);
        var bare = BareKing(position, Side.White) ?? BareKing(position, Side.Black);
        var kingDistance = 7;
        var pieceDistance = 7;
        foreach (var piece in position.Pieces)
        {
            var sign = piece.Side == botSide ? 1 : -1;
            var king = piece.Kind == PieceKind.King;
            var activity = Center(piece.Position) * (king ? 1 : 2);
            var rank = piece.Side == Side.White ? piece.Position.Y : 7 - piece.Position.Y;
            // A pawn-origin piece awakens its 3D moves on returning home.
            if (piece.PawnOrigin) rank = 7 - rank;
            var progress = piece.Promoted ? (king ? 40 : 80) : rank * (piece.Kind switch
            {
                PieceKind.Pawn => bare is null ? 12 : 36,
                PieceKind.General => 9,
                PieceKind.King => 1,
                _ => 5
            });
            score += sign * (activity + progress);
            if (bare is null || bare.Side == piece.Side) continue;
            var distance = Distance(piece.Position, bare.Position);
            if (king) kingDistance = distance;
            else pieceDistance = Math.Min(pieceDistance, distance);
        }
        if (bare is not null)
        {
            var pressure = 5 * (14 - Center(bare.Position)) +
                           10 * (7 - kingDistance) + 5 * (7 - pieceDistance);
            score += bare.Side == botSide ? -pressure : pressure + RookPressure(position, botSide, bare.Position);
        }
        return score;
    }

    private static List<BotMove> GenerateMoves(TerrariumModel position, Side side)
    {
        var moves = new List<BotMove>();
        var seen = new HashSet<(int, Int3)>();
        foreach (var plane in Enum.GetValues<MovementPlane>())
        {
            position.SetPlane(plane);
            foreach (var piece in position.Pieces)
            {
                if (piece.Side != side || piece.Kind == PieceKind.General && plane != MovementPlane.XY) continue;
                // Shared axes and awakened rays produce the same move in several planes.
                foreach (var target in position.LegalMoves(piece))
                    if (seen.Add((piece.Id, target))) moves.Add(new BotMove(piece.Id, plane, target));
                if (TerrariumModel.CanSplit(piece))
                    moves.AddRange(position.LegalMoves(piece, split: true)
                        .Where(target => !TerrariumModel.SplitsToPromote(piece, target))
                        .Select(target => new BotMove(piece.Id, plane, target, Split: true)));
            }
        }
        return moves;
    }

    private static TerrariumModel ApplyMove(TerrariumModel position, BotMove move)
    {
        var result = position.CloneForSimulation();
        result.SetPlane(move.Plane);
        var piece = result.Pieces.First(candidate => candidate.Id == move.PieceId);
        result.ApplyGeneratedMove(piece, move.Target, move.Split);
        if (result.PendingPromotionPieceId is not null) result.Promote(PieceKind.Queen);
        return result;
    }

    private static Side Other(Side side) => side == Side.White ? Side.Black : Side.White;

    private readonly record struct ClueConstraint(HashSet<Int3> Cells, int Remaining);
}
