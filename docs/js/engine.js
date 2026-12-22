import { defenderDistance } from "./endgame.js";

export const Side = Object.freeze({ WHITE: "White", BLACK: "Black" });
export const Kind = Object.freeze({
  PAWN: "Pawn", KNIGHT: "Knight", BISHOP: "Bishop",
  ROOK: "Rook", QUEEN: "Queen", KING: "King", TRISHOP: "Trishop", GENERAL: "General",
});
export const GeneralComponent = Object.freeze({ ORTHOGONAL: 1, PLANE_DIAGONAL: 2, SPACE_DIAGONAL: 4 });
export const Plane = Object.freeze({ XY: "XY", XZ: "XZ", YZ: "YZ" });
export const TRUE_3D = "3D";
export const Outcome = Object.freeze({ SAFE: "Safe", CRATER: "CraterSurvived", EXCAVATION: "Excavation", FATAL: "Fatal" });
export const BOARD_WIDTH = 8;
export const BOARD_HEIGHT = 24;
export const BOARD_VOLUME = BOARD_WIDTH * BOARD_WIDTH * BOARD_HEIGHT;
const terrainHeight = 8;
const kingTurnLimit = 2 * 50;

export const v = (x, y, z) => ({ x, y, z });
export const solidIndex = (x, y, z) => (x * BOARD_WIDTH + y) * BOARD_HEIGHT + z;
const inArena = (x, y, z) => x >= 0 && x < BOARD_WIDTH && y >= 0 && y < BOARD_WIDTH && z >= 0 && z < BOARD_HEIGHT;
const add = (a, b) => v(a.x + b.x, a.y + b.y, a.z + b.z);
const sub = (a, b) => v(a.x - b.x, a.y - b.y, a.z - b.z);
const mul = (a, n) => v(a.x * n, a.y * n, a.z * n);
const eq = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z;
const distance = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z));
const key = p => `${p.x},${p.y},${p.z}`;
const clonePiece = p => ({
  id: p.id, side: p.side, kind: p.kind, position: { ...p.position }, hasMoved: p.hasMoved,
  promoted: !!p.promoted, pawnOrigin: !!p.pawnOrigin,
  ...(p.kind === Kind.GENERAL ? { generalComponents: p.generalComponents } : {}),
});
const other = side => side === Side.WHITE ? Side.BLACK : Side.WHITE;
const planes = [Plane.XY, Plane.XZ, Plane.YZ];
const planeNormal = { [Plane.XY]: "z", [Plane.XZ]: "y", [Plane.YZ]: "x" };
const generalCushioning = 3;
const squashThreshold = 2;
const generalPatterns = [
  [GeneralComponent.ORTHOGONAL, "orthogonal"],
  [GeneralComponent.PLANE_DIAGONAL, "plane-diagonal"],
  [GeneralComponent.SPACE_DIAGONAL, "space-diagonal"],
];
const allGeneralComponents = GeneralComponent.ORTHOGONAL | GeneralComponent.PLANE_DIAGONAL | GeneralComponent.SPACE_DIAGONAL;

export function canSplitGeneral(piece) {
  if (piece?.kind !== Kind.GENERAL || piece.promoted) return false;
  const components = piece.generalComponents;
  return (components & (components - 1)) !== 0;
}

function generalComponentBetween(from, to) {
  const { x, y, z } = sub(to, from);
  const absX = Math.abs(x), absY = Math.abs(y), absZ = Math.abs(z);
  if (Math.max(absX, absY, absZ) > 1) return 0;
  return generalPatterns[absX + absY + absZ - 1]?.[0] ?? 0;
}

function promotesGeneralAt(piece, target) {
  return piece.kind === Kind.GENERAL && !piece.promoted
    && target.y === (piece.side === Side.WHITE ? 7 : 0);
}

function canMergeGenerals(mover, occupant, components = mover.generalComponents) {
  return mover.kind === Kind.GENERAL && occupant?.kind === Kind.GENERAL
    && !mover.promoted && !occupant.promoted && mover.side === occupant.side
    && (components & occupant.generalComponents) === 0;
}

function kingAttacks(king, cell) {
  const { x, y, z } = sub(cell, king.position);
  return Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) === 1
    && (king.promoted || x === 0 || y === 0 || z === 0);
}

export class TerrariumModel {
  constructor(initialize = true, minesweeperEnabled = false) {
    this.solids = new Uint8Array(BOARD_VOLUME);
    this.mines = new Uint8Array(BOARD_VOLUME);
    this.revealedClues = new Set();
    this.safeMarks = new Set();
    this.mineFlags = new Set();
    this.botSafeMarks = new Set();
    this.botMineFlags = new Set();
    this.scanObservations = [];
    this.cavernProtected = new Set();
    this.disturbedTerrain = new Set();
    this.pieces = [];
    this.history = [];
    this.lastFalls = [];
    this.lastTerrainChanges = [];
    this.lastPieceRemovals = [];
    this.minesweeperEnabled = minesweeperEnabled;
    if (initialize) this.reset();
  }

  solidIndex(x, y, z) { return solidIndex(x, y, z); }
  solidAt(x, y, z) { return inArena(x, y, z) && this.solids[solidIndex(x, y, z)] === 1; }
  setSolid(x, y, z, value) { if (inArena(x, y, z)) this.solids[solidIndex(x, y, z)] = value ? 1 : 0; }
  mineAt(x, y, z) { return inArena(x, y, z) && this.mines?.[solidIndex(x, y, z)] === 1; }

  reset(mineSeed=null) {
    this.solids = new Uint8Array(BOARD_VOLUME);
    for (let x = 0; x < BOARD_WIDTH; x++) for (let y = 0; y < BOARD_WIDTH; y++) for (let z = 0; z < terrainHeight; z++) this.setSolid(x, y, z, true);
    if(this.minesweeperEnabled)this.generateMinefield(mineSeed??TerrariumModel.randomMineSeed());else{this.mines=new Uint8Array(BOARD_VOLUME);this.revealedClues=new Set();this.cavernProtected=new Set();this.disturbedTerrain=new Set()}
    this.safeMarks=new Set();this.mineFlags=new Set();this.botSafeMarks=new Set();this.botMineFlags=new Set();this.scanObservations=[];
    this.pieces = [];
    this.nextId = 1;
    this.addArmy(Side.WHITE, 0, 1);
    this.addArmy(Side.BLACK, 7, 6);
    this.addGenerals(Side.WHITE, 0);
    this.addGenerals(Side.BLACK, 7);
    this.turn = Side.WHITE;
    this.plane = Plane.XY;
    this.winner = null;
    this.kingTurnsRemaining = null;
    this.selectedId = null;
    this.enPassantPawnId = null;
    this.enPassantTarget = null;
    this.pendingPromotionPieceId = null;
    this.message = "White to move — select a piece, then a glowing cell.";
    this.lastFalls = [];
    this.lastTerrainChanges = [];
    this.lastPieceRemovals = [];
    this.history = [];
  }

  addArmy(side, homeY, pawnY) {
    const back = [Kind.ROOK, Kind.KNIGHT, Kind.BISHOP, Kind.QUEEN, Kind.KING, Kind.BISHOP, Kind.KNIGHT, Kind.ROOK];
    for (let x = 0; x < 8; x++) {
      this.pieces.push({ id: this.nextId++, side, kind: back[x], position: v(x, homeY, 8), hasMoved: false, promoted:false, pawnOrigin:false });
      this.pieces.push({ id: this.nextId++, side, kind: Kind.PAWN, position: v(x, pawnY, 8), hasMoved: false, promoted:false, pawnOrigin:false });
    }
  }

  addGenerals(side, homeY) {
    const { ORTHOGONAL, PLANE_DIAGONAL, SPACE_DIAGONAL } = GeneralComponent;
    const canopy = [SPACE_DIAGONAL, PLANE_DIAGONAL, ORTHOGONAL, allGeneralComponents, allGeneralComponents,
      ORTHOGONAL, PLANE_DIAGONAL, SPACE_DIAGONAL];
    canopy.forEach((generalComponents, file) => {
      this.pieces.push({
        id: this.nextId++, side, kind: Kind.GENERAL, position: v(file, homeY, 10),
        generalComponents, hasMoved: false, promoted: false, pawnOrigin: false,
      });
    });
  }

  static randomMineSeed(){let seed;if(globalThis.crypto?.getRandomValues){const value=new Uint32Array(1);globalThis.crypto.getRandomValues(value);seed=value[0]}else seed=(Date.now()^Math.floor(Math.random()*0x100000000))>>>0;if(seed===TerrariumModel.lastMineSeed)seed=(seed+1)>>>0;TerrariumModel.lastMineSeed=seed;return seed}

