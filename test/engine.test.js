import test from "node:test";
import assert from "node:assert/strict";
import { TerrariumModel, Side, Kind, Plane, TRUE_3D, GeneralComponent, Outcome, BOARD_HEIGHT, BOARD_VOLUME, solidIndex, v, chooseBotMove, prepareBotTurn } from "../docs/js/engine.js";

const tacticalPiece = (id, side, kind, x, y, z = 0) =>
  ({ id, side, kind, position:{ x, y, z }, hasMoved:true });

const general = (id, side, components, x, y, z) =>
  ({ ...tacticalPiece(id, side, Kind.GENERAL, x, y, z), generalComponents: components });

function tacticalPosition(pieces, turn = Side.BLACK) {
  const game = new TerrariumModel(false);
  game.solids = new Uint8Array(BOARD_VOLUME);
  game.pieces = pieces;
  game.turn = turn; game.plane = Plane.XY; game.winner = null;
  game.selectedId = null; game.enPassantPawnId = null; game.enPassantTarget = null;
  game.pendingPromotionPieceId = null; game.nextId = 100;
  game.history = []; game.lastFalls = []; game.message = "";
  return game;
}

test("creates conventional armies with mirrored floating General defenses", () => {
  const game = new TerrariumModel();
  const { ORTHOGONAL, PLANE_DIAGONAL, SPACE_DIAGONAL } = GeneralComponent;
  const compound = ORTHOGONAL | PLANE_DIAGONAL | SPACE_DIAGONAL;
  for (const [side, homeRank] of [[Side.WHITE, 0], [Side.BLACK, 7]]) {
    const army = game.pieces.filter(piece => piece.side === side);
    const conventional = army.filter(piece => piece.kind !== Kind.GENERAL);
    assert.equal(conventional.length, 16);
    assert.ok(conventional.every(piece => piece.position.z === 8));
    const canopy = army.filter(piece => piece.kind === Kind.GENERAL);
    assert.deepEqual(canopy.map(piece => piece.position), Array.from({ length: 8 }, (_, file) => v(file, homeRank, 10)));
    assert.deepEqual(canopy.map(piece => piece.generalComponents), [
      SPACE_DIAGONAL, PLANE_DIAGONAL, ORTHOGONAL, compound, compound, ORTHOGONAL, PLANE_DIAGONAL, SPACE_DIAGONAL,
    ]);
  }
  assert.equal(game.surfaceZ(3, 3), 7);
  assert.equal(game.turn, Side.WHITE);
});

test("the 24-layer arena has unique voxel addresses above the former ceiling", () => {
  const game = new TerrariumModel();
  assert.equal(BOARD_HEIGHT, 24);
  assert.equal(game.solids.length, 8 * 8 * 24);
  assert.equal(game.mines.length, game.solids.length);
  assert.equal(solidIndex(7, 7, 23), BOARD_VOLUME - 1);
  assert.ok(TerrariumModel.isInside(v(7, 7, 23)));
  assert.ok(!TerrariumModel.isInside(v(0, 0, 24)));

  assert.ok(!game.solidAt(0, 0, 16), "the old terrain stride must not alias the other column");
  game.setSolid(0, 0, 16, true);
  game.setSolid(0, 1, 0, false);
  game.setSolid(0, 0, 24, true);
  game.setSolid(7, 7, 23, true);
  assert.ok(game.solidAt(0, 0, 16));
  assert.ok(!game.solidAt(0, 1, 0));
  assert.equal(game.surfaceZ(7, 7), 23);
});

test("a vertical rook ray and its fall span the entire new arena", () => {
  const rook = tacticalPiece(1, Side.WHITE, Kind.ROOK, 3, 3);
  const game = tacticalPosition([rook], Side.WHITE);
  game.setPlane(Plane.XZ);
  game.select(rook.id);
  const vertical = game.legalMoves().filter(target => target.x === 3 && target.y === 3);
  assert.deepEqual(vertical.map(target => target.z), Array.from({ length: 23 }, (_, index) => index + 1));
  assert.ok(!game.tryMove(v(3, 3, 24)));
  assert.ok(game.tryMove(v(3, 3, 23)));
  assert.ok(!game.pieces.includes(rook));
  assert.deepEqual(game.lastFalls.map(fall => [fall.from.z, fall.to.z, fall.perished]), [[23, 0, true]]);
});

test("a two-piece tower can be carried immediately under the new ceiling", () => {
  const rook = tacticalPiece(1, Side.WHITE, Kind.ROOK, 3, 3, 22);
  const rider = tacticalPiece(2, Side.WHITE, Kind.KNIGHT, 3, 3, 23);
  const platform = general(3, Side.WHITE, GeneralComponent.ORTHOGONAL, 4, 3, 21);
  const game = tacticalPosition([rook, rider, platform], Side.WHITE);
  game.select(rook.id);
  assert.ok(game.tryMove(v(4, 3, 22)));
  assert.equal(game.pieceAt(v(4, 3, 22)), rook);
  assert.equal(game.pieceAt(v(4, 3, 23)), rider);
  assert.ok(game.lastFalls.some(fall => fall.pieceId === rider.id && fall.startsWithMove));
});

test("General components authorize exactly their one-cell directions on every plane", () => {
  const { ORTHOGONAL, PLANE_DIAGONAL, SPACE_DIAGONAL } = GeneralComponent;
  const piece = general(1, Side.WHITE, ORTHOGONAL, 3, 3, 6);
  const game = tacticalPosition([piece], Side.WHITE);
  for (const [mask, counts] of [
    [ORTHOGONAL, [6, 0, 0]],
    [PLANE_DIAGONAL, [0, 12, 0]],
    [SPACE_DIAGONAL, [0, 0, 8]],
    [ORTHOGONAL | PLANE_DIAGONAL | SPACE_DIAGONAL, [6, 12, 8]],
  ]) {
    piece.generalComponents = mask;
    for (const plane of Object.values(Plane)) {
      game.setPlane(plane);
      const moves = game.legalMoves(piece);
      const actualCounts = [0, 0, 0];
      for (const move of moves) {
        const offsets = [Math.abs(move.x - 3), Math.abs(move.y - 3), Math.abs(move.z - 6)];
        assert.ok(offsets.every(offset => offset <= 1));
        actualCounts[offsets.reduce((sum, offset) => sum + offset, 0) - 1]++;
      }
      assert.deepEqual(actualCounts, counts);
    }
  }

  game.setSolid(3, 3, 8, true);
  assert.ok(!game.legalMoves(piece).some(move => move.x === 3 && move.y === 3 && move.z === 8));
  game.select(piece.id);
  assert.equal(game.tryMove(v(3, 4, 7)), true);
  assert.equal(game.pieceAt(v(3, 4, 7)), piece, "the General floats after a move");
});

test("held movement filters show the union of planes or only true 3D, independently of the last move", () => {
  const { ORTHOGONAL, PLANE_DIAGONAL, SPACE_DIAGONAL } = GeneralComponent;
  const piece = general(1, Side.WHITE, ORTHOGONAL | PLANE_DIAGONAL | SPACE_DIAGONAL, 3, 3, 6);
  const game = tacticalPosition([piece], Side.WHITE);
  game.setPlane(Plane.XZ);
  game.select(piece.id);
  const message = game.message;

  assert.equal(game.visibleMoves().length, 26);
  const xy = game.visibleMoves(new Set([Plane.XY]));
  assert.equal(xy.length, 8);
  assert.ok(xy.every(move => move.target.z === 6 && move.plane === Plane.XY && !move.true3D));
  const vertical = game.visibleMoves(new Set([Plane.XZ, Plane.YZ]));
  assert.equal(vertical.length, 14, "shared vertical steps appear once");
  for (const { target, plane, true3D } of vertical) {
    assert.equal(plane === Plane.YZ ? target.x : target.y, 3);
    assert.equal(true3D, false);
  }
  assert.equal(game.visibleMoves(new Set(Object.values(Plane))).length, 18);

  const filters = new Set([Plane.XY, TRUE_3D]);
  const space = game.visibleMoves(filters, true);
  assert.equal(space.length, 8);
  assert.ok(space.every(({ target, true3D }) => true3D && target.x !== 3 && target.y !== 3 && target.z !== 6));
  assert.deepEqual([...filters], [Plane.XY, TRUE_3D]);
  assert.equal(game.visibleMoves().length, 26);
  assert.equal(game.plane, Plane.XZ);
  assert.equal(game.message, message);
  assert.equal(game.history.length, 0);

  const [move] = space;
  game.setPlane(move.plane);
  assert.equal(game.tryMove(move.target, true), true);
  assert.equal(game.pieceAt(move.target).generalComponents, SPACE_DIAGONAL);
});

test("visible moves preserve their execution planes for pawn excavation and upgraded knight jumps", () => {
  const pawn = tacticalPiece(1, Side.WHITE, Kind.PAWN, 3, 3, 2);
  const knight = { ...tacticalPiece(2, Side.WHITE, Kind.KNIGHT, 5, 5, 6), promoted: true };
  const game = tacticalPosition([pawn, knight], Side.WHITE);
  const digTarget = v(3, 3, 3);
  game.setSolid(2, 3, 2, true);
  game.setSolid(3, 3, 3, true);
  game.select(pawn.id);
  const visible = game.visibleMoves();
  const verticalDig = visible.find(({ target }) => target.x === 3 && target.y === 3 && target.z === 3);
  assert.equal(verticalDig.plane, Plane.XZ);
  assert.ok(visible.some(move => move.plane === Plane.XY && move.target.y === 4));
  assert.equal(game.isExcavationTarget(digTarget), false);
  assert.equal(game.isExcavationTarget(digTarget, verticalDig.plane), true);
  assert.equal(game.previewMove(verticalDig), Outcome.EXCAVATION);
  assert.equal(game.plane, Plane.XY);
  assert.equal(game.isSolid(digTarget), true);
  assert.equal(game.visibleMoves(new Set([TRUE_3D])).length, 0);

  game.select(knight.id);
  const jumps = game.visibleMoves(new Set([TRUE_3D]));
  assert.equal(jumps.length, 24);
  for (const { target, true3D } of jumps) {
    assert.ok(true3D);
    assert.deepEqual([Math.abs(target.x - 5), Math.abs(target.y - 5), Math.abs(target.z - 6)].sort(), [1, 1, 2]);
  }
  assert.ok(game.visibleMoves(new Set([Plane.YZ])).every(move => move.target.x === 5));
});

