using System;
using System.Collections.Generic;
using System.Linq;

namespace TerrariumGladiators;

// Flat king + slider versus king. Each square takes six bits. A zero entry
// means no win was proved with the moves below, never an automatic draw.
internal static class Endgame
{
    private static int Index(int king, int piece, int defender) => (king << 12) | (piece << 6) | defender;
    private static readonly int[][] KingSteps = Enumerable.Range(0, 64).Select(fromSquare =>
        Enumerable.Range(0, 64).Where(to =>
            Math.Abs((fromSquare & 7) - (to & 7)) <= 1 &&
            Math.Abs((fromSquare >> 3) - (to >> 3)) <= 1).ToArray()).ToArray();

    // Concurrent root branches share only the latest layout per movement type.
    private sealed class Table(PieceKind kind, bool promotedRook = false)
    {
        private readonly object _gate = new();
        private ulong _holes;
        private byte[]? _defense;

        internal int? Lookup(ulong holes, int id)
        {
            lock (_gate)
            {
                if (_defense is null || holes != _holes)
                {
                    _defense = BuildTable(kind, promotedRook, holes);
                    _holes = holes;
                }
                return _defense[id] == 0 ? null : _defense[id];
            }
        }
    }


    private static readonly Table Queen = new(PieceKind.Queen);
    private static readonly Table Bishop = new(PieceKind.Bishop);
    private static readonly Table Rook = new(PieceKind.Rook);
    private static readonly Table PromotedRook = new(PieceKind.Rook, true);

    private static byte[] BuildTable(PieceKind kind, bool promotedRook, ulong holes)
    {
        var orthogonal = kind != PieceKind.Bishop;
        var diagonal = kind != PieceKind.Rook;
        bool OnSurface(int square) => (holes & (1UL << square)) == 0;
        var surface = Enumerable.Range(0, 64).Where(OnSurface).ToArray();
        var steps = KingSteps.Select(destinations => destinations.Where(OnSurface).ToArray()).ToArray();
        bool Attacks(int piece, int defender, int king)
        {
            var dx = Math.Abs((piece & 7) - (defender & 7));
            var dy = Math.Abs((piece >> 3) - (defender >> 3));
            var straight = dx == 0 || dy == 0;
            var distance = Math.Max(dx, dy);
            // Aim three or more cells above the king for a fall of at least two.
            if (distance >= 3 && ((diagonal && straight) || (promotedRook && dx == dy))) return true;
            if (!(orthogonal && straight) && !(diagonal && dx == dy)) return false;
            var step = (defender - piece) / distance;
            for (var at = piece + step; at != defender; at += step)
                if (at == king) return false;
            return true;
        }

        // Reverse moves on the flat surface. A bishop can also step orthogonally
        // by rising one cell and settling. A promoted rook can do this diagonally.
        var rays = new List<int[]>[64];
        for (var piece = 0; piece < 64; piece++)
        {
            rays[piece] = [];
            for (var dx = -1; dx <= 1; dx++)
            for (var dy = -1; dy <= 1; dy++)
            {
                if (dx == 0 && dy == 0) continue;
                var slides = dx != 0 && dy != 0 ? diagonal : orthogonal;
                if (!slides && !diagonal && !promotedRook) continue;
                var ray = new List<int>();
                for (int x = (piece & 7) + dx, y = (piece >> 3) + dy;
                     x is >= 0 and < 8 && y is >= 0 and < 8; x += dx, y += dy)
                {
                    // A slider can cross a hole, but landing in it leaves this table.
                    if (OnSurface(y * 8 + x)) ray.Add(y * 8 + x);
                    if (!slides) break;
                }
                if (ray.Count > 0) rays[piece].Add(ray.ToArray());
            }
        }

        const int size = 64 * 64 * 64;
        var attack = new byte[size];
        var defense = new byte[size];
        var remaining = new byte[size];
        var queue = new int[size];
        var count = 0;
        foreach (var king in surface)
        foreach (var piece in surface)
        {
            if (king == piece) continue;
            foreach (var defender in surface)
            {
                if (defender == king || defender == piece) continue;
                var id = Index(king, piece, defender);
                // Include a vertical hop back to the same square. A defender able to
                // capture either enemy or drop into a hole has an unproved escape.
                remaining[id] = (byte)KingSteps[defender].Length;
                if (Array.IndexOf(KingSteps[king], defender) >= 0 || Attacks(piece, defender, king))
                {
                    attack[id] = 1;
                    queue[count++] = id;
                }
            }
        }

        // Work backwards from captures in increasing distance. All replies must
        // lose for the defender, while a single winning move suffices in attack.
        for (var head = 0; head < count; head++)
        {
            var id = queue[head];
            if (attack[id] == byte.MaxValue) continue; // Leave longer lines unknown instead of wrapping.
            var king = id >> 12;
            var piece = (id >> 6) & 63;
            foreach (var before in steps[id & 63])
            {
                if (before == king || before == piece) continue;
                var previous = Index(king, piece, before);
                if (--remaining[previous] != 0) continue;
                var distance = defense[previous] = (byte)(attack[id] + 1);
                foreach (var from in steps[king])
                {
                    if (from == king || from == piece || from == before) continue;
                    var parent = Index(from, piece, before);
                    if (attack[parent] != 0) continue;
                    attack[parent] = (byte)(distance + 1);
                    queue[count++] = parent;
                }
                foreach (var ray in rays[piece])
                foreach (var from in ray)
                {
                    if (from == king || from == before) break;
                    var parent = Index(king, from, before);
                    if (attack[parent] != 0) continue;
                    attack[parent] = (byte)(distance + 1);
                    queue[count++] = parent;
                }
            }
        }
        return defense;
    }

    // Plies to capture with the bare king to move. Positions outside the
    // table's assumptions go through ordinary search.
    internal static int? DefenderDistance(TerrariumModel position)
    {
        if (position.Pieces.Count != 3 || position.Winner is not null || position.LastTerrainChanges.Count != 0)
            return null;
        var defender = position.Pieces.Find(p => p.Side == position.Turn);
        var king = position.Pieces.Find(p => p.Side != position.Turn && p.Kind == PieceKind.King);
        var piece = position.Pieces.Find(p => p.Side != position.Turn && p.Kind != PieceKind.King);
        if (defender?.Kind != PieceKind.King || king is null || piece is null) return null;
        var table = piece.Kind switch
        {
            PieceKind.Queen => Queen,
            PieceKind.Bishop => Bishop,
            PieceKind.Rook => piece.Promoted ? PromotedRook : Rook,
            _ => null
        };
        if (table is null) return null;
        var z = defender.Position.Z;
        // Leave seven cells of headroom for the longest possible impact ray.
        if (king.Position.Z != z || piece.Position.Z != z || z + 7 >= TerrariumModel.BoardHeight) return null;
        if (position.MinesweeperEnabled && z is > 0 and < 8) return null;
        ulong holes = 0;
        for (var x = 0; x < 8; x++)
        for (var y = 0; y < 8; y++)
        {
            var top = position.SurfaceZ(x, y);
            if (top >= z) return null;
            if (top < z - 1) holes |= 1UL << (y * 8 + x);
        }
        static int Square(ChessPiece p) => p.Position.Y * 8 + p.Position.X;
        return table.Lookup(holes, Index(Square(king), Square(piece), Square(defender)));
    }
}