  generateMinefield(seed) {
    this.mines = new Uint8Array(BOARD_VOLUME); this.revealedClues = new Set();this.cavernProtected=new Set();this.disturbedTerrain=new Set();
    let state=seed>>>0,random=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/0x100000000};
    const eligible=[];for(let x=0;x<BOARD_WIDTH;x++)for(let y=0;y<BOARD_WIDTH;y++)for(let z=0;z<terrainHeight-1;z++)eligible.push(this.solidIndex(x,y,z));
    for(let i=eligible.length-1;i>0;i--){const swap=Math.floor(random()*(i+1));[eligible[i],eligible[swap]]=[eligible[swap],eligible[i]]}
    const mineCount=Math.round(eligible.length*.2);for(let i=0;i<mineCount;i++)this.mines[eligible[i]]=1;
    // Include one clue layer outside each face of the play volume.
    for(let x=-1;x<=BOARD_WIDTH;x++)for(let y=-1;y<=BOARD_WIDTH;y++)for(let z=-1;z<=BOARD_HEIGHT;z++)
      if(!inArena(x,y,z))this.revealedClues.add(key(v(x,y,z)));
    this.carveZeroCaverns();
    for(let x=0;x<8;x++)for(let y=0;y<8;y++)for(let z=0;z<8;z++)if(this.solidAt(x,y,z))
      for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)for(let dz=-1;dz<=1;dz++)if(!this.solidAt(x+dx,y+dy,z+dz)&&x+dx>=0&&x+dx<8&&y+dy>=0&&y+dy<8&&z+dz>=0&&z+dz<7)this.cavernProtected.add(key(v(x,y,z)));
  }

  clueAt(p) {
    if(p.x< -1||p.x>BOARD_WIDTH||p.y< -1||p.y>BOARD_WIDTH||p.z< -1||p.z>BOARD_HEIGHT||this.mineAt(p.x,p.y,p.z))return null;
    let count=0;for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)for(let dz=-1;dz<=1;dz++)
      if((dx||dy||dz)&&this.mineAt(p.x+dx,p.y+dy,p.z+dz))count++;
    return count;
  }

  carveZeroCaverns() {
    const zeros=[];for(let x=0;x<8;x++)for(let y=0;y<8;y++)for(let z=0;z<7;z++)if(!this.mineAt(x,y,z)&&this.clueAt(v(x,y,z))===0)zeros.push(v(x,y,z));
    const zeroKeys=new Set(zeros.map(key)),visited=new Set();
    for(const start of zeros){if(visited.has(key(start)))continue;const queue=[start];visited.add(key(start));
      for(let i=0;i<queue.length;i++){const cell=queue[i];this.setSolid(cell.x,cell.y,cell.z,false);this.revealedClues.add(key(cell));
        for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)for(let dz=-1;dz<=1;dz++){if(!(dx||dy||dz))continue;const n=add(cell,v(dx,dy,dz));if(n.x<0||n.x>7||n.y<0||n.y>7||n.z<0||n.z>=7||this.mineAt(n.x,n.y,n.z))continue;this.setSolid(n.x,n.y,n.z,false);this.revealedClues.add(key(n));const nk=key(n);if(zeroKeys.has(nk)&&!visited.has(nk)){visited.add(nk);queue.push(n)}}
      }
    }
  }

  cloneForSimulation() {
    const copy = new TerrariumModel(false);
    copy.solids = this.solids.slice();
    copy.mines = this.mines?.slice()??new Uint8Array(BOARD_VOLUME);
    copy.revealedClues = new Set(this.revealedClues??[]);
    copy.safeMarks = new Set(this.safeMarks??[]);copy.mineFlags = new Set(this.mineFlags??[]);
    copy.botSafeMarks = new Set(this.botSafeMarks??[]);copy.botMineFlags = new Set(this.botMineFlags??[]);
    copy.scanObservations = (this.scanObservations??[]).map(observation=>({...observation,origin:{...observation.origin},cells:[...observation.cells]}));
    copy.cavernProtected = new Set(this.cavernProtected??[]);copy.disturbedTerrain=new Set(this.disturbedTerrain??[]);
    copy.pieces = this.pieces.map(clonePiece);
    copy.turn = this.turn; copy.plane = this.plane; copy.winner = this.winner;
    copy.kingTurnsRemaining = this.kingTurnsRemaining;
    copy.message = this.message; copy.selectedId = this.selectedId;
    copy.enPassantPawnId = this.enPassantPawnId;
    copy.enPassantTarget = this.enPassantTarget && { ...this.enPassantTarget };
    copy.pendingPromotionPieceId = this.pendingPromotionPieceId;
    copy.minesweeperEnabled = this.minesweeperEnabled;
    copy.nextId = this.nextId; copy.history = []; copy.lastFalls = [];copy.lastTerrainChanges=[];copy.lastPieceRemovals=[];
    return copy;
  }

  cloneForBotSearch() {
    const copy=this.cloneForSimulation();copy.mines=new Uint8Array(BOARD_VOLUME);
    for(const encoded of this.botMineFlags??[]){const[x,y,z]=encoded.split(",").map(Number);if(TerrariumModel.isInside(v(x,y,z))&&this.solidAt(x,y,z))copy.mines[copy.solidIndex(x,y,z)]=1}
    return copy;
  }

  get onlyKings() {
    return this.pieces.length === 2 && this.pieces.every(p => p.kind === Kind.KING)
      && this.pieces[0].side !== this.pieces[1].side;
  }

  // Count individual turns. The last capture starts the promotion clock; the
  // first King promotion starts a fresh mate clock without spending a turn.
  get kingTurnsRemaining() {
    if (this.winner || !this.onlyKings || this.pieces.every(p => p.promoted)) return null;
    return this._kingTurnsRemaining ?? kingTurnLimit;
  }
  set kingTurnsRemaining(value) { this._kingTurnsRemaining = value; }

  get drawReason() {
    if (this.winner || this.pendingPromotionPieceId != null || this.probingEscape || !this.onlyKings) return null;
    const [a, b] = this.pieces;
    if (a.promoted && b.promoted) return "Insufficient mating material";
    const [king, enemy] = a.side === this.turn ? [a, b] : [b, a];
    const hasEscape = this.hasKingEscape(king, enemy);
    if (!hasEscape && !kingAttacks(enemy, king.position)) return "Stalemate";
    if (hasEscape && this.kingTurnsRemaining === 0) return "50-move limit";
    return null;
  }
  get isDraw() { return this.drawReason !== null; }
  get isGameOver() { return !!this.winner || this.isDraw; }

  hasKingEscape(king, enemy) {
    // A supported step out of even a promoted king's reach needs no simulation.
    const { x, y, z } = king.position;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      if (!dx && !dy) continue;
      const cell = v(x + dx, y + dy, z);
      if (distance(cell, enemy.position) > 1 && this.isEmpty(cell)
          && (z === 0 || this.solidAt(cell.x, cell.y, z - 1))) return true;
    }

    // Resolve the actual landing without recursively adjudicating each probe.
    const probe = this.cloneForSimulation();
    probe.probingEscape = true;
    for (const move of generateMoves(probe, king.side)) {
      const next = probe.cloneForSimulation();
      next.probingEscape = true;
      next.plane = move.plane;
      const moved = next.pieces.find(p => p.id === king.id);
      next.applyGeneratedMove(moved, move.target);
      if (next.winner === king.side) return true;
      if (next.winner) continue;
      const opponent = next.pieces.find(p => p.id === enemy.id);
      if (kingAttacks(opponent, moved.position)) continue;
      // A vertical hop that settles back without changing anything is a pass.
      if (!eq(king.position, moved.position) || !eq(enemy.position, opponent.position) || next.lastTerrainChanges.length
          || !!moved.promoted !== !!king.promoted || !!opponent.promoted !== !!enemy.promoted) return true;
    }
    return false;
  }
  get selected() { return this.pieces.find(p => p.id === this.selectedId) ?? null; }
  setPlane(plane) { this.plane = plane; if (!this.isGameOver) this.message = `Movement plane rotated to ${plane}.`; }
  select(id) {
    const piece = this.pieces.find(p => p.id === id);
    if (!piece || this.isGameOver) return false;
    if (piece.side !== this.turn) { this.message = `It is ${this.turn}'s turn.`; return false; }
    this.selectedId = id; this.message = `${piece.side} ${piece.kind} selected.`; return true;
  }
  clearSelection() { this.selectedId = null; }
  toggleCellMark(cell,mineFlag){if(!this.minesweeperEnabled||this.isGameOver||!TerrariumModel.isInside(cell)||this.pieceAt(cell))return false;const encoded=key(cell),selected=mineFlag?this.mineFlags:this.safeMarks,other=mineFlag?this.safeMarks:this.mineFlags;other.delete(encoded);const enabled=!selected.has(encoded);if(enabled)selected.add(encoded);else selected.delete(encoded);this.message=enabled?`${TerrariumModel.cellName(cell)} marked ${mineFlag?"as a suspected mine":"safe to reveal"}. Marking is free.`:`Marker removed from ${TerrariumModel.cellName(cell)}.`;return true}

  static isInside(p) { return inArena(p.x, p.y, p.z); }
  pieceAt(p) { return this.pieces.find(piece => eq(piece.position, p)) ?? null; }
  isSolid(p) { return this.solidAt(p.x, p.y, p.z); }
  isEmpty(p) { return TerrariumModel.isInside(p) && !this.isSolid(p) && !this.pieceAt(p); }

  legalMoves(piece = this.selected, includeCastling = true, split = false) {
    if (!piece || this.isGameOver) return [];
    if (piece.kind === Kind.GENERAL) return this.generalMoves(piece, split);
    if (split) return [];
    const result = [];
    const [a, b] = this.planeAxes(this.plane);
    const tri=this.spaceDiagonalDirections();
    if (piece.kind === Kind.ROOK) this.addSliding(piece, result, [a, mul(a, -1), b, mul(b, -1),...(piece.promoted?tri:[])]);
    else if (piece.kind === Kind.BISHOP) this.addSliding(piece, result, [add(a,b), add(a,mul(b,-1)), add(mul(a,-1),b), add(mul(a,-1),mul(b,-1)),...(piece.promoted?tri:[])]);
    else if (piece.kind === Kind.QUEEN) this.addSliding(piece, result, [a,mul(a,-1),b,mul(b,-1),add(a,b),add(a,mul(b,-1)),add(mul(a,-1),b),add(mul(a,-1),mul(b,-1)),...(piece.promoted?tri:[])]);
    else if(piece.kind===Kind.TRISHOP)this.addSliding(piece,result,tri);
    else if (piece.kind === Kind.KING) {
      this.addStepping(piece, result, [a,mul(a,-1),b,mul(b,-1),add(a,b),add(a,mul(b,-1)),add(mul(a,-1),b),add(mul(a,-1),mul(b,-1)),...(piece.promoted?tri:[])]);
      if (includeCastling) this.addCastlingMoves(piece, result);
    } else if (piece.kind === Kind.KNIGHT) {
      this.addStepping(piece, result, [add(mul(a,2),b),add(mul(a,2),mul(b,-1)),add(mul(a,-2),b),add(mul(a,-2),mul(b,-1)),add(mul(b,2),a),add(mul(b,2),mul(a,-1)),add(mul(b,-2),a),add(mul(b,-2),mul(a,-1)),...(piece.promoted?this.spaceKnightOffsets():[])]);
    } else this.addPawnMoves(piece, result);
    const seen = new Set();
    return result.filter(target => { const k = key(target); if (seen.has(k)) return false; seen.add(k); return this.canTransportTower(piece, target); });
  }

  visibleMoves(filters = new Set(), split = false) {
    const piece = this.selected;
    if (!piece || this.isGameOver || this.pendingPromotionPieceId != null) return [];

    const all = filters.size === 0;
    const only3D = filters.has(TRUE_3D);
    const activePlanes = only3D ? [Plane.XY] : planes.filter(plane => all || filters.has(plane));
    const moves = new Map();
    const originalPlane = this.plane;
    try {
      const generalMoves = piece.kind === Kind.GENERAL ? this.legalMoves(piece, true, split) : null;
      for (const plane of activePlanes) {
        this.plane = plane;
        for (const target of generalMoves ?? this.legalMoves(piece, true, split)) {
          const { x, y, z } = sub(target, piece.position);
          const true3D = x !== 0 && y !== 0 && z !== 0;
          if (true3D && !all && !only3D) continue;
          if (!true3D && (only3D || target[planeNormal[plane]] !== piece.position[planeNormal[plane]])) continue;
          const destination = key(target);
          if (!moves.has(destination)) moves.set(destination, { target, plane, true3D });
        }
      }
    } finally {
      this.plane = originalPlane;
    }
    return [...moves.values()];
  }

  previewMove({ target, plane }) {
    const originalPlane = this.plane;
    try {
      this.plane = plane;
      return this.predictOutcome(target);
    } finally {
      this.plane = originalPlane;
    }
  }

  splitsGeneralOnMove(piece, target, requestedSplit = false) {
    return canSplitGeneral(piece) && (requestedSplit || promotesGeneralAt(piece, target));
  }

  generalMoves(piece, split) {
    if (split && !canSplitGeneral(piece)) return [];
    const carriedIds = split ? null : this.upwardCarriedIds(piece);
    const moves = [];
    for (const [mask, pattern] of generalPatterns) {
      if (!(piece.generalComponents & mask)) continue;
      for (const direction of this.scanDirections(piece, pattern)) {
        const target = add(piece.position, direction);
        if (!TerrariumModel.isInside(target)) continue;
        const occupant = this.pieceAt(target);
        const detaches = this.splitsGeneralOnMove(piece, target, split);
        if (occupant?.side === piece.side) {
          if (promotesGeneralAt(piece, target)) continue;
          const carried = !detaches && carriedIds?.has(occupant.id);
          if (!carried && !canMergeGenerals(piece, occupant, detaches ? mask : piece.generalComponents)) continue;
        }
        if (detaches || this.canTransportTower(piece, target)) moves.push(target);
      }
    }
    return moves;
  }

  setMinesweeperEnabled(enabled,mineSeed=null){this.minesweeperEnabled=!!enabled;this.reset(mineSeed)}

  spaceDiagonalDirections(){const r=[];for(const x of [-1,1])for(const y of [-1,1])for(const z of [-1,1])r.push(v(x,y,z));return r}
  spaceKnightOffsets(){const r=[];for(let axis=0;axis<3;axis++)for(const two of [-2,2])for(const a of [-1,1])for(const b of [-1,1]){const q=[a,b];q.splice(axis,0,two);r.push(v(q[0],q[1],q[2]))}return r}

  scoutPatterns(piece=this.selected){if(!piece)return[];const patterns=[];
    if(piece.kind===Kind.GENERAL)return generalPatterns
      .filter(([mask])=>piece.generalComponents&mask).map(([,pattern])=>pattern);
    if([Kind.ROOK,Kind.QUEEN,Kind.KING].includes(piece.kind))patterns.push("orthogonal");
    if([Kind.BISHOP,Kind.QUEEN,Kind.KING].includes(piece.kind))patterns.push("plane-diagonal");
    if(piece.kind===Kind.TRISHOP||piece.promoted&&[Kind.ROOK,Kind.BISHOP,Kind.QUEEN,Kind.KING].includes(piece.kind))patterns.push("space-diagonal");
    return patterns;
  }
  scanDirections(piece,pattern){
    if(pattern==="orthogonal")return[v(1,0,0),v(-1,0,0),v(0,1,0),v(0,-1,0),v(0,0,1),v(0,0,-1)];
    if(pattern==="plane-diagonal"){const directions=[];for(const x of[-1,0,1])for(const y of[-1,0,1])for(const z of[-1,0,1])if(Math.abs(x)+Math.abs(y)+Math.abs(z)===2)directions.push(v(x,y,z));return directions}
    return this.spaceDiagonalDirections();
  }
  scout(pattern){const piece=this.selected;if(!this.minesweeperEnabled||!piece||!this.scoutPatterns(piece).includes(pattern)||this.isGameOver)return null;const cells=this.scanDirections(piece,pattern).map(direction=>add(piece.position,direction)).filter(TerrariumModel.isInside),encodedCells=[...new Set(cells.map(key))],mineCount=cells.filter(cell=>this.mineAt(cell.x,cell.y,cell.z)).length;
    this.scanObservations=(this.scanObservations??[]).filter(observation=>!(observation.side===piece.side&&eq(observation.origin,piece.position)&&observation.pattern===pattern));this.scanObservations.push({side:piece.side,origin:{...piece.position},pattern,cells:encodedCells,mineCount});
    this.message=`${piece.side} ${piece.kind} scouted ${pattern}: ${mineCount} mine(s). Scouting is free.`;return mineCount;
  }

  addPawnMoves(piece, result) {
    const forward = v(0, piece.side === Side.WHITE ? 1 : -1, 0), lateral = v(1,0,0);
    if (this.plane !== Plane.XY) { this.addWallPawnMoves(piece, result, forward); return; }
    const one = add(piece.position, forward);
    if (this.isEmpty(one)) {
      result.push(one); const two = add(one, forward); const rank = piece.side === Side.WHITE ? 1 : 6;
      if (!piece.hasMoved && piece.position.y === rank && this.isEmpty(two)) result.push(two);
    }
    for (const diagonal of [add(one,lateral), add(one,mul(lateral,-1))]) {
      const target = this.pieceAt(diagonal);
      if (TerrariumModel.isInside(diagonal) && target && target.side !== piece.side) result.push(diagonal);
    }
    const e = this.enPassantTarget;
    if (e && Math.abs(e.x-piece.position.x) === 1 && eq(e, add(one, mul(lateral, Math.sign(e.x-piece.position.x))))) {
      const vulnerable = this.pieces.find(p => p.id === this.enPassantPawnId);
      if (vulnerable?.kind === Kind.PAWN && vulnerable.side !== piece.side && eq(vulnerable.position, v(e.x,piece.position.y,piece.position.z)) && this.isEmpty(e)) result.push({ ...e });
    }
  }

  addWallPawnMoves(piece, result, forward) {
    const wallLatched = this.isWallLatched(piece.position),carriedIds=this.upwardCarriedIds(piece),vacatedByTower=cell=>{const occupant=this.pieceAt(cell);return !!occupant&&carriedIds.has(occupant.id)};
    const oneUp = add(piece.position, v(0,0,1));
    if (this.isEmpty(oneUp)||vacatedByTower(oneUp)) { result.push(oneUp); const twoUp = add(piece.position,v(0,0,2)); if (!piece.hasMoved&&(this.isEmpty(twoUp)||vacatedByTower(twoUp))) result.push(twoUp); }
    else if (wallLatched && this.isSolid(oneUp)) result.push(oneUp);
    if (this.plane !== Plane.YZ) return;
    for (const dz of [-1,1]) {
      const target = add(add(piece.position, forward), v(0,0,dz));
      if (!TerrariumModel.isInside(target)) continue;
      const occupant = this.pieceAt(target);
      if (occupant ? occupant.side !== piece.side : wallLatched && !this.isSolid(target) && this.canPawnRest(target)) result.push(target);
    }
  }

  towerAbove(piece) {
    const result = [];
    for (let z = piece.position.z + 1; z < BOARD_HEIGHT; z++) {
      const above = this.pieceAt(v(piece.position.x, piece.position.y, z));
      if (!above || above.kind === Kind.GENERAL) break;
      result.push(above);
    }
    return result;
  }

  upwardCarriedIds(piece){const tower=this.towerAbove(piece);return new Set(tower.length&&(piece.kind===Kind.PAWN||tower[0].side===piece.side)?tower.map(member=>member.id):[])}

  canTransportTower(piece, target) {
    const destination = this.moveDestination(piece, target, this.isSolid(target));
    const transport = this.planTowerTransport(piece, destination);
    if (!transport.members.length) return true;
    const carriedIds = new Set(transport.members.map(m => m.piece.id)), occupied = new Set([key(destination)]);
    for (const member of transport.members) {
      const to = member.destination, k = key(to);
      if (!TerrariumModel.isInside(to) || this.isSolid(to) || occupied.has(k)) return false;
      occupied.add(k); const occupant = this.pieceAt(to);
      if (occupant && !carriedIds.has(occupant.id) && occupant.id !== piece.id && occupant.side===member.piece.side) return false;
    }
    return true;
  }

  planTowerTransport(piece, destination) {
    const tower = this.towerAbove(piece); if (!tower.length) return { members: [], knockedOff: 0 };
    const movingIds=new Set([piece.id,...tower.map(member=>member.id)]),obstructed=(member,cell,landing)=>{const occupant=this.pieceAt(cell);return this.isSolid(cell)||!!occupant&&!movingIds.has(occupant.id)&&(!landing||occupant.side===member.side)};
    const delta = sub(destination, piece.position);
    if (eq(delta,v(0,0,0))) return { members: tower.map(p => ({piece:p,destination:{...p.position}})), knockedOff:0 };
    if (piece.kind === Kind.KNIGHT) {
      const obstruction = tower.findIndex(member => obstructed(member,add(member.position,delta),true));
      return { members:tower.map((p,i)=>({piece:p,destination: obstruction < 0 || i < obstruction ? add(p.position,delta) : {...p.position}})), knockedOff:obstruction<0?0:tower.length-obstruction };
    }
    if (![Kind.ROOK,Kind.BISHOP,Kind.QUEEN,Kind.TRISHOP].includes(piece.kind)){const obstruction=tower.findIndex(member=>obstructed(member,add(member.position,delta),true));return{members:tower.map((p,i)=>({piece:p,destination:obstruction<0||i<obstruction?add(p.position,delta):{...p.position}})),knockedOff:obstruction<0?0:tower.length-obstruction};}
    const direction = this.stepToward(piece.position,destination), distance = Math.max(Math.abs(delta.x),Math.abs(delta.y),Math.abs(delta.z));
    let active = [...tower], knockedOff = 0; const destinations = new Map();
    for (let step=1; step<=distance && active.length; step++) {
      const collision = active.findIndex(member=>obstructed(member,add(member.position,mul(direction,step)),step===distance));
      if (collision<0) continue;
      for (let i=collision;i<active.length;i++) destinations.set(active[i].id,add(active[i].position,mul(direction,step-1)));
      knockedOff += active.length-collision; active=active.slice(0,collision);
    }
    for (const member of active) destinations.set(member.id,add(member.position,delta));
    return {members:tower.map(p=>({piece:p,destination:destinations.get(p.id)})),knockedOff};
  }

  addCastlingMoves(king, result) {
    if (this.plane!==Plane.XY || king.hasMoved || king.position.x!==4) return;
    const homeRank=king.side===Side.WHITE?0:7; if(king.position.y!==homeRank)return;
    if(this.isKingAttackedAt(king,king.position))return;
    for(const direction of [-1,1]){const rookX=direction<0?0:7,rook=this.pieceAt(v(rookX,king.position.y,king.position.z));if(!rook||rook.kind!==Kind.ROOK||rook.side!==king.side||rook.hasMoved)continue;let clear=true;for(let x=king.position.x+direction;x!==rookX;x+=direction)if(!this.isEmpty(v(x,king.position.y,king.position.z))){clear=false;break;}const crossing=add(king.position,v(direction,0,0)),destination=add(king.position,v(direction*2,0,0));if(clear&&this.isEmpty(destination)&&!this.isKingAttackedAt(king,crossing)&&!this.isKingAttackedAt(king,destination))result.push(destination);}
  }
  isKingAttackedAt(king, position) {
    const originalPosition = king.position, originalPlane = this.plane;
    king.position = position;
    try {
      for (const plane of planes) {
        this.plane = plane;
        for (const opponent of this.pieces) {
          if (opponent.side === king.side) continue;
          if (this.legalMoves(opponent, false).some(target => eq(target, position))) return true;
          if (canSplitGeneral(opponent) && this.legalMoves(opponent, false, true).some(target => eq(target, position))) return true;
        }
      }
      return false;
    } finally {
      king.position = originalPosition;
      this.plane = originalPlane;
    }
  }
  addSliding(piece,result,directions){const carriedIds=this.upwardCarriedIds(piece);for(const direction of directions){for(let distance=1;distance<BOARD_HEIGHT;distance++){const target=add(piece.position,mul(direction,distance));if(!TerrariumModel.isInside(target))break;if(this.isSolid(target)){if(this.canExcavate(piece,target))result.push(target);break;}const occupant=this.pieceAt(target);if(!occupant||carriedIds.has(occupant.id)){result.push(target);continue;}if(occupant.side!==piece.side)result.push(target);break;}}}
  addStepping(piece,result,offsets){const carriedIds=this.upwardCarriedIds(piece);for(const offset of offsets){const target=add(piece.position,offset);if(!TerrariumModel.isInside(target))continue;if(this.isSolid(target)){if(this.canExcavate(piece,target))result.push(target);continue;}const occupant=this.pieceAt(target);if(!occupant||carriedIds.has(occupant.id)||occupant.side!==piece.side)result.push(target);}}

  moveOccupant(piece, target, detaches) {
    const occupant = this.pieceAt(target);
    if (occupant && (detaches || !this.upwardCarriedIds(piece).has(occupant.id))) return occupant;
    if (piece.kind === Kind.PAWN && eq(this.enPassantTarget, target) && this.enPassantPawnId != null)
      return this.pieces.find(pawn => pawn.id === this.enPassantPawnId) ?? null;
    return null;
  }

  capturablePiece({ target }, requestedSplit = false) {
    const piece = this.selected;
    if (!piece || this.isSolid(target)) return null;
    const occupant = this.moveOccupant(piece, target, this.splitsGeneralOnMove(piece, target, requestedSplit));
    return occupant && occupant.side !== piece.side ? occupant : null;
  }

  tryMove(target, requestedSplit = false) {
    if (this.isGameOver) return false;
    this.lastFalls=[];this.lastTerrainChanges=[];this.lastPieceRemovals=[]; const piece=this.selected;
    if(!piece||this.pendingPromotionPieceId!=null||!this.legalMoves(piece,true,requestedSplit).some(p=>eq(p,target))){this.message="That cell is not reachable.";return false;}
    this.pushHistory();
    return this.applyGeneratedMove(piece, target, requestedSplit);
  }

  // Search applies moves generated on an identical position to fresh clones.
  // Share all rule resolution without validating twice or retaining undo data.
  applyGeneratedMove(piece, target, requestedSplit = false) {
    const promotionClockWasRunning = this.onlyKings && this.pieces.every(candidate => !candidate.promoted);
    const remaining = this.kingTurnsRemaining;
    if (remaining != null) this.kingTurnsRemaining = remaining - 1;
    const split = this.splitsGeneralOnMove(piece, target, requestedSplit);
    const from={...piece.position},events=[],excavating=this.isSolid(target);let destination={...target};
    const captured = excavating ? null : this.moveOccupant(piece, target, split);
    const previousTarget=this.enPassantTarget;this.enPassantPawnId=null;this.enPassantTarget=null;
    if (split) piece = this.detachGeneral(piece, target);
    const releases=piece.kind===Kind.PAWN&&this.plane!==Plane.XY&&target.x===from.x&&target.y===from.y&&target.z>from.z&&!excavating;
    const castling=piece.kind===Kind.KING&&this.plane===Plane.XY&&target.y===from.y&&target.z===from.z&&Math.abs(target.x-from.x)===2;
    if (excavating) {
      this.removeTerrain(target, events, piece.id);
      destination = this.moveDestination(piece, target, true);
      events.push(`${piece.kind} excavated ${TerrariumModel.cellName(target)}.`);
      if (!this.pieces.includes(piece)) {
        if (piece.kind === Kind.GENERAL) {
          this.lastFalls.push({ pieceId: piece.id, side: piece.side, kind: piece.kind, from,
            to: { ...target }, perished: true, startsWithMove: true });
          if (!this.winner) this.resolveGravity(events);
        }
        if (!this.winner) this.message = events.join("  ");
        return this.finishMove(promotionClockWasRunning);
      }
    } else {
      if (canMergeGenerals(piece, captured)) {
        this.mergeGenerals(piece, captured);
        events.push(`${piece.side} Generals merged.`);
      } else if (captured) {
        if (piece.kind === Kind.GENERAL) this.lastPieceRemovals.push({ pieceId: captured.id, sourcePieceId: piece.id, contact: { ...target } });
        this.destroyPiece(captured, `${piece.kind} captured ${captured.kind}.`);
        events.push(eq(previousTarget,target)?`En passant captured ${captured.side} ${captured.kind}.`:`Captured ${captured.side} ${captured.kind}.`);
      }
    }
    const transport=split?{members:[],knockedOff:0}:this.planTowerTransport(piece,destination),transported=transport.members.filter(m=>!eq(m.piece.position,m.destination)).length,movingIds=new Set([piece.id,...transport.members.map(m=>m.piece.id)]);
    for(const move of transport.members.filter(m=>!eq(m.piece.position,m.destination))){const collided=this.pieceAt(move.destination);if(!collided||movingIds.has(collided.id)||collided.side===move.piece.side)continue;this.destroyPiece(collided,`${move.piece.kind} in the moving tower captured ${collided.kind}.`);events.push(`Carried ${move.piece.side} ${move.piece.kind} captured ${collided.side} ${collided.kind}.`)}
    piece.position=destination;piece.hasMoved=true;
    if (promotesGeneralAt(piece, destination)) {
      piece.generalComponents = allGeneralComponents;
      piece.promoted = true;
      events.push(`${piece.side} General promoted to a locked 1-1-1.`);
    }
    for(const member of transport.members){const carriedFrom={...member.piece.position};member.piece.position={...member.destination};if(eq(carriedFrom,member.destination))continue;member.piece.hasMoved=true;this.lastFalls.push({pieceId:member.piece.id,side:member.piece.side,kind:member.piece.kind,from:carriedFrom,to:{...member.destination},perished:false,startsWithMove:true});}
    if(transported)events.push(`${transported+1}-piece section moved together.`);if(transport.knockedOff)events.push(`${piece.kind===Kind.KNIGHT?"An obstruction left":"An obstruction knocked"} ${transport.knockedOff} tower piece(s) behind!`);
    if(castling){const direction=Math.sign(target.x-from.x),rookFrom=v(direction<0?0:7,from.y,from.z),rook=this.pieceAt(rookFrom);if(rook){const rookTo=v(target.x-direction,from.y,from.z);rook.position=rookTo;rook.hasMoved=true;this.lastFalls.push({pieceId:rook.id,side:rook.side,kind:rook.kind,from:rookFrom,to:rookTo,perished:false,startsWithMove:true});events.push(direction>0?"Castled kingside.":"Castled queenside.");}}
    if(piece.kind===Kind.PAWN&&this.plane===Plane.XY&&from.z===target.z&&Math.abs(target.y-from.y)===2){this.enPassantPawnId=piece.id;this.enPassantTarget=v(from.x,(from.y+target.y)/2,from.z);}
    if(this.winner)return this.finishMove(promotionClockWasRunning);
    this.resolveGravity(events,releases?piece.id:null);
    if(this.winner)return this.finishMove(promotionClockWasRunning);
    if(this.pieces.includes(piece)&&piece.kind===Kind.PAWN&&this.onEnemyBackRank(piece)){this.pendingPromotionPieceId=piece.id;events.push("Pawn reached the far rank — choose a promotion, then return it home to awaken true-3D movement.");}
    for(const candidate of this.pieces)if(candidate.kind!==Kind.PAWN&&candidate.kind!==Kind.GENERAL&&!candidate.promoted&&(candidate.pawnOrigin?this.onOwnHomeRank(candidate):this.onEnemyBackRank(candidate))){candidate.promoted=true;events.push(candidate.pawnOrigin?`${candidate.side} ${candidate.kind} returned home and awakened its true-3D movement.`:`${candidate.side} ${candidate.kind} awakened its true-3D movement.`)}
    const plane = piece.kind === Kind.GENERAL ? "" : ` on ${this.plane}`;
    const moved=excavating&&piece.kind!==Kind.GENERAL?`${piece.side} ${piece.kind} excavated along ${this.plane}.`:`${piece.side} ${piece.kind}${split?" split":""}: ${TerrariumModel.cellName(from)} → ${TerrariumModel.cellName(target)}${plane}.`;
    this.message=events.length?`${moved}  ${events.join("  ")}`:moved;
    return this.finishMove(promotionClockWasRunning);
  }

  detachGeneral(source, target) {
    const generalComponents = generalComponentBetween(source.position, target);
    source.generalComponents &= ~generalComponents;
    const detached = {
      ...clonePiece(source), id: this.nextId++,
      generalComponents, hasMoved: true,
    };
    this.pieces.push(detached);
    return detached;
  }

  mergeGenerals(piece, ally) {
    piece.generalComponents |= ally.generalComponents;
    this.lastPieceRemovals.push({ pieceId: ally.id, sourcePieceId: piece.id, contact: { ...ally.position } });
    this.destroyPiece(ally, "");
  }

  finishMove(promotionClockWasRunning = false) {
    this.selectedId = null;
    if (promotionClockWasRunning && this.onlyKings && this.pieces.some(piece => piece.promoted)
        && !this.pieces.every(piece => piece.promoted)) this.kingTurnsRemaining = kingTurnLimit;
    if (!this.winner && this.pendingPromotionPieceId == null) {
      this.turn = other(this.turn);
      if (!this.probingEscape && this.onlyKings) {
        const [king, enemy] = this.pieces[0].side === this.turn ? this.pieces : [...this.pieces].reverse();
        if (king.promoted && enemy.promoted) {
          this.message = "Draw — insufficient mating material.";
        } else {
          const hasEscape = this.hasKingEscape(king, enemy);
          if (!hasEscape && kingAttacks(enemy, king.position)) {
            this.winner = enemy.side;
            this.message = `${king.side} is checkmated. ${enemy.side} wins!`;
          } else {
            const reason = !hasEscape ? "Stalemate"
              : this.kingTurnsRemaining === 0 ? "50-move limit" : null;
            if (reason) this.message = `Draw — ${reason.toLowerCase()}.`;
          }
        }
      }
    }
    return true;
  }
  onEnemyBackRank(piece){return piece.side===Side.WHITE?piece.position.y===7:piece.position.y===0}
  onOwnHomeRank(piece){return piece.side===Side.WHITE?piece.position.y===0:piece.position.y===7}
  promote(kind){if(this.isGameOver||![Kind.QUEEN,Kind.ROOK,Kind.BISHOP,Kind.KNIGHT,Kind.TRISHOP].includes(kind)||this.pendingPromotionPieceId==null)return false;const pawn=this.pieces.find(p=>p.id===this.pendingPromotionPieceId&&p.kind===Kind.PAWN);if(!pawn)return false;pawn.kind=kind;pawn.promoted=false;pawn.pawnOrigin=true;this.pendingPromotionPieceId=null;this.message=`${pawn.side} Pawn promoted to ${kind}. Return it to its own home rank to awaken true-3D movement.`;this.turn=other(this.turn);return true;}

  removeTerrain(p,events,pieceId=null,contact=p){if(!this.isSolid(p))return false;this.setSolid(p.x,p.y,p.z,false);this.lastTerrainChanges?.push({cell:{...p},solid:false,pieceId,contact:{...contact}});this.disturbedTerrain?.add(key(p));this.revealedClues?.add(key(p));if(this.mineAt(p.x,p.y,p.z))this.detonateMine(p,events,pieceId,contact);return true}
  detonateMine(p,events,sourcePieceId=null,contact=p){this.mines[this.solidIndex(p.x,p.y,p.z)]=0;let casualties=0;
    const detonated=key(p);for(const observation of this.scanObservations??[])if(observation.cells.includes(detonated))observation.mineCount=Math.max(0,observation.mineCount-1);
    for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)for(let dz=-1;dz<=1;dz++){const blast=add(p,v(dx,dy,dz));this.revealedClues?.add(key(blast));for(const victim of [...this.pieces])if(eq(victim.position,blast)){this.lastPieceRemovals?.push({pieceId:victim.id,sourcePieceId,contact:{...contact}});this.destroyPiece(victim,`${victim.kind} was caught in a mine blast.`);casualties++}}
    events.push(`Mine detonated at ${TerrariumModel.cellName(p)}: ${casualties} piece(s) hit; terrain outside the dent was untouched.`)
  }

  stationaryTower(x, y, topZ) {
    const tower = [];
    for (let z = topZ; z >= 0; z--) {
      const member = this.pieceAt(v(x, y, z));
      if (!member) break;
      tower.unshift(member);
    }
    return tower;
  }

  planCushionedImpact(stationary, fall) {
    let cushioned = [];
    while (stationary.length) {
      const lowestGeneral = stationary.findIndex(member => member.kind === Kind.GENERAL);
      if (lowestGeneral < 0) {
        return cushioned.length ? { cushioned, squashedTower: stationary } : null;
      }

      const section = stationary.slice(lowestGeneral);
      cushioned = [...section, ...cushioned];
      const { x, y, z } = section[0].position;
      const supportZ = this.findSupportZ(x, y, z - 1);
      const descent = Math.min(fall, z - supportZ - 1);
      const bonus = section.filter(member => member.kind === Kind.GENERAL).length * generalCushioning;
      const residual = fall - bonus;
      if (descent === fall || residual < squashThreshold) {
        return { cushioned, landingZ: z - descent, squashedTower: null };
      }

      // Pressure can reach a second cushioned section after closing the gap between them.
      stationary = this.stationaryTower(x, y, supportZ);
      if (!stationary.length) return { cushioned: [], squashedTower: cushioned, landingZ: supportZ + 1 };
      fall = residual;
    }
    return null;
  }

  moveFallingStack(stack, landingZ, afterContact = null, fromBaseZ = null) {
    stack.forEach((piece, index) => {
      const { x, y } = piece.position;
      const from = fromBaseZ == null ? { ...piece.position } : v(x, y, fromBaseZ + index);
      const to = v(x, y, landingZ + index);
      piece.position = to;
      if (!eq(from, to)) this.recordFall(piece, from, to, afterContact);
    });
  }

  recordFall(piece, from, to, afterContact = null) {
    this.lastFalls.push({
      pieceId: piece.id, side: piece.side, kind: piece.kind, from, to: { ...to }, perished: false,
      ...(afterContact && { afterContact }),
    });
  }

  resolvePieceImpact(tower, impactPiece, fall, events) {
    const incoming = tower[0];
    const contact = { ...impactPiece.position };
    const { x, y, z } = contact;
    const stationary = this.stationaryTower(x, y, z);
    const plan = this.planCushionedImpact(stationary, fall);
    const afterContact = plan ? { pieceId: incoming.id, contact } : null;
    if (plan) {
      tower.forEach((piece, index) => this.recordFall(piece, { ...piece.position }, v(x, y, z + 1 + index)));
      events.push("Floating Generals cushioned the impact.");
    }

    const squashedTower = plan ? plan.squashedTower : stationary;
    let crater = -1;
    let landingZ = plan?.landingZ;
    let survivors = plan?.cushioned ?? [];
    if (squashedTower) {
      const [crushed, ...remaining] = squashedTower;
      this.lastPieceRemovals.push({ pieceId: crushed.id, sourcePieceId: incoming.id, contact });
      this.destroyPiece(crushed, `The bottom ${crushed.kind} was squashed beneath its tower!`);
      events.push(`${crushed.side} ${crushed.kind} at the tower base was squashed!`);
      crater = this.excavateCraterBelow(x, y, crushed.position.z - 1, events, incoming.id);
      landingZ = crater >= 0 ? crater : plan?.landingZ ?? crushed.position.z;
      if (crater >= 0) events.push(`The squashed piece left a crater at ${TerrariumModel.cellName(v(x, y, crater))}!`);
      survivors = [...remaining, ...survivors];
    }

    this.moveFallingStack(survivors, landingZ, afterContact);
    this.moveFallingStack(tower, landingZ + survivors.length, afterContact, plan ? z + 1 : null);
    return crater;
  }

  resolveGravity(events, releasedPawnId = null) {
    let environmentPieceId = null, environmentContact = null;
    for (let pass = 0; pass < 256; pass++) {
      // A falling piece is a projectile. After every collision, finish the
      // environment cascade it caused before tracing the projectile again.
      if (this.resolveTerrainGravity(events, environmentPieceId, environmentContact)) continue;
      environmentPieceId = null;
      environmentContact = null;
      let changed = false;
      outer: for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) {
        const column = this.pieces.filter(p => p.position.x === x && p.position.y === y)
          .sort((a, b) => a.position.z - b.position.z);
        for (const bottom of column) {
          if (this.hasSupport(bottom.position, releasedPawnId)) continue;
          const tower = [bottom, ...this.towerAbove(bottom)];
          const supportZ = this.findSupportZ(x, y, bottom.position.z - 1);
          const landingZ = supportZ + 1;
          const fall = bottom.position.z - landingZ;
          if (fall <= 0) continue;

          if (fall === 1) {
            this.moveFallingStack(tower, landingZ);
            events.push(tower.length > 1 ? "Tower settled safely by 1 cell." : "Piece settled safely by 1 cell.");
          } else {
            const contact = v(x, y, supportZ);
            const impactPiece = this.pieceAt(contact);
            if (impactPiece) {
              const crater = this.resolvePieceImpact(tower, impactPiece, fall, events);
              if (crater >= 0) {
                environmentPieceId = bottom.id;
                environmentContact = v(x, y, crater);
              }
            } else {
              if (this.isSolid(contact)) {
                const mineContact = this.mineAt(x, y, supportZ);
                this.removeTerrain(contact, events, bottom.id, contact);
                environmentPieceId = bottom.id;
                environmentContact = contact;
                events.push(`Impact shattered cube ${TerrariumModel.cellName(contact)}!`);
                if (mineContact) {
                  tower.forEach((member, index) => {
                    const from = { ...member.position }, to = v(x, y, contact.z + index);
                    const perished = index <= 1;
                    this.lastFalls.push({ pieceId: member.id, side: member.side, kind: member.kind, from, to, perished });
                    if (perished) this.destroyPiece(member, `${member.kind} was destroyed by a mine during its fall.`);
                    else member.position = to;
                  });
                  events.push(`The falling projectile struck a mine at ${TerrariumModel.cellName(contact)} and stopped at the blast.`);
                  changed = true;
                  break outer;
                }
              }
              const impactBaseZ = Math.max(0, supportZ);
              if (tower.length > 1 || fall >= 4) {
                const casualty = tower.shift();
                this.lastFalls.push({
                  pieceId: casualty.id, side: casualty.side, kind: casualty.kind, from: { ...casualty.position },
                  to: v(x, y, impactBaseZ), perished: true,
                });
                this.destroyPiece(casualty, `${casualty.kind} perished in a ${fall}-cell fall.`);
                events.push(tower.length ? "The tower's bottom piece perished." : `The falling piece perished after ${fall} cells.`);
              }
              this.moveFallingStack(tower, impactBaseZ);
            }
          }
          if (releasedPawnId != null && tower.some(member => member.id === releasedPawnId)) releasedPawnId = null;
          changed = true;
          break outer;
        }
      }
      if (!changed || this.winner) break;
    }
  }

  resolveTerrainGravity(events,pieceId=null,contact=null){for(let z=1;z<BOARD_HEIGHT;z++)for(let x=1;x<BOARD_WIDTH-1;x++)for(let y=1;y<BOARD_WIDTH-1;y++){if(!this.solidAt(x,y,z))continue;let flat=true,supported=false;for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++){flat=flat&&this.solidAt(x+dx,y+dy,z);supported=supported||this.solidAt(x+dx,y+dy,z-1);}if(!flat||supported)continue;const center=v(x,y,z),eventContact=contact??center,protectedCavern=this.cavernProtected?.has(key(center)),nearDisturbance=[...(this.disturbedTerrain??[])].some(encoded=>{const[a,b,c]=encoded.split(",").map(Number);return Math.max(Math.abs(a-x),Math.abs(b-y),Math.abs(c-z))<=1});if(protectedCavern&&!nearDisturbance)continue;this.removeTerrain(center,events,pieceId,eventContact);let hitZ=-1,hitPiece=null;for(let scan=z-1;scan>=0;scan--){hitPiece=this.pieceAt(v(x,y,scan));if(hitPiece||this.solidAt(x,y,scan)){hitZ=scan;break;}}let landingZ;if(hitPiece){this.lastPieceRemovals.push({pieceId:hitPiece.id,sourcePieceId:pieceId,contact:{...eventContact}});this.destroyPiece(hitPiece,`${hitPiece.kind} was squashed by a falling cube cell.`);events.push(`Falling terrain squashed ${hitPiece.side} ${hitPiece.kind}!`);const crater=this.excavateCraterBelow(x,y,hitZ-1,events,pieceId);landingZ=crater>=0?crater:hitZ;if(crater>=0)events.push(`The crushed piece left a crater at ${TerrariumModel.cellName(v(x,y,crater))}!`);}else landingZ=Math.max(0,hitZ+1);this.setSolid(x,y,landingZ,true);this.lastTerrainChanges?.push({cell:v(x,y,landingZ),solid:true,pieceId,contact:{...eventContact}});events.push(`Unsupported 3×3 shelf collapsed: center cube fell ${z-landingZ} cell(s).`);return true;}return false;}
  excavateCraterBelow(x,y,startZ,events=[],pieceId=null){for(let z=startZ;z>=0;z--)if(this.solidAt(x,y,z)){this.removeTerrain(v(x,y,z),events,pieceId);return z;}return -1;}
  hasSupport(p,releasedPawnId=null){if(p.z<=0)return true;const below={...p,z:p.z-1},piece=this.pieceAt(p);return piece?.kind===Kind.GENERAL||this.isSolid(below)||!!this.pieceAt(below)||(piece?.kind===Kind.PAWN&&piece.id!==releasedPawnId&&this.isWallLatched(p));}
  canPawnRest(p){if(!TerrariumModel.isInside(p))return false;if(p.z===0)return true;const below={...p,z:p.z-1};return this.isSolid(below)||!!this.pieceAt(below)||this.isWallLatched(p);}
  isWallLatched(p){return [v(p.x+1,p.y,p.z),v(p.x-1,p.y,p.z),v(p.x,p.y+1,p.z),v(p.x,p.y-1,p.z)].some(n=>this.isSolid(n));}
  findSupportZ(x,y,startZ,excludedId=null){for(let z=startZ;z>=0;z--){if(this.solidAt(x,y,z))return z;const occupant=this.pieceAt(v(x,y,z));if(occupant&&occupant.id!==excludedId)return z;}return -1;}
  destroyPiece(piece,reason){this.pieces=this.pieces.filter(p=>p!==piece);if(piece.kind===Kind.KING){this.winner=other(piece.side);this.message=`${reason}  ${this.winner} wins!`;}}

  pushHistory() {
    this.history.push({
      solids: this.solids.slice(), mines: this.mines?.slice(), revealedClues: [...(this.revealedClues ?? [])],
      scanObservations: (this.scanObservations ?? []).map(observation =>
        ({ ...observation, origin: { ...observation.origin }, cells: [...observation.cells] })),
      cavernProtected: [...(this.cavernProtected ?? [])], disturbedTerrain: [...(this.disturbedTerrain ?? [])],
      pieces: this.pieces.map(clonePiece), turn: this.turn, plane: this.plane, winner: this.winner,
      kingTurnsRemaining: this.kingTurnsRemaining, message: this.message, selectedId: this.selectedId,
      enPassantPawnId: this.enPassantPawnId, enPassantTarget: this.enPassantTarget && { ...this.enPassantTarget },
      pendingPromotionPieceId: this.pendingPromotionPieceId, nextId: this.nextId,
    });
  }

  undo() {
    const s = this.history.pop();
    if (!s) return false;
    this.solids = s.solids.slice();
    this.mines = s.mines?.slice() ?? new Uint8Array(BOARD_VOLUME);
    this.revealedClues = new Set(s.revealedClues ?? []);
    this.scanObservations = (s.scanObservations ?? []).map(observation =>
      ({ ...observation, origin: { ...observation.origin }, cells: [...observation.cells] }));
    this.cavernProtected = new Set(s.cavernProtected ?? []);
    this.disturbedTerrain = new Set(s.disturbedTerrain ?? []);
    this.pieces = s.pieces.map(clonePiece);
    this.turn = s.turn;
    this.plane = s.plane;
    this.winner = s.winner;
    this.kingTurnsRemaining = s.kingTurnsRemaining;
    this.message = "Move undone.";
    this.selectedId = s.selectedId;
    this.enPassantPawnId = s.enPassantPawnId;
    this.enPassantTarget = s.enPassantTarget && { ...s.enPassantTarget };
    this.pendingPromotionPieceId = s.pendingPromotionPieceId;
    this.nextId = s.nextId;
    this.lastFalls = [];
    this.lastTerrainChanges = [];
    this.lastPieceRemovals = [];
    return true;
  }
  surfaceZ(x,y){for(let z=BOARD_HEIGHT-1;z>=0;z--)if(this.solidAt(x,y,z))return z;return -1;}
  predictedFall(p){if(this.selected?.kind===Kind.GENERAL||!TerrariumModel.isInside(p))return 0;const support=this.findSupportZ(p.x,p.y,p.z-1,this.selectedId);return Math.max(0,p.z-(support+1));}

  predictOutcome(target) {
    if (this.isExcavationTarget(target)) return Outcome.EXCAVATION;
    const moving = this.selected;
    if (moving?.kind === Kind.GENERAL) return Outcome.SAFE;
    const releases = moving?.kind === Kind.PAWN && this.plane !== Plane.XY
      && target.x === moving.position.x && target.y === moving.position.y && target.z > moving.position.z;
    if (moving?.kind === Kind.PAWN && !releases && this.canPawnRest(target)) return Outcome.SAFE;
    const support = this.findSupportZ(target.x, target.y, target.z - 1, this.selectedId);
    const fall = Math.max(0, target.z - (support + 1));
    if (fall < squashThreshold) return Outcome.SAFE;

    const stationary = this.stationaryTower(target.x, target.y, support);
    if (moving && stationary.some(member => member.kind === Kind.GENERAL)) {
      const preview = this.cloneForSimulation();
      preview.mines.fill(0); // Move hints must not disclose hidden mines.
      if (preview.tryMove(target)) {
        if (!preview.pieces.some(piece => piece.id === moving.id)) return Outcome.FATAL;
        return preview.lastTerrainChanges.length || preview.lastPieceRemovals.length ? Outcome.CRATER : Outcome.SAFE;
      }
    }
    const movingTower = moving && this.planTowerTransport(moving, target).members
      .some(member => eq(member.destination, add(target, v(0, 0, 1))));
    return !stationary.length && (movingTower || fall >= 4) ? Outcome.FATAL : Outcome.CRATER;
  }
  isExcavationTarget(p, plane = this.plane){return !!this.selected&&this.isSolid(p)&&this.canExcavate(this.selected,p,plane);}
  canExcavate(piece,target,plane=this.plane){if(piece.kind===Kind.GENERAL)return !!(piece.generalComponents&generalComponentBetween(piece.position,target));if(piece.kind!==Kind.PAWN)return target.z>=piece.position.z;return plane!==Plane.XY&&this.isWallLatched(piece.position)&&eq(target,add(piece.position,v(0,0,1)));}
  moveDestination(piece,target,excavating){if(!excavating||piece.kind===Kind.KING||piece.kind===Kind.GENERAL)return{...target};if(piece.kind===Kind.KNIGHT||piece.kind===Kind.PAWN)return{...piece.position};return sub(target,this.stepToward(piece.position,target));}
  stepToward(from,to){return v(Math.sign(to.x-from.x),Math.sign(to.y-from.y),Math.sign(to.z-from.z));}
  planeAxes(plane){return plane===Plane.XY?[v(1,0,0),v(0,1,0)]:plane===Plane.XZ?[v(1,0,0),v(0,0,1)]:[v(0,1,0),v(0,0,1)];}
  static cellName(p){return `${String.fromCharCode(65+p.x)}${p.y+1}·${p.z}`;}
}

