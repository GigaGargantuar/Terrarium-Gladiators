// Flat king + slider versus king. Each square takes six bits. A zero entry
// means no win was proved with the moves below, never an automatic draw.
const index = (king, piece, defender) => (king << 12) | (piece << 6) | defender;
const squares = Array.from({ length: 64 }, (_, square) => square);
const kingSteps = squares.map(from => squares.filter(to =>
  Math.abs((from & 7) - (to & 7)) <= 1 && Math.abs((from >> 3) - (to >> 3)) <= 1));
const tables = new Map();

function buildTable(kind, promotedRook, holes) {
  const orthogonal = kind !== "Bishop", diagonal = kind !== "Rook";
  const surface = squares.filter(square => !holes.includes(square));
  const steps = kingSteps.map(destinations => destinations.filter(to => !holes.includes(to)));
  function attacks(piece, defender, king) {
    const dx = Math.abs((piece & 7) - (defender & 7));
    const dy = Math.abs((piece >> 3) - (defender >> 3));
    const straight = !dx || !dy, distance = Math.max(dx, dy);
    // Aim at least three cells above the king. The first cell is occupied
    // by the landing piece, so a fall of at least two remains for impact.
    if (distance >= 3 && ((diagonal && straight) || (promotedRook && dx === dy))) return true;
    if (!(orthogonal && straight) && !(diagonal && dx === dy)) return false;
    const step = (defender - piece) / distance;
    for (let at = piece + step; at !== defender; at += step) if (at === king) return false;
    return true;
  }

  // Reverse moves on the flat surface. A bishop can also step orthogonally
  // by rising one cell and settling. A promoted rook can do this diagonally.
  const rays = squares.map(piece => {
    const result = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      if (!dx && !dy) continue;
      const slides = dx && dy ? diagonal : orthogonal;
      if (!slides && !diagonal && !promotedRook) continue;
      const ray = [];
      let x = (piece & 7) + dx, y = (piece >> 3) + dy;
      for (; x >= 0 && x < 8 && y >= 0 && y < 8; x += dx, y += dy) {
        // A slider can cross a hole, but landing in it leaves this table.
        if (!holes.includes(y * 8 + x)) ray.push(y * 8 + x);
        if (!slides) break;
      }
      if (ray.length) result.push(ray);
    }
    return result;
  });

  const size = 64 ** 3;
  const attack = new Uint8Array(size), defense = new Uint8Array(size);
  const remaining = new Uint8Array(size), queue = new Uint32Array(size);
  let count = 0;
  for (const king of surface) for (const piece of surface) {
    if (king === piece) continue;
    for (const defender of surface) {
      if (defender === king || defender === piece) continue;
      const id = index(king, piece, defender);
      // Include a vertical hop back to the same square. A defender able to
      // capture either enemy or drop into a hole has an unproved escape.
      remaining[id] = kingSteps[defender].length;
      if (kingSteps[king].includes(defender) || attacks(piece, defender, king)) {
        attack[id] = 1;
        queue[count++] = id;
      }
    }
  }

  // Work backwards from captures in increasing distance. All replies must
  // lose for the defender, while a single winning move suffices in attack.
  for (let head = 0; head < count; head++) {
    const id = queue[head], king = id >> 12, piece = (id >> 6) & 63;
    if (attack[id] === 255) continue; // Leave longer lines unknown instead of wrapping.
    for (const before of steps[id & 63]) {
      if (before === king || before === piece) continue;
      const previous = index(king, piece, before);
      if (--remaining[previous]) continue;
      const distance = defense[previous] = attack[id] + 1;
      for (const from of steps[king]) {
        if (from === king || from === piece || from === before) continue;
        const parent = index(from, piece, before);
        if (attack[parent]) continue;
        attack[parent] = distance + 1;
        queue[count++] = parent;
      }
      for (const ray of rays[piece]) for (const from of ray) {
        if (from === king || from === before) break;
        const parent = index(king, from, before);
        if (attack[parent]) continue;
        attack[parent] = distance + 1;
        queue[count++] = parent;
      }
    }
  }
  return defense;
}

// Plies to capture with the bare king to move. Geometry, terrain and
// material outside the table's assumptions go through ordinary search.
export function defenderDistance(position) {
  if (position.pieces.length !== 3 || position.winner || position.lastTerrainChanges.length) return null;
  const defender = position.pieces.find(p => p.side === position.turn);
  const king = position.pieces.find(p => p.side !== position.turn && p.kind === "King");
  const piece = position.pieces.find(p => p.side !== position.turn && p.kind !== "King");
  if (defender?.kind !== "King" || !king || !["Rook", "Bishop", "Queen"].includes(piece?.kind)) return null;
  const z = defender.position.z;
  // Leave seven cells of headroom for the longest possible impact ray.
  if (king.position.z !== z || piece.position.z !== z || z > 16) return null;
  if (position.minesweeperEnabled && z > 0 && z < 8) return null;
  const holes = [];
  for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) {
    const top = position.surfaceZ(x, y);
    if (top >= z) return null;
    if (top < z - 1) holes.push(y * 8 + x);
  }
  const promotedRook = piece.kind === "Rook" && piece.promoted;
  const key = promotedRook ? "PromotedRook" : piece.kind;
  const layout = holes.join(",");
  if (tables.get(key)?.layout !== layout)
    tables.set(key, { layout, defense: buildTable(piece.kind, promotedRook, holes) });
  const square = p => p.position.y * 8 + p.position.x;
  return tables.get(key).defense[index(square(king), square(piece), square(defender))] || null;
}