test("merging and splitting Generals changes movement components and can be undone", () => {
  const { ORTHOGONAL, PLANE_DIAGONAL } = GeneralComponent;
  const orthogonal = general(1, Side.WHITE, ORTHOGONAL, 3, 3, 6);
  const diagonal = general(2, Side.WHITE, PLANE_DIAGONAL, 4, 3, 6);
  const overlapping = general(3, Side.WHITE, PLANE_DIAGONAL, 4, 4, 6);
  const opponent = general(4, Side.BLACK, ORTHOGONAL, 6, 7, 6);
  const game = tacticalPosition([orthogonal, diagonal, overlapping, opponent], Side.WHITE);

  game.select(orthogonal.id);
  assert.equal(game.tryMove(v(4, 3, 6)), true);
  assert.equal(game.turn, Side.BLACK);
  assert.equal(game.pieceAt(v(4, 3, 6))?.id, orthogonal.id);
  assert.equal(orthogonal.generalComponents, ORTHOGONAL | PLANE_DIAGONAL);
  assert.ok(!game.pieces.includes(diagonal));
  assert.ok(!game.legalMoves(orthogonal).some(move => move.x === 4 && move.y === 4 && move.z === 6));

  game.select(opponent.id);
  assert.equal(game.tryMove(v(7, 7, 6)), true);
  game.select(orthogonal.id);
  const splitId = game.nextId;
  const splitTarget = v(4, 3, 7);
  assert.equal(game.tryMove(v(5, 4, 7), true), false);
  assert.equal(game.tryMove(splitTarget, true), true);
  assert.equal(game.turn, Side.BLACK);
  assert.equal(game.pieceAt(v(4, 3, 6))?.id, orthogonal.id);
  assert.equal(game.pieceAt(v(4, 3, 6))?.generalComponents, PLANE_DIAGONAL);
  assert.equal(game.pieceAt(splitTarget)?.id, splitId);
  assert.equal(game.pieceAt(splitTarget)?.generalComponents, ORTHOGONAL);

  assert.equal(game.undo(), true);
  assert.equal(game.turn, Side.WHITE);
  assert.equal(game.pieceAt(splitTarget), null);
  assert.equal(game.pieceAt(v(4, 3, 6))?.generalComponents, ORTHOGONAL | PLANE_DIAGONAL);
  assert.equal(game.nextId, splitId);
  assert.equal(game.tryMove(splitTarget, true), true);
  assert.equal(game.pieceAt(splitTarget)?.id, splitId);

  assert.equal(game.undo(), true);
  assert.equal(game.undo(), true);
  assert.equal(game.undo(), true);
  assert.equal(game.pieceAt(v(3, 3, 6))?.generalComponents, ORTHOGONAL);
  assert.equal(game.pieceAt(v(4, 3, 6))?.generalComponents, PLANE_DIAGONAL);
});

test("a split component can capture or merge in the direction of its step", () => {
  const { ORTHOGONAL, PLANE_DIAGONAL } = GeneralComponent;
  const source = v(3, 3, 6);
  const destination = v(3, 3, 7);
  for (const occupant of [
    tacticalPiece(2, Side.BLACK, Kind.ROOK, destination.x, destination.y, destination.z),
    general(2, Side.WHITE, PLANE_DIAGONAL, destination.x, destination.y, destination.z),
  ]) {
    const compound = general(1, Side.WHITE, ORTHOGONAL | PLANE_DIAGONAL, source.x, source.y, source.z);
    const game = tacticalPosition([compound, occupant], Side.WHITE);
    game.select(compound.id);
    assert.equal(game.capturablePiece({target:destination},true), occupant.side === Side.BLACK ? occupant : null);
    assert.equal(game.tryMove(destination, true), true);
    assert.equal(game.pieceAt(source)?.id, compound.id);
    assert.equal(game.pieceAt(source)?.generalComponents, PLANE_DIAGONAL);
    assert.equal(game.pieceAt(destination)?.generalComponents,
      ORTHOGONAL | (occupant.generalComponents ?? 0));
    assert.ok(!game.pieces.includes(occupant));
  }
});

test("an elementary General promotes on the enemy back rank and remains locked", () => {
  const { ORTHOGONAL, PLANE_DIAGONAL, SPACE_DIAGONAL } = GeneralComponent;
  for (const [side, originY, enemyRank, component, x] of [
    [Side.WHITE, 6, 7, ORTHOGONAL, 3],
    [Side.BLACK, 1, 0, PLANE_DIAGONAL, 4],
  ]) {
    const opponent = side === Side.WHITE ? Side.BLACK : Side.WHITE;
    const piece = general(1, side, component, 3, originY, 11);
    const reply = general(2, opponent, ORTHOGONAL, 6, 3, 11);
    const game = tacticalPosition([piece, reply], side);
    const destination = v(x, enemyRank, 11);
    game.select(piece.id);
    assert.equal(game.tryMove(destination), true);
    assert.equal(game.pieceAt(destination), piece, "elementary promotion keeps the mover's ID");
    assert.equal(piece.generalComponents, ORTHOGONAL | PLANE_DIAGONAL | SPACE_DIAGONAL);
    assert.equal(piece.promoted, true);
    assert.equal(game.pendingPromotionPieceId, null);
    assert.equal(game.turn, opponent);

    const copy = game.cloneForBotSearch(), cloned = copy.pieceAt(destination);
    assert.equal(cloned.generalComponents, piece.generalComponents);
    assert.equal(cloned.promoted, true);
    assert.deepEqual(copy.legalMoves(cloned, true, true), []);

    game.select(reply.id);
    assert.ok(game.tryMove(v(6, 4, 11)));
    game.select(piece.id);
    const backOut = v(x, originY, 11);
    assert.ok(game.visibleMoves().some(({ target }) => target.y === originY));
    assert.deepEqual(game.visibleMoves(new Set(), true), []);
    assert.equal(game.tryMove(backOut, true), false);
    assert.ok(game.tryMove(backOut));
    assert.equal(piece.promoted, true);
    assert.deepEqual(game.legalMoves(piece, true, true), []);
  }
});

test("compound General promotion detaches only the component that reaches the target", () => {
  const { ORTHOGONAL, PLANE_DIAGONAL, SPACE_DIAGONAL } = GeneralComponent;
  const full = ORTHOGONAL | PLANE_DIAGONAL | SPACE_DIAGONAL;
  for (const [side, fromY, mask, direction, destination] of [
    [Side.WHITE, 6, ORTHOGONAL | PLANE_DIAGONAL, ORTHOGONAL, v(3, 7, 8)],
    [Side.BLACK, 1, full, PLANE_DIAGONAL, v(4, 0, 8)],
    [Side.WHITE, 6, full, SPACE_DIAGONAL, v(4, 7, 9)],
  ]) {
    const origin = v(3, fromY, 8);
    const compound = general(1, side, mask, origin.x, origin.y, origin.z);
    const rider = tacticalPiece(2, side, Kind.BISHOP, 3, fromY, 9);
    const enemy = tacticalPiece(3, side === Side.WHITE ? Side.BLACK : Side.WHITE,
      Kind.BISHOP, destination.x, destination.y, destination.z);
    const game = tacticalPosition([compound, rider, enemy], side);
    const detachedId = game.nextId;
    game.select(compound.id);
    assert.ok(game.tryMove(destination));
    assert.equal(game.pieceAt(origin), compound);
    assert.equal(compound.generalComponents, mask & ~direction);
    assert.ok(!compound.promoted);
    assert.deepEqual(rider.position, v(3, fromY, 9));
    assert.ok(!game.pieces.includes(enemy));
    const promoted = game.pieceAt(destination);
    assert.equal(promoted.id, detachedId);
    assert.equal(promoted.generalComponents, full);
    assert.equal(promoted.promoted, true);
    assert.deepEqual(game.legalMoves(promoted, true, true), []);

    assert.ok(game.undo());
    assert.equal(game.pieceAt(origin).generalComponents, mask);
    assert.ok(!game.pieceAt(origin).promoted);
    assert.equal(game.pieceAt(destination).id, enemy.id);
    assert.equal(game.nextId, detachedId);
    assert.ok(game.tryMove(destination, true));
    assert.equal(game.pieceAt(destination).id, detachedId);
    assert.equal(game.pieceAt(destination).promoted, true);
  }
});

test("a compatible ally still blocks entry into the General promotion area", () => {
  const { ORTHOGONAL, PLANE_DIAGONAL, SPACE_DIAGONAL } = GeneralComponent;
  for (const mask of [ORTHOGONAL, ORTHOGONAL | PLANE_DIAGONAL]) {
    const piece = general(1, Side.WHITE, mask, 3, 6, 8);
    const ally = general(2, Side.WHITE, SPACE_DIAGONAL, 3, 7, 8);
    const game = tacticalPosition([piece, ally], Side.WHITE);
    game.select(piece.id);
    assert.ok(!game.visibleMoves().some(({ target }) => target.x === 3 && target.y === 7 && target.z === 8));
    assert.equal(game.tryMove(ally.position), false);
    assert.equal(game.tryMove(ally.position, true), false);
    assert.equal(piece.generalComponents, mask);
    assert.equal(ally.generalComponents, SPACE_DIAGONAL);
    assert.equal(game.history.length, 0);
  }
});