const parseKey=encoded=>{const[x,y,z]=encoded.split(",").map(Number);return v(x,y,z)};
const isSubset=(left,right)=>[...left].every(cell=>right.has(cell));

function visibleConstraints(position,knownSafe,knownMines){
  const constraints=[];
  for(const encoded of position.revealedClues??[]){const clueCell=parseKey(encoded),clue=position.clueAt(clueCell);if(clue==null)continue;const cells=new Set();let adjacentKnownMines=0;
    for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)for(let dz=-1;dz<=1;dz++){if(!(dx||dy||dz))continue;const cell=add(clueCell,v(dx,dy,dz)),cellKey=key(cell);if(!TerrariumModel.isInside(cell)||cell.z>=7||!position.isSolid(cell))continue;if(knownMines.has(cellKey))adjacentKnownMines++;else if(!knownSafe.has(cellKey))cells.add(cellKey)}
    const remaining=clue-adjacentKnownMines;if(cells.size&&remaining>=0&&remaining<=cells.size)constraints.push({cells,remaining});
  }
  for(const observation of position.scanObservations??[]){const cells=new Set(),active=observation.cells.filter(encoded=>{const cell=parseKey(encoded);return cell.z<7&&position.isSolid(cell)}),adjacentKnownMines=active.filter(encoded=>knownMines.has(encoded)).length;for(const encoded of active)if(!knownSafe.has(encoded)&&!knownMines.has(encoded))cells.add(encoded);const remaining=observation.mineCount-adjacentKnownMines;if(cells.size&&remaining>=0&&remaining<=cells.size)constraints.push({cells,remaining})}
  return constraints;
}

