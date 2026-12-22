import { TerrariumModel, BOARD_VOLUME, chooseBotMove } from "./engine.js?v=king-mate-clock";

self.addEventListener("message", event => {
  const { version, state } = event.data;
  const model = new TerrariumModel(false);
  model.solids = new Uint8Array(state.solids);
  model.mines = new Uint8Array(BOARD_VOLUME);
  model.botSafeMarks = new Set(state.botSafeMarks ?? []);
  model.botMineFlags = new Set(state.botMineFlags ?? []);
  for (const encoded of model.botMineFlags) {
    const [x, y, z] = encoded.split(",").map(Number);
    model.mines[model.solidIndex(x, y, z)] = 1;
  }
  model.revealedClues = new Set(state.revealedClues ?? []);
  model.scanObservations = (state.scanObservations ?? []).map(observation => ({
    ...observation, origin: { ...observation.origin }, cells: [...observation.cells],
  }));
  model.cavernProtected = new Set(state.cavernProtected ?? []);
  model.disturbedTerrain = new Set(state.disturbedTerrain ?? []);
  model.minesweeperEnabled = !!state.minesweeperEnabled;
  model.pieces = state.pieces;
  model.recentPositions = state.recentPositions ?? [];
  model.turn = state.turn;
  model.plane = state.plane;
  model.winner = state.winner;
  model.kingTurnsRemaining = state.kingTurnsRemaining;
  model.message = state.message;
  model.selectedId = state.selectedId;
  model.enPassantPawnId = state.enPassantPawnId;
  model.enPassantTarget = state.enPassantTarget;
  model.pendingPromotionPieceId = state.pendingPromotionPieceId;
  model.nextId = state.nextId;
  model.history = [];
  model.lastFalls = [];
  self.postMessage({ version, move: chooseBotMove(model, 42) });
});