test("Generals excavate and enter adjacent terrain in each enabled pattern", () => {
  const { ORTHOGONAL, PLANE_DIAGONAL, SPACE_DIAGONAL } = GeneralComponent;
  for (const [component, destination, filter] of [
    [ORTHOGONAL, v(3, 3, 5), Plane.XZ],
    [ORTHOGONAL, v(4, 3, 6), Plane.XY],
    [PLANE_DIAGONAL, v(3, 2, 7), Plane.YZ],
    [SPACE_DIAGONAL, v(4, 4, 5), TRUE_3D],
  ]) {
    const piece = general(1, Side.WHITE, component, 3, 3, 6);
    const game = tacticalPosition([piece], Side.WHITE);
    const nextCell = v(3, 3, 8);
    const differentPattern = component === ORTHOGONAL ? v(4, 4, 6) : v(2, 3, 6);
    for (const { x, y, z } of [destination, nextCell, differentPattern]) game.setSolid(x, y, z, true);
    game.select(piece.id);
    const moves = game.visibleMoves(new Set([filter]));
    const dig = moves.find(({ target }) => target.x === destination.x && target.y === destination.y && target.z === destination.z);
    assert.ok(dig);
    assert.equal(game.previewMove(dig), Outcome.EXCAVATION);
    assert.equal(game.isExcavationTarget(differentPattern), false);
    assert.equal(game.tryMove(differentPattern), false);
    assert.equal(game.tryMove(nextCell), false);
    assert.ok(game.tryMove(dig.target));
    assert.equal(game.pieceAt(destination), piece);
    assert.equal(game.isSolid(destination), false);
    assert.equal(game.isSolid(differentPattern), true);
    assert.equal(game.isSolid(nextCell), true);
    assert.ok(game.undo());
    assert.equal(game.pieceAt(v(3, 3, 6)).id, piece.id);
    assert.equal(game.isSolid(destination), true);
  }
});

test("a compound General can excavate into promotion and mines can stop it at contact", () => {
  const { ORTHOGONAL, PLANE_DIAGONAL, SPACE_DIAGONAL } = GeneralComponent;
  for (const mined of [false, true]) {
    const compound = general(1, Side.WHITE, ORTHOGONAL | SPACE_DIAGONAL, 3, 6, 4);
    const rider = tacticalPiece(2, Side.WHITE, Kind.BISHOP, 3, 6, 5);
    const terrain = v(4, 7, 3);
    const game = tacticalPosition([compound, rider], Side.WHITE);
    game.setSolid(3, 6, 3, true);
    game.setSolid(terrain.x, terrain.y, terrain.z, true);
    game.minesweeperEnabled = mined;
    if (mined) game.mines[game.solidIndex(terrain.x, terrain.y, terrain.z)] = 1;
    const detachedId = game.nextId;
    game.select(compound.id);
    const dig = game.visibleMoves(new Set([TRUE_3D])).find(({ target }) => target.x === terrain.x && target.y === terrain.y && target.z === terrain.z);
    assert.ok(dig);
    assert.equal(game.previewMove(dig), Outcome.EXCAVATION, "the preview does not reveal the mine");
    assert.ok(game.tryMove(terrain));
    assert.equal(game.isSolid(terrain), false);
    assert.equal(game.solidAt(3, 6, 3), true);
    assert.equal(game.turn, Side.BLACK);
    if (mined) {
      assert.deepEqual(game.pieces.map(piece => piece.id), [rider.id]);
      assert.deepEqual(rider.position, v(3, 6, 4));
      assert.equal(game.mineAt(terrain.x, terrain.y, terrain.z), false);
      assert.ok(game.lastPieceRemovals.some(removal => removal.pieceId === detachedId));
      assert.ok(game.lastFalls.some(fall => fall.pieceId === detachedId && fall.perished && fall.to.z === terrain.z));
    } else {
      assert.equal(game.pieceAt(terrain).id, detachedId);
      assert.equal(game.pieceAt(terrain).promoted, true);
      assert.equal(game.pieceAt(terrain).generalComponents, ORTHOGONAL | PLANE_DIAGONAL | SPACE_DIAGONAL);
      assert.equal(compound.generalComponents, ORTHOGONAL);
      assert.deepEqual(rider.position, v(3, 6, 5));
    }
    assert.ok(game.undo());
    assert.equal(game.pieceAt(v(3, 6, 4)).generalComponents, ORTHOGONAL | SPACE_DIAGONAL);
    assert.equal(game.pieceAt(v(3, 6, 5)).id, rider.id);
    assert.equal(game.isSolid(terrain), true);
    assert.equal(game.mineAt(terrain.x, terrain.y, terrain.z), mined);
    assert.equal(game.nextId, detachedId);
  }
});

test("opening bishop and queen bombardments leave the back rank protected and give Black a vertical reply", () => {
  for (const file of [2, 3, 5]) {
    const game = new TerrariumModel();
    const bomber = game.pieceAt(v(file, 0, 8));
    const protectedPiece = game.pieceAt(v(file, 7, 8));
    const defender = game.pieceAt(v(file, 7, 10));
    game.setPlane(Plane.YZ);
    game.select(bomber.id);
    assert.equal(game.predictOutcome(v(file, 7, 15)), Outcome.SAFE);
    assert.equal(game.tryMove(v(file, 7, 15)), true);
    assert.equal(game.pieceAt(v(file, 7, 8))?.id, protectedPiece.id);
    assert.deepEqual(defender.position, v(file, 7, 9));
    assert.deepEqual(bomber.position, v(file, 7, 10));
    assert.equal(game.surfaceZ(file, 7), 7);

    game.setPlane(Plane.XY);
    game.select(defender.id);
    assert.equal(game.tryMove(v(file, 7, 10)), true);
    assert.ok(!game.pieces.includes(bomber));
    assert.equal(game.pieceAt(v(file, 7, 10))?.id, defender.id);
  }
});

test("the General impact preview predicts craters without disclosing hidden mines", () => {
  const attacker = tacticalPiece(1, Side.WHITE, Kind.ROOK, 2, 3, 12);
  const guard = general(2, Side.BLACK, GeneralComponent.ORTHOGONAL, 3, 3, 6);
  const game = tacticalPosition([attacker, guard], Side.WHITE);
  game.minesweeperEnabled = true;
  for (let z = 0; z <= 5; z++) game.setSolid(3, 3, z, true);
  game.select(attacker.id);
  const target = v(3, 3, 12);
  assert.equal(game.predictOutcome(target), Outcome.CRATER);
  game.mines[game.solidIndex(3, 3, 5)] = 1;
  assert.equal(game.predictOutcome(target), Outcome.CRATER);
  assert.equal(game.lastTerrainChanges.length, 0);
  assert.equal(game.mineAt(3, 3, 5), true);
});

test("an open descent moves a floating General and leaves a long-falling attacker on top", () => {
  const attacker = tacticalPiece(1, Side.WHITE, Kind.QUEEN, 3, 3, 15);
  const guard = general(2, Side.BLACK, GeneralComponent.ORTHOGONAL, 3, 3, 8);
  const game = tacticalPosition([attacker, guard]);
  game.resolveGravity([]);

  assert.deepEqual(guard.position, v(3, 3, 2));
  assert.deepEqual(attacker.position, v(3, 3, 3));
  assert.equal(game.pieces.length, 2);
  assert.equal(game.lastTerrainChanges.length, 0);
});

test("a one-cell drop settles on the General without displacing it", () => {
  const attacker = tacticalPiece(1, Side.WHITE, Kind.QUEEN, 3, 3, 8);
  const guard = general(2, Side.BLACK, GeneralComponent.ORTHOGONAL, 3, 3, 6);
  const game = tacticalPosition([attacker, guard]);
  game.resolveGravity([]);

  assert.deepEqual(guard.position, v(3, 3, 6));
  assert.deepEqual(attacker.position, v(3, 3, 7));
  assert.equal(game.pieces.length, 2);
});

test("a blocked General passes only residual impact to the piece below", () => {
  for (const [fall, expectedSquash] of [[4, false], [5, true]]) {
    const attacker = tacticalPiece(1, Side.WHITE, Kind.QUEEN, 3, 3, 7 + fall);
    const guard = general(2, Side.BLACK, GeneralComponent.ORTHOGONAL, 3, 3, 6);
    const receiver = tacticalPiece(3, Side.BLACK, Kind.BISHOP, 3, 3, 5);
    const game = tacticalPosition([attacker, guard, receiver]);
    for (let z = 0; z <= 4; z++) game.setSolid(3, 3, z, true);
    game.resolveGravity([]);

    assert.equal(game.pieces.includes(receiver), !expectedSquash);
    assert.equal(game.solidAt(3, 3, 4), !expectedSquash);
    assert.equal(game.lastPieceRemovals.some(removal => removal.pieceId === receiver.id), expectedSquash);
    assert.equal(game.pieceAt(v(3, 3, guard.position.z + 1))?.id, attacker.id);
    assert.ok(game.pieces.includes(guard));
  }
});

test("terrain-backed Generals withstand four fall cells whether elementary or compound", () => {
  const { ORTHOGONAL, PLANE_DIAGONAL, SPACE_DIAGONAL } = GeneralComponent;
  for (const mask of [ORTHOGONAL, ORTHOGONAL | PLANE_DIAGONAL | SPACE_DIAGONAL]) {
    for (const [fall, expectedSquash] of [[4, false], [5, true]]) {
      const attacker = tacticalPiece(1, Side.WHITE, Kind.QUEEN, 3, 3, 7 + fall);
      const guard = general(2, Side.BLACK, mask, 3, 3, 6);
      const game = tacticalPosition([attacker, guard]);
      for (let z = 0; z <= 5; z++) game.setSolid(3, 3, z, true);
      game.resolveGravity([]);

      assert.ok(game.pieces.includes(attacker));
      assert.equal(game.pieces.includes(guard), !expectedSquash);
      assert.equal(game.solidAt(3, 3, 5), !expectedSquash);
      assert.equal(game.lastPieceRemovals.some(removal => removal.pieceId === guard.id), expectedSquash);
    }
  }
});