function deduceMineKnowledge(position){
  position.botMineFlags=new Set([...(position.botMineFlags??[])].filter(encoded=>{const cell=parseKey(encoded);return TerrariumModel.isInside(cell)&&cell.z<7&&position.isSolid(cell)}));
  position.botSafeMarks=new Set([...(position.botSafeMarks??[])].filter(encoded=>{const cell=parseKey(encoded);return TerrariumModel.isInside(cell)&&position.isSolid(cell)}));
  const knownMines=new Set(position.botMineFlags),knownSafe=new Set(position.botSafeMarks);
  for(const encoded of position.revealedClues??[]){const cell=parseKey(encoded);if(TerrariumModel.isInside(cell))knownSafe.add(encoded)}
  let changed=true;
  while(changed){changed=false;const constraints=visibleConstraints(position,knownSafe,knownMines);
    for(const constraint of constraints){if(constraint.remaining===0){for(const cell of constraint.cells)if(!knownSafe.has(cell)){knownSafe.add(cell);changed=true}}else if(constraint.remaining===constraint.cells.size){for(const cell of constraint.cells)if(!knownMines.has(cell)){knownMines.add(cell);changed=true}}}
    if(changed)continue;
    outer:for(let i=0;i<constraints.length;i++)for(let j=0;j<constraints.length;j++){const a=constraints[i],b=constraints[j];if(i===j||a.cells.size>=b.cells.size||!isSubset(a.cells,b.cells))continue;const difference=new Set([...b.cells].filter(cell=>!a.cells.has(cell))),remaining=b.remaining-a.remaining;if(remaining===0){for(const cell of difference)if(!knownSafe.has(cell)){knownSafe.add(cell);changed=true}}else if(remaining===difference.size){for(const cell of difference)if(!knownMines.has(cell)){knownMines.add(cell);changed=true}}if(changed)break outer}
  }
  for(const cell of knownMines){knownSafe.delete(cell);position.botMineFlags.add(cell)}
  for(const encoded of knownSafe){const cell=parseKey(encoded);if(position.isSolid(cell))position.botSafeMarks.add(encoded)}
  for(const cell of position.botMineFlags)position.botSafeMarks.delete(cell);
}

export function prepareBotTurn(position){
  if(!position.minesweeperEnabled||position.isGameOver)return;
  const originalSelection=position.selectedId,side=position.turn;let scans=0;
  for(const piece of position.pieces.filter(piece=>piece.side===side)){if(!position.select(piece.id))continue;for(const pattern of [...position.scoutPatterns(piece)])if(position.scout(pattern)!==null)scans++}
  deduceMineKnowledge(position);if(originalSelection==null||!position.select(originalSelection))position.clearSelection();
  position.message=`${side} bot used ${scans} free scans and now marks ${position.botSafeMarks.size} clear / ${position.botMineFlags.size} mined cells.`;
}

const pieceValues = {[Kind.PAWN]:100,[Kind.KNIGHT]:320,[Kind.BISHOP]:330,[Kind.TRISHOP]:360,[Kind.ROOK]:500,[Kind.QUEEN]:900,[Kind.KING]:20000};
function pieceValue(piece) {
  if (piece.kind !== Kind.GENERAL) return pieceValues[piece.kind];
  return 200 * generalPatterns.filter(([mask]) => piece.generalComponents & mask).length;
}
const mateScore = 1_000_000;
const center = p => 14 - Math.abs(2 * p.x - 7) - Math.abs(2 * p.y - 7);

function bareKing(position, side) {
  let king = null;
  for (const piece of position.pieces) {
    if (piece.side !== side) continue;
    if (piece.kind !== Kind.KING || king) return null;
    king = piece;
  }
  return king;
}