test("two stacked Generals cushion six cells before passing residual impact", () => {
  for (const gap of [0, 1]) {
    for (const [fall, expectedSquash] of [[7, false], [8, true]]) {
      const attacker = tacticalPiece(1, Side.WHITE, Kind.QUEEN, 3, 3, 5 + gap + fall);
      const lowerGuard = general(2, Side.BLACK, GeneralComponent.ORTHOGONAL, 3, 3, 3);
      const upperGuard = general(3, Side.BLACK, GeneralComponent.SPACE_DIAGONAL, 3, 3, 4 + gap);
      const receiver = tacticalPiece(4, Side.BLACK, Kind.BISHOP, 3, 3, 2);
      const game = tacticalPosition([attacker, lowerGuard, upperGuard, receiver]);
      game.setSolid(3, 3, 0, true);
      game.setSolid(3, 3, 1, true);
      game.resolveGravity([]);

      assert.equal(game.pieces.includes(receiver), !expectedSquash);
      assert.equal(game.pieceAt(v(3, 3, lowerGuard.position.z + 1))?.id, upperGuard.id);
      assert.equal(game.pieceAt(v(3, 3, upperGuard.position.z + 1))?.id, attacker.id);
    }
  }
});

test("Generals move as platforms for ordinary pieces and float independently of other movers", () => {
  const guard = general(1, Side.WHITE, GeneralComponent.ORTHOGONAL, 3, 3, 5);
  const rider = tacticalPiece(2, Side.WHITE, Kind.BISHOP, 3, 3, 6);
  const rookBelow = tacticalPiece(3, Side.BLACK, Kind.ROOK, 3, 3, 4);
  const game = tacticalPosition([guard, rider, rookBelow]);
  game.setSolid(3, 3, 3, true);
  game.setSolid(4, 3, 3, true);
  game.select(rookBelow.id);
  assert.equal(game.tryMove(v(4, 3, 4)), true);
  assert.deepEqual(guard.position, v(3, 3, 5));
  assert.deepEqual(rider.position, v(3, 3, 6));

  game.select(guard.id);
  assert.equal(game.tryMove(v(2, 3, 5)), true);
  assert.deepEqual(guard.position, v(2, 3, 5));
  assert.deepEqual(rider.position, v(2, 3, 6));
});

test("a starting pawn has one- and two-square XY moves", () => {
  const game = new TerrariumModel();
  const pawn = game.pieces.find(piece => piece.side === Side.WHITE && piece.kind === Kind.PAWN && piece.position.x === 4);
  game.select(pawn.id);
  assert.deepEqual(game.legalMoves().map(p => [p.x, p.y, p.z]), [[4, 2, 8], [4, 3, 8]]);
});

test("moves switch turns and undo restores the complete position", () => {
  const game = new TerrariumModel();
  const pawn = game.pieces.find(piece => piece.side === Side.WHITE && piece.kind === Kind.PAWN && piece.position.x === 4);
  game.select(pawn.id);
  assert.equal(game.tryMove({ x:4, y:3, z:8 }), true);
  assert.equal(game.turn, Side.BLACK);
  assert.equal(game.pieceAt({ x:4, y:3, z:8 })?.id, pawn.id);
  assert.equal(game.undo(), true);
  assert.equal(game.turn, Side.WHITE);
  assert.equal(game.pieceAt({ x:4, y:1, z:8 })?.id, pawn.id);
});

test("castling remains available when the king's path is not attacked", () => {
  const king=tacticalPiece(1,Side.WHITE,Kind.KING,4,0);king.hasMoved=false;
  const rook=tacticalPiece(2,Side.WHITE,Kind.ROOK,7,0);rook.hasMoved=false;
  const game=tacticalPosition([
    king,rook,tacticalPiece(3,Side.BLACK,Kind.KING,0,7),
  ],Side.WHITE);

  const destination={x:6,y:0,z:0};
  assert.ok(game.legalMoves(king).some(move=>move.x===6&&move.y===0&&move.z===0));
  game.select(king.id);
  assert.equal(game.tryMove(destination),true);
  assert.deepEqual(game.pieceAt(destination)?.id,king.id);
  assert.deepEqual(game.pieceAt({x:5,y:0,z:0})?.id,rook.id);
});

test("castling is disallowed while in check or through an attacked cell", () => {
  const attacks=[
    [Kind.ROOK,4,7,0,"starting cell"],
    [Kind.ROOK,5,7,0,"crossing cell"],
    [Kind.ROOK,6,7,0,"destination cell"],
    [Kind.ROOK,5,0,4,"crossing cell from another movement plane"],
    [Kind.PAWN,4,1,0,"crossing cell attacked by a pawn"],
    [Kind.KNIGHT,3,1,0,"crossing cell attacked by a knight"],
    [Kind.GENERAL,4,1,1,"crossing cell attacked on a space diagonal",GeneralComponent.SPACE_DIAGONAL],
  ];
  for(const [kind,x,y,z,label,components] of attacks){
    const king=tacticalPiece(1,Side.WHITE,Kind.KING,4,0);king.hasMoved=false;
    const rook=tacticalPiece(2,Side.WHITE,Kind.ROOK,7,0);rook.hasMoved=false;
    const attacker = kind === Kind.GENERAL
      ? general(4, Side.BLACK, components, x, y, z)
      : tacticalPiece(4, Side.BLACK, kind, x, y, z);
    const game=tacticalPosition([
      king,rook,tacticalPiece(3,Side.BLACK,Kind.KING,0,7),attacker,
    ],Side.WHITE);
    assert.equal(game.legalMoves(king).some(move=>move.x===6&&move.y===0&&move.z===0),false,label);
  }
});

test("movement plane rotates knight offsets into XZ", () => {
  const game = new TerrariumModel();
  const knight = game.pieces.find(piece => piece.side === Side.WHITE && piece.kind === Kind.KNIGHT && piece.position.x === 1);
  game.setPlane(Plane.XZ);
  const moves = game.legalMoves(knight);
  assert.ok(moves.some(p => p.y === knight.position.y && p.z !== knight.position.z));
  assert.ok(moves.every(p => p.y === knight.position.y));
});

test("a pawn captures diagonally upward and downward on YZ without a wall latch", () => {
  const game = new TerrariumModel(false);
  game.solids = new Uint8Array(BOARD_VOLUME);
  game.pieces = [
    { id:1, side:Side.WHITE, kind:Kind.PAWN, position:{x:3,y:3,z:5}, hasMoved:true },
    { id:2, side:Side.BLACK, kind:Kind.ROOK, position:{x:3,y:4,z:4}, hasMoved:true },
    { id:3, side:Side.BLACK, kind:Kind.BISHOP, position:{x:3,y:4,z:6}, hasMoved:true },
  ];
  game.turn=Side.WHITE; game.plane=Plane.YZ; game.winner=null; game.selectedId=null;
  game.history=[]; game.lastFalls=[];

  const pawn = game.pieces[0];
  assert.equal(game.isWallLatched(pawn.position), false);
  assert.deepEqual(
    game.legalMoves(pawn).filter(move => move.y === 4).map(move => move.z).sort((a,b) => a-b),
    [4, 6],
  );

  for (const [z, capturedId] of [[4, 2], [6, 3]]) {
    const capture = game.cloneForSimulation();
    capture.setPlane(Plane.YZ);
    assert.equal(capture.select(1), true);
    assert.equal(capture.tryMove({x:3,y:4,z}), true);
    assert.equal(capture.pieces.some(piece => piece.id === capturedId), false);
  }

  game.setPlane(Plane.XZ);
  assert.ok(game.legalMoves(pawn).every(move => move.y === pawn.position.y));
});

test("a wall-latched pawn can hop upward and settle back safely", () => {
  const game = new TerrariumModel(false);
  game.solids = new Uint8Array(BOARD_VOLUME);
  game.setSolid(3, 3, 4, true);
  game.setSolid(4, 3, 5, true);
  game.pieces = [
    { id:1, side:Side.WHITE, kind:Kind.PAWN, position:{x:3,y:3,z:5}, hasMoved:true },
  ];
  game.turn=Side.WHITE; game.plane=Plane.XZ; game.winner=null; game.selectedId=null;
  game.history=[]; game.lastFalls=[];

  const hop = {x:3,y:3,z:6};
  assert.ok(game.legalMoves(game.pieces[0]).some(move => move.x===hop.x && move.y===hop.y && move.z===hop.z));
  assert.equal(game.select(1), true);
  assert.equal(game.tryMove(hop), true);
  assert.deepEqual(game.pieces[0].position, {x:3,y:3,z:5});
  assert.ok(game.lastFalls.some(fall => fall.pieceId===1 && fall.from.z===6 && fall.to.z===5));
});

test("XZ and YZ pawn hops do not require a wall latch", () => {
  const pawn=tacticalPiece(1,Side.WHITE,Kind.PAWN,3,3,4);pawn.hasMoved=false;
  const game=tacticalPosition([pawn],Side.WHITE);
  for(const plane of [Plane.XZ,Plane.YZ]){
    game.plane=plane;const moves=game.legalMoves(game.pieces[0]);
    assert.ok(moves.some(move=>move.x===3&&move.y===3&&move.z===5));
    assert.ok(moves.some(move=>move.x===3&&move.y===3&&move.z===6));
  }
  game.pieces[0].hasMoved=true;game.plane=Plane.XZ;
  const movedPawnMoves=game.legalMoves(game.pieces[0]);
  assert.ok(movedPawnMoves.some(move=>move.z===5));
  assert.equal(movedPawnMoves.some(move=>move.z===6),false);
});

test("straight-up movers carry pieces occupying their upward destinations", () => {
  for(const kind of [Kind.PAWN,Kind.KING,Kind.ROOK,Kind.QUEEN]){
    const base=tacticalPiece(1,Side.WHITE,kind,3,3,4);base.hasMoved=false;
    const game=tacticalPosition([
      base,
      tacticalPiece(2,Side.WHITE,Kind.KNIGHT,3,3,5),
      tacticalPiece(3,Side.BLACK,Kind.BISHOP,3,3,6),
    ],Side.WHITE);
    game.setSolid(3,3,3,true);game.plane=Plane.XZ;
    const oneUp={x:3,y:3,z:5};
    assert.ok(game.legalMoves(base).some(move=>move.x===oneUp.x&&move.y===oneUp.y&&move.z===oneUp.z),`${kind} should move upward through its carried tower`);
    if(kind!==Kind.KING)assert.ok(game.legalMoves(base).some(move=>move.x===3&&move.y===3&&move.z===6),`${kind} should retain its two-cell upward option`);
    game.select(base.id);assert.equal(game.tryMove(oneUp),true);
    assert.deepEqual(game.pieces.map(piece=>piece.id).sort((a,b)=>a-b),[1,2,3],`${kind} must not capture a carried member`);
    for(const pieceId of [2,3])assert.ok(game.lastFalls.some(fall=>fall.pieceId===pieceId&&fall.startsWithMove&&fall.to.z-fall.from.z===1),`${kind} should translate every carried member`);
  }
});