function progress(piece, hunting) {
  if (piece.promoted) return piece.kind === Kind.KING ? 40 : 80;
  // A pawn's new piece has to come back home to awaken its 3D moves.
  const forward = piece.side === Side.WHITE ? piece.position.y : 7 - piece.position.y;
  const ranks = piece.pawnOrigin ? 7 - forward : forward;
  const weight = piece.kind === Kind.PAWN ? (hunting ? 36 : 12)
    : piece.kind === Kind.GENERAL ? 9 : piece.kind === Kind.KING ? 1 : 5;
  return ranks * weight;
}

function material(position, side) {
  let own = 0, enemy = 0;
  for (const p of position.pieces) {
    if (p.side === side) own += pieceValue(p);
    else enemy += pieceValue(p);
  }
  return { balance: own - enemy, enemy };
}

function rookPressure(pieces, target) {
  const rook = pieces.find(p => p.kind === Kind.ROOK)?.position;
  const king = pieces.find(p => p.kind === Kind.KING && p.side !== target.side)?.position;
  const { x, y, z } = target.position;
  if (rook?.z !== z || king?.z !== z) return 0;

  // Cut down the rectangle behind the rook's two rays and bring our king
  // opposite theirs, two squares away on the axis of the nearest edge.
  const span = (line, square) => line === square ? 8 : line < square ? 7 - line : line;
  const area = span(rook.x, x) * span(rook.y, y);
  const dx = Math.abs(king.x - x), dy = Math.abs(king.y - y);
  const gap = Math.min(2 * Math.min(x, 7 - x) + dy + Math.abs(dx - 2),
                       2 * Math.min(y, 7 - y) + dx + Math.abs(dy - 2));
  return 2 * (49 - area) + 8 * (12 - gap);
}