test("Kings, Rooks, and Queens capture an enemy directly above instead of carrying it", () => {
  for(const kind of [Kind.KING,Kind.ROOK,Kind.QUEEN]){
    const base=tacticalPiece(1,Side.WHITE,kind,3,3,4);base.hasMoved=false;
    const game=tacticalPosition([
      base,
      tacticalPiece(2,Side.BLACK,Kind.KNIGHT,3,3,5),
      tacticalPiece(3,Side.WHITE,Kind.BISHOP,3,3,6),
    ],Side.WHITE);
    game.setSolid(3,3,3,true);game.plane=Plane.XZ;
    const target={x:3,y:3,z:5};
    assert.ok(game.legalMoves(base).some(move=>move.x===target.x&&move.y===target.y&&move.z===target.z));
    game.select(base.id);assert.equal(game.tryMove(target),true);
    assert.equal(game.pieces.some(piece=>piece.id===2),false,`${kind} should capture the enemy directly above it`);
  }
});

test("a Pawn shifts an enemy directly above as cargo instead of capturing it", () => {
  const pawn=tacticalPiece(1,Side.WHITE,Kind.PAWN,3,3,4);pawn.hasMoved=false;
  const game=tacticalPosition([
    pawn,
    tacticalPiece(2,Side.BLACK,Kind.KNIGHT,3,3,5),
    tacticalPiece(3,Side.WHITE,Kind.BISHOP,3,3,6),
  ],Side.WHITE);
  game.setSolid(3,3,3,true);game.plane=Plane.XZ;
  const target={x:3,y:3,z:5};
  assert.ok(game.legalMoves(pawn).some(move=>move.x===target.x&&move.y===target.y&&move.z===target.z));
  game.select(pawn.id);
  assert.equal(game.capturablePiece({target}), null);
  assert.equal(game.tryMove(target),true);
  assert.equal(game.pieces.some(piece=>piece.id===2),true);
  assert.ok(game.lastFalls.some(fall=>fall.pieceId===2&&fall.startsWithMove&&fall.to.z===6));
});

test("capture targeting resolves an en passant victim at its actual cell", () => {
  const white = tacticalPiece(1, Side.WHITE, Kind.PAWN, 3, 4);
  const black = tacticalPiece(2, Side.BLACK, Kind.PAWN, 4, 6);
  black.hasMoved = false;
  const game = tacticalPosition([white,black]);
  game.select(black.id);
  assert.ok(game.tryMove(v(4,4,0)));
  game.select(white.id);
  const capture = game.visibleMoves().find(({target})=>target.x===4&&target.y===5&&target.z===0);
  assert.ok(capture);
  assert.equal(game.pieceAt(capture.target), null);
  assert.equal(game.capturablePiece(capture), black);
  assert.ok(game.tryMove(capture.target));
  assert.equal(game.pieces.includes(black), false);
});

test("moving the bottom piece carries its contiguous tower", () => {
  const game = new TerrariumModel(false);
  game.solids = new Uint8Array(BOARD_VOLUME);
  game.setSolid(3, 1, 4, true);
  game.pieces = [
    { id:1, side:Side.WHITE, kind:Kind.ROOK, position:{x:1,y:1,z:5}, hasMoved:true },
    { id:2, side:Side.WHITE, kind:Kind.KNIGHT, position:{x:1,y:1,z:6}, hasMoved:true },
    { id:3, side:Side.BLACK, kind:Kind.BISHOP, position:{x:1,y:1,z:7}, hasMoved:true },
  ];
  game.turn=Side.WHITE; game.plane=Plane.XY; game.winner=null; game.selectedId=null;
  game.history=[]; game.lastFalls=[];

  assert.equal(game.select(1), true);
  assert.equal(game.tryMove({x:3,y:1,z:5}), true);
  assert.deepEqual(
    game.pieces.sort((a,b) => a.position.z-b.position.z).map(piece => piece.position),
    [{x:3,y:1,z:5}, {x:3,y:1,z:6}, {x:3,y:1,z:7}],
  );
});

test("a tower base can capture beneath another tower and knocks off blocked members", () => {
  const game = new TerrariumModel(false);
  game.solids = new Uint8Array(BOARD_VOLUME);
  game.pieces = [
    { id:1, side:Side.WHITE, kind:Kind.ROOK, position:{x:0,y:0,z:0}, hasMoved:true },
    // Obstruction is compared with the carried member, not the moving base.
    { id:2, side:Side.BLACK, kind:Kind.PAWN, position:{x:0,y:0,z:1}, hasMoved:true },
    { id:3, side:Side.WHITE, kind:Kind.BISHOP, position:{x:0,y:0,z:2}, hasMoved:true },
    { id:4, side:Side.BLACK, kind:Kind.KNIGHT, position:{x:3,y:0,z:0}, hasMoved:true },
    { id:5, side:Side.BLACK, kind:Kind.QUEEN, position:{x:3,y:0,z:1}, hasMoved:true },
    { id:6, side:Side.WHITE, kind:Kind.KING, position:{x:7,y:0,z:0}, hasMoved:true },
    { id:7, side:Side.BLACK, kind:Kind.KING, position:{x:7,y:7,z:0}, hasMoved:true },
  ];
  game.turn=Side.WHITE; game.plane=Plane.XY; game.winner=null; game.selectedId=null;
  game.enPassantPawnId=null; game.enPassantTarget=null; game.pendingPromotionPieceId=null;
  game.nextId=8; game.history=[]; game.lastFalls=[]; game.message="";

  const target = {x:3,y:0,z:0};
  assert.ok(game.legalMoves(game.pieces[0]).some(move =>
    move.x===target.x && move.y===target.y && move.z===target.z));
  assert.equal(game.select(1), true);
  assert.equal(game.tryMove(target), true);

  assert.equal(game.pieces.some(piece => piece.id===4), false, "captured base survives");
  assert.deepEqual(game.pieces.find(piece => piece.id===1)?.position, target);
  assert.deepEqual(game.pieces.find(piece => piece.id===5)?.position, {x:3,y:0,z:1});
  assert.deepEqual(game.pieces.find(piece => piece.id===2)?.position, {x:2,y:0,z:0});
  assert.deepEqual(game.pieces.find(piece => piece.id===3)?.position, {x:2,y:0,z:1});
  assert.match(game.message, /obstruction knocked 2 tower piece/i);
});

test("a carried piece captures an opposing piece above the captured tower base", () => {
  const game = tacticalPosition([
    tacticalPiece(1, Side.WHITE, Kind.ROOK, 0, 0),
    tacticalPiece(2, Side.WHITE, Kind.PAWN, 0, 0, 1),
    tacticalPiece(3, Side.BLACK, Kind.KNIGHT, 3, 0),
    tacticalPiece(4, Side.BLACK, Kind.QUEEN, 3, 0, 1),
    tacticalPiece(5, Side.WHITE, Kind.KING, 7, 0),
    tacticalPiece(6, Side.BLACK, Kind.KING, 7, 7),
  ], Side.WHITE);

  const target = {x:3,y:0,z:0};
  assert.ok(game.legalMoves(game.pieces[0]).some(move =>
    move.x===target.x && move.y===target.y && move.z===target.z));
  game.select(1);
  assert.equal(game.tryMove(target), true);

  assert.equal(game.pieces.some(piece => piece.id===3 || piece.id===4), false);
  assert.deepEqual(game.pieces.find(piece => piece.id===1)?.position, target);
  assert.deepEqual(game.pieces.find(piece => piece.id===2)?.position, {x:3,y:0,z:1});
  assert.match(game.message, /Carried White Pawn captured Black Queen/);
});

test("capturing the king ends the game", () => {
  const game = new TerrariumModel(false);
  game.solids = new Uint8Array(BOARD_VOLUME);
  game.pieces = [
    { id:1, side:Side.WHITE, kind:Kind.ROOK, position:{x:0,y:0,z:0}, hasMoved:false },
    { id:2, side:Side.WHITE, kind:Kind.KING, position:{x:7,y:0,z:0}, hasMoved:false },
    { id:3, side:Side.BLACK, kind:Kind.KING, position:{x:0,y:4,z:0}, hasMoved:false },
  ];
  game.turn=Side.WHITE; game.plane=Plane.XY; game.winner=null; game.selectedId=null; game.history=[]; game.lastFalls=[];
  game.select(1);
  assert.equal(game.tryMove({x:0,y:4,z:0}), true);
  assert.equal(game.winner, Side.WHITE);
});

test("bot checks every opponent reply for mate even when evaluation is sampled", () => {
  const game = new TerrariumModel(false);
  game.solids = new Uint8Array(BOARD_VOLUME);
  game.pieces = [
    { id:1, side:Side.WHITE, kind:Kind.ROOK, position:{x:0,y:0,z:0}, hasMoved:false },
    { id:2, side:Side.WHITE, kind:Kind.KING, position:{x:7,y:7,z:0}, hasMoved:false },
    { id:3, side:Side.WHITE, kind:Kind.QUEEN, position:{x:7,y:1,z:0}, hasMoved:false },
    { id:4, side:Side.BLACK, kind:Kind.KING, position:{x:0,y:4,z:0}, hasMoved:false },
    { id:5, side:Side.BLACK, kind:Kind.QUEEN, position:{x:6,y:1,z:0}, hasMoved:false },
  ];
  game.turn=Side.BLACK; game.plane=Plane.XY; game.winner=null; game.selectedId=null;
  game.enPassantPawnId=null; game.enPassantTarget=null; game.pendingPromotionPieceId=null;
  game.nextId=6; game.history=[]; game.lastFalls=[]; game.message="";

  const move = chooseBotMove(game, 1);
  assert.ok(move);

  const after = game.cloneForSimulation();
  after.setPlane(move.plane);
  assert.equal(after.select(move.pieceId), true);
  assert.equal(after.tryMove(move.target), true);

  for (const plane of Object.values(Plane)) {
    after.setPlane(plane);
    for (const piece of after.pieces.filter(piece => piece.side === Side.WHITE)) {
      for (const target of after.legalMoves(piece)) {
        const reply = after.cloneForSimulation();
        reply.setPlane(plane);
        reply.select(piece.id);
        reply.tryMove(target);
        assert.notEqual(reply.winner, Side.WHITE, "bot allowed an opponent mate in one");
      }
    }
  }
});

test("bot preserves a threatened queen instead of accepting an unfavorable trade", () => {
  const game = tacticalPosition([
    tacticalPiece(1, Side.BLACK, Kind.KING, 7, 7),
    tacticalPiece(2, Side.WHITE, Kind.KING, 7, 0),
    tacticalPiece(3, Side.BLACK, Kind.QUEEN, 3, 3),
    tacticalPiece(4, Side.WHITE, Kind.ROOK, 2, 0),
    tacticalPiece(5, Side.WHITE, Kind.PAWN, 2, 2),
  ]);

  // The pawn attacks the queen and is protected by the rook. Direct captures
  // must be checked even with the smallest browser reply-sampling budget.
  const move = chooseBotMove(game, 1);
  assert.equal(move?.pieceId, 3);
  assert.notDeepEqual(move?.target, { x:2, y:2, z:0 });
});

test("bot move selection supports White for Bot vs Bot mode", () => {
  const game = tacticalPosition([
    tacticalPiece(1, Side.WHITE, Kind.KING, 7, 0),
    tacticalPiece(2, Side.BLACK, Kind.KING, 7, 7),
    tacticalPiece(3, Side.WHITE, Kind.ROOK, 0, 0),
    tacticalPiece(4, Side.BLACK, Kind.PAWN, 0, 3),
  ], Side.WHITE);

  assert.ok(chooseBotMove(game, 4));
});

function playBotTurn(game) {
  const move = chooseBotMove(game, 1);
  assert.ok(move);
  game.setPlane(move.plane);
  assert.ok(game.select(move.pieceId));
  assert.ok(game.tryMove(move.target, move.split));
  if (game.pendingPromotionPieceId != null) assert.ok(game.promote(Kind.QUEEN));
  return move;
}

test("two bare kings start a 100-turn promotion clock after the last capture", () => {
  const game = tacticalPosition([
    tacticalPiece(1, Side.WHITE, Kind.KING, 1, 1),
    tacticalPiece(2, Side.BLACK, Kind.KING, 6, 6),
    tacticalPiece(3, Side.WHITE, Kind.QUEEN, 5, 6),
  ]);
  assert.equal(game.isGameOver, false);
  assert.deepEqual(playBotTurn(game).target, v(5, 6, 0));
  assert.equal(game.winner, null);
  assert.equal(game.isDraw, false);
  assert.equal(game.kingTurnsRemaining, 100);
  assert.equal(game.cloneForSimulation().kingTurnsRemaining, 100);

  game.setPlane(Plane.XY);
  assert.ok(game.select(1));
  assert.ok(game.tryMove(v(2, 1, 0)));
  assert.equal(game.kingTurnsRemaining, 99);
  assert.ok(game.undo());
  assert.equal(game.kingTurnsRemaining, 100);

  game.kingTurnsRemaining = 1;
  game.setPlane(Plane.XY);
  assert.ok(game.select(1));
  assert.ok(game.tryMove(v(2, 1, 0)));
  assert.equal(game.drawReason, "50-move limit");
  assert.ok(game.isDraw && game.isGameOver);
  assert.match(game.message, /50-move limit/i);
  assert.equal(chooseBotMove(game), null);
  assert.equal(game.select(2), false);
  assert.deepEqual(game.legalMoves(game.pieces[0]), []);
  assert.ok(game.undo());
  assert.equal(game.kingTurnsRemaining, 1);
  assert.ok(game.undo());
  assert.equal(game.kingTurnsRemaining, null);
  assert.equal(game.pieces.length, 3);
  assert.equal(game.pieceAt(v(5, 6, 0)).kind, Kind.QUEEN);
});

test("bot combines capture with pawn promotion and leaves the live board untouched during search", () => {
  const game = tacticalPosition([
    tacticalPiece(1, Side.WHITE, Kind.KING, 2, 4),
    tacticalPiece(2, Side.BLACK, Kind.KING, 7, 7),
    tacticalPiece(3, Side.BLACK, Kind.PAWN, 3, 1),
    tacticalPiece(4, Side.WHITE, Kind.ROOK, 4, 0),
  ]);
  game.setPlane(Plane.YZ);
  game.select(2);
  const before = structuredClone(game);
  assert.deepEqual(chooseBotMove(game, 1)?.target, v(4, 0, 0));
  assert.deepEqual(structuredClone(game), before);
  playBotTurn(game);
  const queen = game.pieceAt(v(4, 0, 0));
  assert.equal(queen.kind, Kind.QUEEN);
  assert.ok(queen.pawnOrigin && !queen.promoted);
  assert.equal(game.turn, Side.WHITE);
});

test("bot advances a General, awakens a knight, and brings a pawn-origin queen back home", () => {
  for (const piece of [
    general(3, Side.BLACK, GeneralComponent.ORTHOGONAL, 2, 1, 2),
    tacticalPiece(3, Side.BLACK, Kind.KNIGHT, 4, 2),
    { ...tacticalPiece(3, Side.BLACK, Kind.QUEEN, 3, 5), pawnOrigin: true },
  ]) {
    const game = tacticalPosition([
      tacticalPiece(1, Side.WHITE, Kind.KING, 7, 7),
      tacticalPiece(2, Side.BLACK, Kind.KING, 0, 2),
      piece, tacticalPiece(4, Side.WHITE, Kind.PAWN, 0, 4),
    ]);
    assert.equal(playBotTurn(game).pieceId, piece.id);
    assert.equal(piece.position.y, piece.pawnOrigin ? 7 : 0);
    assert.ok(piece.promoted);
  }
});

test("rook and bishop set up unavoidable kills including king hops that land back in place", () => {
  for (const kind of [Kind.ROOK, Kind.BISHOP]) {
    const game = tacticalPosition([
      tacticalPiece(1, Side.WHITE, Kind.KING, 0, 0),
      tacticalPiece(2, Side.BLACK, Kind.KING, 2, kind === Kind.ROOK ? 1 : 0),
      tacticalPiece(3, Side.BLACK, kind, kind === Kind.ROOK ? 4 : 3, 4),
    ]);
    playBotTurn(game);
    assert.equal(game.isGameOver, false);
    assert.ok(game.select(1));
    const replies = game.visibleMoves();
    assert.ok(replies.some(move => move.target.z === 1 && !move.target.x && !move.target.y));
    for (const { plane, target } of replies) {
      const next = game.cloneForSimulation();
      next.setPlane(plane);
      assert.ok(next.tryMove(target));
      playBotTurn(next);
      assert.equal(next.winner, Side.BLACK, `${kind} allowed an escape to ${JSON.stringify(target)}`);
    }
  }
});

test("queen converts against a mobile central king on a surface with a crater", () => {
  const game = new TerrariumModel();
  game.turn = Side.BLACK;
  game.pieces = [
    tacticalPiece(1, Side.WHITE, Kind.KING, 4, 3, 8),
    tacticalPiece(2, Side.BLACK, Kind.KING, 7, 7, 8),
    tacticalPiece(3, Side.BLACK, Kind.QUEEN, 0, 6, 8),
  ];
  game.setSolid(1, 3, 7, false);
  for (let ply = 0; ply < 30 && !game.isGameOver; ply++) playBotTurn(game);
  assert.equal(game.winner, Side.BLACK);
});

test("White converts with a rook from the opposite corner and a distant passed pawn", () => {
  for (const kind of [Kind.ROOK, Kind.PAWN]) {
    const game = tacticalPosition([
      tacticalPiece(1, Side.BLACK, Kind.KING, 4, 4),
      tacticalPiece(2, Side.WHITE, Kind.KING, kind === Kind.ROOK ? 0 : 6, kind === Kind.ROOK ? 7 : 0),
      tacticalPiece(3, Side.WHITE, kind, kind === Kind.ROOK ? 7 : 0, kind === Kind.ROOK ? 0 : 1),
    ], Side.WHITE);
    for (let ply = 0; ply < 50 && !game.isGameOver; ply++) playBotTurn(game);
    assert.equal(game.winner, Side.WHITE, kind);
  }
});

test("unpromoted kings can promote, both promotions draw immediately, and a promoted king mates", () => {
  const promotion = tacticalPosition([
    tacticalPiece(1, Side.WHITE, Kind.KING, 0, 6),
    tacticalPiece(2, Side.BLACK, Kind.KING, 7, 1),
  ], Side.WHITE);
  promotion.select(1);
  assert.ok(promotion.tryMove(v(0, 7, 0)));
  assert.equal(promotion.pieceAt(v(0, 7, 0)).promoted, true);
  assert.equal(promotion.kingTurnsRemaining, 100);
  assert.equal(promotion.isDraw, false);

  const bothPromoted = tacticalPosition([
    { ...tacticalPiece(1, Side.WHITE, Kind.KING, 2, 0), promoted: true },
    tacticalPiece(2, Side.BLACK, Kind.KING, 3, 1),
  ]);
  assert.ok(bothPromoted.select(2));
  assert.ok(bothPromoted.tryMove(v(3, 0, 0)));
  assert.equal(bothPromoted.pieceAt(v(3, 0, 0)).promoted, true);
  assert.equal(bothPromoted.drawReason, "Insufficient mating material");
  assert.equal(bothPromoted.isGameOver, true);
  assert.equal(bothPromoted.winner, null);

  const mate = new TerrariumModel();
  mate.pieces = [
    tacticalPiece(1, Side.WHITE, Kind.KING, 0, 0, 8),
    tacticalPiece(2, Side.BLACK, Kind.KING, 2, 1, 8),
  ];
  mate.turn = Side.BLACK;
  mate.setSolid(1, 1, 7, false);
  assert.ok(mate.select(2));
  assert.ok(mate.tryMove(v(2, 0, 8)));
  assert.equal(mate.pieceAt(v(2, 0, 8)).promoted, true);
  assert.equal(mate.turn, Side.WHITE);
  mate.setPlane(Plane.XZ);
  assert.ok(mate.select(1));
  assert.ok(mate.tryMove(v(0, 0, 9)));
  assert.equal(mate.turn, Side.BLACK);
  assert.equal(playBotTurn(mate).pieceId, 2);
  assert.equal(mate.winner, Side.BLACK);
  assert.match(mate.message, /checkmated/i);

  const stalemate = new TerrariumModel();
  stalemate.pieces = [
    tacticalPiece(1, Side.WHITE, Kind.KING, 0, 0, 8),
    tacticalPiece(2, Side.BLACK, Kind.KING, 2, 1, 8),
  ];
  stalemate.turn = Side.BLACK;
  stalemate.setSolid(1, 1, 7, false);
  assert.ok(stalemate.select(2));
  assert.ok(stalemate.tryMove(v(1, 1, 8)));
  assert.equal(stalemate.drawReason, "Stalemate");
});