function evaluate(position, side, start) {
  const { balance, enemy } = material(position, side);
  // Simplify when ahead, only if the exchange preserves the lead.
  const trade = start.balance >= 100 && balance >= start.balance
    ? Math.min(60, Math.max(0, Math.floor((start.enemy - enemy) / 10))) : 0;
  const lone = bareKing(position, other(side)) ?? bareKing(position, side);
  let activity = 0, kingDistance = 7, supportDistance = 7;
  for (const piece of position.pieces) {
    const sign = piece.side === side ? 1 : -1;
    const king = piece.kind === Kind.KING;
    activity += sign * (center(piece.position) * (king ? 1 : 2) + progress(piece, !!lone));
    if (lone && piece.side !== lone.side) {
      const d = distance(piece.position, lone.position);
      if (king) kingDistance = Math.min(kingDistance, d);
      else supportDistance = Math.min(supportDistance, d);
    }
  }
  if (lone) {
    const pressure = 5 * (14 - center(lone.position)) + 10 * (7 - kingDistance) + 5 * (7 - supportDistance);
    activity += lone.side === side ? -pressure : pressure;
    if (lone.side !== side && position.pieces.length === 3) activity += rookPressure(position.pieces, lone);
  }
  // Charge extra for a net material loss even if the move improves activity.
  return balance + activity + trade - 3 * Math.max(0, start.balance - balance);
}