test("one promoted king starts a fresh 100-turn mate clock", () => {
  const game = tacticalPosition([
    tacticalPiece(1, Side.WHITE, Kind.KING, 0, 6),
    tacticalPiece(2, Side.BLACK, Kind.KING, 7, 7),
  ], Side.WHITE);
  assert.equal(game.kingTurnsRemaining, 100);
  game.select(1);
  assert.ok(game.tryMove(v(0, 7, 0)));
  assert.equal(game.pieceAt(v(0, 7, 0)).promoted, true);
  assert.equal(game.kingTurnsRemaining, 100, "promotion starts a fresh mate clock");

  game.select(2);
  assert.ok(game.tryMove(v(6, 7, 0)));
  assert.equal(game.kingTurnsRemaining, 99);
  assert.ok(game.undo());
  assert.equal(game.kingTurnsRemaining, 100);

  game.kingTurnsRemaining = 1;
  game.select(2);
  assert.ok(game.tryMove(v(6, 7, 0)));
  assert.equal(game.drawReason, "50-move limit");
  assert.ok(game.isGameOver);
  assert.ok(game.undo());
  assert.equal(game.kingTurnsRemaining, 1);
});

test("a knight can trap a bare king next to a deep pit", () => {
  const game = new TerrariumModel();
  game.pieces = [
    tacticalPiece(1, Side.WHITE, Kind.KING, 0, 0, 8),
    tacticalPiece(2, Side.BLACK, Kind.KING, 2, 0, 8),
    tacticalPiece(3, Side.BLACK, Kind.KNIGHT, 1, 2, 8),
  ];
  for (let z = 2; z < 8; z++) game.setSolid(0, 1, z, false);
  assert.ok(game.select(1));
  for (const { plane, target } of game.visibleMoves()) {
    const next = game.cloneForSimulation();
    next.setPlane(plane);
    assert.ok(next.tryMove(target));
    if (!next.isGameOver) playBotTurn(next);
    assert.equal(next.winner, Side.BLACK);
  }
});

test("bot search receives confirmed mines but never the hidden minefield", () => {
  const game = new TerrariumModel(false);
  game.solids = new Uint8Array(BOARD_VOLUME);
  game.mines = new Uint8Array(BOARD_VOLUME);
  game.botMineFlags = new Set(["1,1,0"]);
  game.botSafeMarks = new Set();
  game.setSolid(1, 1, 0, true);
  game.setSolid(2, 2, 0, true);
  game.mines[game.solidIndex(1, 1, 0)] = 1;
  game.mines[game.solidIndex(2, 2, 0)] = 1;

  const visible = game.cloneForBotSearch();
  assert.equal(visible.mineAt(1, 1, 0), true, "confirmed flag is retained");
  assert.equal(visible.mineAt(2, 2, 0), false, "unobserved mine is stripped");
});

test("bot deduces markers from overlapping integer scans and visible clues", () => {
  const scouted = new TerrariumModel(false);
  scouted.solids = new Uint8Array(BOARD_VOLUME);
  scouted.mines = new Uint8Array(BOARD_VOLUME);
  scouted.revealedClues = new Set();scouted.botSafeMarks = new Set();scouted.botMineFlags = new Set();
  scouted.cavernProtected = new Set();scouted.disturbedTerrain = new Set();
  scouted.minesweeperEnabled = true;scouted.turn = Side.WHITE;scouted.plane = Plane.XY;scouted.winner = null;scouted.selectedId = null;
  scouted.pieces = [
    tacticalPiece(1, Side.WHITE, Kind.ROOK, 3, 3, 1),
    tacticalPiece(2, Side.WHITE, Kind.ROOK, 5, 3, 1),
  ];
  scouted.setSolid(4, 3, 1, true);scouted.setSolid(3, 3, 2, true);
  scouted.mines[scouted.solidIndex(4, 3, 1)] = 1;
  prepareBotTurn(scouted);
  assert.equal(scouted.revealedClues.size,0,"integer scouting must not reveal specific cells");
  assert.equal(scouted.scanObservations.length,2);
  assert.ok(scouted.scanObservations.every(observation=>Number.isInteger(observation.mineCount)));
  assert.equal(scouted.botMineFlags.has("4,3,1"), true, "overlapping totals prove the mine location");
  assert.equal(scouted.botSafeMarks.has("3,3,2"), true, "overlapping totals prove the clear location");

  const deduced = new TerrariumModel(false);
  deduced.solids = new Uint8Array(BOARD_VOLUME);deduced.mines = new Uint8Array(BOARD_VOLUME);
  deduced.revealedClues = new Set(["0,0,0"]);deduced.botSafeMarks = new Set();deduced.botMineFlags = new Set();
  deduced.cavernProtected = new Set();deduced.disturbedTerrain = new Set();
  deduced.minesweeperEnabled = true;deduced.turn = Side.BLACK;deduced.plane = Plane.XY;deduced.winner = null;deduced.selectedId = null;deduced.pieces = [];
  deduced.setSolid(1, 1, 0, true);deduced.mines[deduced.solidIndex(1, 1, 0)] = 1;
  prepareBotTurn(deduced);
  assert.equal(deduced.botMineFlags.has("1,1,0"), true, "a one-cell clue constraint is solved by deduction");
});

test("the Minesweeper addon is opt-in and builds a safe-top clue field", () => {
  const game = new TerrariumModel();
  assert.equal(game.minesweeperEnabled, false);
  assert.equal(game.mines.some(Boolean), false);
  assert.equal(game.revealedClues.size, 0);

  game.setMinesweeperEnabled(true);
  assert.equal(game.minesweeperEnabled, true);
  assert.ok(game.mines.some(Boolean));
  assert.equal(game.mines.reduce((total,mine)=>total+mine,0),Math.round(8*8*7*.2),
    "density must use only the 448 cells below the safe top layer");
  for (let x=0;x<8;x++) for (let y=0;y<8;y++) {
    assert.equal(game.mineAt(x,y,7), false, "top terrain layer must be mine-free");
    assert.equal(game.solidAt(x,y,7), true, "caverns must not breach the starting surface");
  }
  assert.ok([...game.revealedClues].some(cell => cell.startsWith("-1,")), "outer clue shell is revealed");
  assert.ok(game.revealedClues.has("3,3,24"), "the clue shell extends past the new ceiling");
  assert.ok(!game.revealedClues.has("3,3,16"), "the former ceiling is regular air");
  assert.equal(game.clueAt(v(3, 3, 24)), 0);
  assert.equal(game.clueAt(v(3, 3, 25)), null);
  let carved=0;for(let x=0;x<8;x++)for(let y=0;y<8;y++)for(let z=0;z<7;z++)if(!game.solidAt(x,y,z))carved++;
  assert.ok(carved>0, "zero regions carve pregame caverns");
  assert.equal(game.resolveTerrainGravity([]),false,"pregame cavern ceilings stay stable until nearby disturbance");
});

test("minefield generation randomizes resets and still accepts a reproducible seed", () => {
  const game=new TerrariumModel();game.setMinesweeperEnabled(true,12345);
  const seeded=[...game.mines];game.reset(54321);
  assert.notDeepEqual([...game.mines],seeded);
  game.reset(12345);assert.deepEqual([...game.mines],seeded);
  game.reset();const randomField=[...game.mines];game.reset();
  assert.notDeepEqual([...game.mines],randomField);
});

test("safe and mine cell markers are mutually exclusive, free, and informational only", () => {
  const game=new TerrariumModel();game.setMinesweeperEnabled(true,12345);
  let cell=null;for(let x=0;x<8&&!cell;x++)for(let y=0;y<8&&!cell;y++)for(let z=0;z<8;z++)if(game.solidAt(x,y,z)&&!game.pieceAt({x,y,z})){cell={x,y,z};break}
  assert.ok(cell);
  const terrain=[...game.solids],mines=[...game.mines],turn=game.turn;
  assert.equal(game.toggleCellMark(cell,false),true);assert.equal(game.safeMarks.has(`${cell.x},${cell.y},${cell.z}`),true);
  assert.equal(game.toggleCellMark(cell,true),true);assert.equal(game.safeMarks.size,0);assert.equal(game.mineFlags.has(`${cell.x},${cell.y},${cell.z}`),true);
  assert.equal(game.toggleCellMark(cell,true),true);assert.equal(game.mineFlags.size,0);
  assert.deepEqual([...game.solids],terrain);assert.deepEqual([...game.mines],mines);assert.equal(game.turn,turn);
  assert.equal(game.toggleCellMark(game.pieces[0].position,false),false,"occupied cells cannot be annotated");
  game.reset(12345);assert.equal(game.safeMarks.size,0);assert.equal(game.mineFlags.size,0);
});

test("promoted movement is true 3D and independent of movement plane", () => {
  const game = tacticalPosition([
    {...tacticalPiece(1, Side.WHITE, Kind.BISHOP, 3, 3, 3), promoted:true},
    tacticalPiece(2, Side.WHITE, Kind.KING, 7, 0),
    tacticalPiece(3, Side.BLACK, Kind.KING, 7, 7),
  ], Side.WHITE);
  const destination={x:4,y:4,z:4};
  for (const plane of Object.values(Plane)) {
    game.setPlane(plane);
    assert.ok(game.legalMoves(game.pieces[0]).some(move =>
      move.x===destination.x&&move.y===destination.y&&move.z===destination.z));
  }
  game.pieces[0].promoted=false;
  game.setPlane(Plane.XY);
  assert.equal(game.legalMoves(game.pieces[0]).some(move => move.z!==3), false);
});

test("Trishop is a pawn-only underpromotion with (1,1,1) sliding", () => {
  const game = tacticalPosition([
    tacticalPiece(1, Side.WHITE, Kind.PAWN, 2, 7),
    tacticalPiece(2, Side.WHITE, Kind.KING, 7, 0),
    tacticalPiece(3, Side.BLACK, Kind.KING, 7, 7),
  ], Side.WHITE);
  game.pendingPromotionPieceId=1;
  assert.equal(game.promote(Kind.TRISHOP), true);
  assert.equal(game.pieces[0].promoted, false);
  assert.equal(game.pieces[0].pawnOrigin, true);
  assert.equal(game.pieces[0].kind, Kind.TRISHOP);
  assert.ok(game.legalMoves(game.pieces[0]).some(move => move.x===3&&move.y===6&&move.z===1));
});

test("a pawn-origin piece unlocks upgraded movement only after returning home", () => {
  const game=tacticalPosition([
    tacticalPiece(1,Side.WHITE,Kind.PAWN,2,7),
    tacticalPiece(2,Side.WHITE,Kind.KING,7,0),
    tacticalPiece(3,Side.BLACK,Kind.KING,7,7),
  ],Side.WHITE);
  game.pendingPromotionPieceId=1;
  assert.equal(game.promote(Kind.ROOK),true);
  const rook=game.pieces[0];game.plane=Plane.XY;
  assert.equal(rook.promoted,false);
  assert.equal(game.legalMoves(rook).some(move=>move.x===3&&move.y===6&&move.z===1),false);

  game.turn=Side.WHITE;assert.equal(game.select(rook.id),true);
  assert.equal(game.tryMove({x:2,y:0,z:0}),true);
  assert.equal(rook.promoted,true);
  assert.ok(game.legalMoves(rook).some(move=>move.x===3&&move.y===1&&move.z===1));
  assert.match(game.message,/returned home and awakened/);
});

test("scouting returns one integer for a plane-agnostic range-one pattern", () => {
  const game = new TerrariumModel(); game.setMinesweeperEnabled(true);
  const rook=game.pieces.find(piece=>piece.side===Side.WHITE&&piece.kind===Kind.ROOK);
  game.select(rook.id); const before=game.revealedClues.size;
  const rookResult=game.scout("orthogonal");
  assert.equal(Number.isInteger(rookResult),true);
  assert.equal(game.turn, Side.WHITE);
  assert.equal(game.selectedId, rook.id);
  assert.equal(game.revealedClues.size,before,"scouting must not reveal cell-specific clues");
  const rookObservation=game.scanObservations.at(-1);
  assert.equal(rookObservation.mineCount,rookResult);
  assert.equal(rookObservation.cells.includes("0,0,9"),true,"one scan includes the XZ/YZ vertical axis");
  assert.equal(rookObservation.cells.includes("2,0,8"),false,"a Rook scan must not extend to range two");
  const queen=game.pieces.find(piece=>piece.side===Side.WHITE&&piece.kind===Kind.QUEEN);
  game.select(queen.id);game.setPlane(Plane.XY);
  assert.equal(Number.isInteger(game.scout("plane-diagonal")),true);
  const bishopObservation=game.scanObservations.at(-1);
  assert.equal(bishopObservation.cells.includes("4,0,9"),true,"one Bishop-pattern scan includes XZ diagonals");
  assert.equal(bishopObservation.cells.includes("3,1,9"),true,"one Bishop-pattern scan includes YZ diagonals");
  const pawn=game.pieces.find(piece=>piece.side===Side.WHITE&&piece.kind===Kind.PAWN);
  const knight=game.pieces.find(piece=>piece.side===Side.WHITE&&piece.kind===Kind.KNIGHT);
  assert.deepEqual(game.scoutPatterns(pawn),[]);
  assert.deepEqual(game.scoutPatterns(knight),[]);
  assert.deepEqual(game.scoutPatterns({kind:Kind.TRISHOP,promoted:false}),["space-diagonal"]);
  assert.match(game.message,/Scouting is free/);
});

test("excavating a mine blasts pieces in 3x3x3 without collateral terrain damage", () => {
  const game=tacticalPosition([
    tacticalPiece(1,Side.WHITE,Kind.ROOK,3,3,4),
    tacticalPiece(2,Side.BLACK,Kind.KNIGHT,4,4,3),
    tacticalPiece(3,Side.BLACK,Kind.KING,7,7),
  ],Side.WHITE);
  game.minesweeperEnabled=true;game.mines=new Uint8Array(BOARD_VOLUME);game.revealedClues=new Set();
  game.setSolid(3,3,3,true);game.setSolid(2,3,3,true);game.mines[game.solidIndex(3,3,3)]=1;
  const events=[];game.removeTerrain({x:3,y:3,z:3},events);
  assert.equal(game.pieces.some(piece=>piece.id===1||piece.id===2),false);
  assert.equal(game.solidAt(2,3,3),true,"blast must not remove neighboring terrain");
  assert.equal(game.mineAt(3,3,3),false);
  assert.match(events.join(" "),/Mine detonated/);
});

test("a falling projectile is destroyed at a mine contact and cannot continue", () => {
  const game=tacticalPosition([tacticalPiece(1,Side.WHITE,Kind.ROOK,3,3,10)],Side.WHITE);
  game.minesweeperEnabled=true;game.mines=new Uint8Array(BOARD_VOLUME);game.revealedClues=new Set();
  game.setSolid(3,3,7,true);game.setSolid(3,3,3,true);
  game.mines[game.solidIndex(3,3,7)]=1;
  const events=[];game.resolveGravity(events);

  assert.equal(game.pieces.some(piece=>piece.id===1),false);
  assert.deepEqual(game.lastFalls.filter(fall=>fall.pieceId===1).map(fall=>[
    fall.from.z,fall.to.z,fall.perished,
  ]),[[10,7,true]]);
  assert.equal(game.solidAt(3,3,3),true,"the destroyed projectile must not reach the next support");
  assert.match(events.join(" "),/stopped at the blast/);
});

test("squashed pieces emit an impact-timed removal event", () => {
  const game=tacticalPosition([
    tacticalPiece(1,Side.WHITE,Kind.ROOK,3,3,5),
    tacticalPiece(2,Side.BLACK,Kind.KNIGHT,3,3,2),
  ],Side.WHITE);
  game.setSolid(3,3,1,true);const events=[];game.resolveGravity(events);

  assert.equal(game.pieces.some(piece=>piece.id===2),false);
  assert.deepEqual(game.lastPieceRemovals,[{
    pieceId:2,sourcePieceId:1,contact:{x:3,y:3,z:2},
  }]);
  assert.match(events.join(" "),/squashed/);
});

test("a fall that punches through terrain resets damage at every destroyed cell", () => {
  const game=tacticalPosition([tacticalPiece(1,Side.WHITE,Kind.ROOK,3,3,10)],Side.WHITE);
  game.setSolid(3,3,7,true); // 2-cell fall, then reset at Z7.
  game.setSolid(3,3,3,true); // 3-cell fall, then reset at Z3.
  const events=[];game.resolveGravity(events);

  assert.deepEqual(game.pieces[0]?.position,{x:3,y:3,z:0});
  assert.equal(game.solidAt(3,3,7),false);
  assert.equal(game.solidAt(3,3,3),false);
  assert.deepEqual(game.lastFalls.filter(fall=>fall.pieceId===1).map(fall=>[fall.from.z,fall.to.z,fall.perished]),[
    [10,7,false],[7,3,false],[3,0,false],
  ]);
  assert.deepEqual(game.lastTerrainChanges.map(change=>[change.cell.z,change.solid,change.pieceId]),[[7,false,1],[3,false,1]]);
});

test("fall damage continues normally after a reset and can kill on a later segment", () => {
  const game=tacticalPosition([tacticalPiece(1,Side.WHITE,Kind.ROOK,3,3,10)],Side.WHITE);
  game.setSolid(3,3,7,true); // Initial 2-cell fall survives and dents the floor.
  game.setSolid(3,3,2,true); // Fresh fall from Z7 is 4 cells and is fatal.
  const events=[];game.resolveGravity(events);

  assert.equal(game.pieces.some(piece=>piece.id===1),false);
  assert.deepEqual(game.lastFalls.filter(fall=>fall.pieceId===1).map(fall=>[fall.from.z,fall.to.z,fall.perished]),[
    [10,7,false],[7,2,true],
  ]);
  assert.match(events.join(" "),/perished after 4 cells/);
});

test("the environment updates between projectile impacts", () => {
  const game=tacticalPosition([tacticalPiece(1,Side.WHITE,Kind.ROOK,3,3,10)],Side.WHITE);
  game.cavernProtected=new Set(["3,3,6"]);game.disturbedTerrain=new Set();game.lastTerrainChanges=[];
  for(let x=2;x<=4;x++)for(let y=2;y<=4;y++)game.setSolid(x,y,6,true);
  game.setSolid(3,3,7,true);
  const events=[];game.resolveGravity(events);

  // Z7 is the projectile collision. Its disturbance then releases the protected
  // Z6 shelf before the projectile column is traced again.
  assert.deepEqual(game.lastTerrainChanges.slice(0,3).map(change=>[
    change.cell.z,change.solid,change.pieceId,change.contact.z,
  ]),[[7,false,1,7],[6,false,1,7],[0,true,1,7]]);
  assert.match(events.join(" "),/shelf collapsed/);
  assert.equal(game.pieces.some(piece=>piece.id===1),false,"the updated environment changes the next collision");
});