function generateMoves(position, side) {
  const moves = [];
  const army = position.pieces.filter(piece => piece.side === side);
  const destinations = new Map(army.map(piece => [piece.id, new Set()]));
  for (const plane of planes) {
    position.plane = plane;
    for (const piece of army) {
      if (piece.kind === Kind.GENERAL && plane !== Plane.XY) continue;
      // A step or ray shared by two planes updates the position the same way.
      const seen = destinations.get(piece.id);
      for (const target of position.legalMoves(piece)) {
        const destination = key(target);
        if (seen.has(destination)) continue;
        seen.add(destination);
        moves.push({ pieceId: piece.id, plane, target });
      }
      if (canSplitGeneral(piece)) {
        for (const target of position.legalMoves(piece, true, true)) {
          if (!position.splitsGeneralOnMove(piece, target)) moves.push({ pieceId: piece.id, plane, target, split: true });
        }
      }
    }
  }
  return moves;
}

function applyMove(position, move) {
  const result = position.cloneForSimulation();
  result.plane = move.plane;
  const piece = result.pieces.find(candidate => candidate.id === move.pieceId);
  result.applyGeneratedMove(piece, move.target, move.split);
  if (result.pendingPromotionPieceId != null) result.promote(Kind.QUEEN);
  return result;
}

function canFinish(position, king) {
  // Test actual landings. An elevated ray can squash a king without ever
  // targeting its cell, but a rider, intervening support or mine can stop it.
  for (const move of generateMoves(position, position.turn)) {
    const target = move.target;
    if (target.x !== king.x || target.y !== king.y) continue;
    if (target.z !== king.z && target.z < king.z + 3) continue;
    if (applyMove(position, move).winner === position.turn) return true;
  }
  return false;
}

function formation(pieces, side) {
  return pieces.filter(p => p.side === side).map(p =>
    [p.id, p.kind, +!!p.promoted, p.generalComponents ?? 0, key(p.position)].join(":")).join("|");
}

function scoreReplies(after, search) {
  const { side, opponent, start, replyLimit, recent } = search;
  if (after.winner === opponent) return -mateScore;
  if (after.isDraw) return 0;

  const lone = bareKing(after, opponent);
  if (lone) {
    const plies = defenderDistance(after);
    if (plies != null) return mateScore - plies;
  }
  const replies = generateMoves(after, opponent);
  const sampleStep = Math.max(1, Math.ceil(replies.length / replyLimit));
  const escapes = new Set();
  let worst = Infinity, allowsDraw = false;
  for (let i = 0; i < replies.length; i++) {
    const reply = replies[i];
    const next = applyMove(after, reply);
    if (next.winner === opponent) return -mateScore;
    if (next.winner === side) continue;
    if (next.isDraw) { allowsDraw = true; continue; }
    if (lone) {
      const king = next.pieces.find(p => p.id === lone.id);
      if (canFinish(next, king.position)) continue;
      // Multiple planes and vertical hops can settle on the same square.
      escapes.add(key(king.position));
    }
    // Sampling only applies to quiet replies. Include all captures, gravity
    // losses, promotions and every defense by a lone king.
    if (lone || worst === Infinity || i % sampleStep === 0 || next.pieces.length !== after.pieces.length
        || after.pieceAt(reply.target) || next.lastPieceRemovals.length
        || next.pieces.some((p, j) => p.kind !== after.pieces[j].kind || p.promoted !== after.pieces[j].promoted)) {
      worst = Math.min(worst, evaluate(next, side, start));
    }
  }

  if (!replies.length) worst = evaluate(after, side, start);
  else if (worst === Infinity) return allowsDraw ? 0 : mateScore - 2;
  if (lone) worst += (9 - escapes.size) * 24;
  if (!after.lastTerrainChanges.length && after.pieces.length === search.pieceCount
      && recent.has(formation(after.pieces, side))) worst -= lone ? 135 : 38;
  return allowsDraw ? Math.min(worst, 0) : worst;
}

export function chooseBotMove(position, replyLimit = 72) {
  if (position.isGameOver || position.pendingPromotionPieceId != null) return null;
  const root = position.cloneForBotSearch();
  const side = root.turn, opponent = other(side);
  const history = position.recentPositions ?? position.history.slice(-12).map(s => s.pieces);
  const recent = new Set([...history, root.pieces].map(pieces => formation(pieces, side)));
  const start = material(root, side);
  const search = { side, opponent, start, recent, replyLimit, pieceCount: root.pieces.length };

  const branches = [];
  for (const move of generateMoves(root, side)) {
    const after = applyMove(root, move);
    if (after.winner === side) return move;
    branches.push({ move, after });
  }
  let best = null, bestScore = -Infinity, bestActivity = -Infinity;
  for (const { move, after } of branches) {
    const score = scoreReplies(after, search);
    if (score < bestScore) continue;
    const activity = evaluate(after, side, start);
    if (score > bestScore || activity > bestActivity) {
      best = move;
      bestScore = score;
      bestActivity = activity;
    }
  }
  return best;
}
