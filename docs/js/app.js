import { TerrariumModel, Side, Kind, Plane, TRUE_3D, GeneralComponent, BOARD_HEIGHT, canSplitGeneral, prepareBotTurn } from "./engine.js?v=king-mate-clock";
import { WorldRenderer } from "./webgl-renderer.js?v=endgame";
import { PeerSession } from "./p2p.js";

const model=new TerrariumModel(),canvas=document.querySelector("#board"),renderer=new WorldRenderer(canvas);
await renderer.loadPieceModels();
const ui={turn:document.querySelector("#turn-label"),kingCountdown:document.querySelector("#king-countdown"),message:document.querySelector("#message"),selected:document.querySelector("#selected-piece"),mode:document.querySelector("#mode-select"),role:document.querySelector("#role-note"),mine:document.querySelector("#minesweeper-toggle"),botMarksRow:document.querySelector("#bot-marks-toggle-row"),botMarks:document.querySelector("#bot-marks-toggle"),scout:document.querySelector("#scout-controls"),scoutPattern:document.querySelector("#scout-pattern"),scoutButton:document.querySelector("#scout-button"),layer:document.querySelector("#layer-toggle"),depth:document.querySelector("#depth-slider"),depthOut:document.querySelector("#depth-output"),camera:document.querySelector("#camera-readout"),help:document.querySelector("#help-dialog"),promotion:document.querySelector("#promotion-dialog"),thinking:document.querySelector("#thinking"),deselect:document.querySelector(".deselect-note"),networkTools:document.querySelector("#network-tools"),networkSummary:document.querySelector("#network-summary"),networkLeave:document.querySelector("#network-leave-button"),multiplayer:document.querySelector("#multiplayer-dialog"),multiplayerStatus:document.querySelector("#multiplayer-status"),multiplayerClose:document.querySelector("#multiplayer-close"),peerStart:document.querySelector("#peer-start"),hostStage:document.querySelector("#host-connection"),joinStage:document.querySelector("#join-connection"),hostButton:document.querySelector("#host-game-button"),joinButton:document.querySelector("#join-game-button"),inviteCode:document.querySelector("#peer-invite-code"),responseInput:document.querySelector("#peer-response-input"),hostInput:document.querySelector("#peer-host-input"),responseCode:document.querySelector("#peer-response-code"),copyInvite:document.querySelector("#copy-invite-button"),copyResponse:document.querySelector("#copy-response-button"),acceptResponse:document.querySelector("#accept-response-button"),createResponse:document.querySelector("#create-response-button"),multiplayerReturn:document.querySelector("#multiplayer-return-button"),undo:document.querySelector("#undo-button"),restart:document.querySelector("#restart-button")};
const controlsButton = document.querySelector("#controls-button");
const controlsPopover = document.querySelector("#controls-popover");
const controlsClose = document.querySelector("#controls-close");
const historyButton = document.querySelector("#history-button");
const historyControls = document.querySelector("#history-controls");
const historyPrevious = document.querySelector("#history-previous");
const historyNext = document.querySelector("#history-next");
const historyPosition = document.querySelector("#history-position");
let historyCursor = null;
let heldHistoryKey = null;
let botWorker=null,botTimer=null,positionVersion=0,dirty=true,lastTime=performance.now(),pointerStart=null,pointerLast=null,dragging=false;
let hoverPoint = null, hoverChanged = false, displayedHover = null, displayedMoves = [];
let deferredBotResult = null;
const MatchMode=Object.freeze({PVP:"pvp",PVBOT:"pvbot",BOTVBOT:"botvbot",P2P:"p2p"});
const P2P_PROTOCOL = 7;
const maxFocusLayer = BOARD_HEIGHT - 2;
const maxCameraHeightOffset = BOARD_HEIGHT - 9;
ui.depth.max = String(maxFocusLayer);
const splitButton = document.querySelector("#split-general");
const filterButtons = [...document.querySelectorAll("[data-move-filter]")];
const filtersByKey = [Plane.YZ, Plane.XZ, Plane.XY, TRUE_3D];
const heldMoveFilters = new Map();
let splitGeneralId = null, splitModifier = false;
let matchMode=MatchMode.PVBOT,falls=[],terrainBreaks=[],pieceRemovals=[],preImpactSolids=null,preImpactMines=null,preImpactClues=null,preImpactPieces=null,impactTime=0,transitionElapsed=0,pendingBot=false;
let p2pPreviousMode=MatchMode.PVBOT,p2pLocalSide=null,p2pConnected=false,p2pPeerReady=false,p2pStatus="Choose whether to host or join.",p2pSequence=0,p2pSetupVersion=0,pendingPeerMessages=[];
const peerSession=new PeerSession(handlePeerMessage,handlePeerState);
const clonePieces=pieces=>pieces.map(p=>({...p,position:{...p.position}}));
const same=(a,b)=>a&&b&&a.x===b.x&&a.y===b.y&&a.z===b.z;
const lerp=(a,b,t)=>a+(b-a)*t;
const botControlsSide = () => matchMode === MatchMode.BOTVBOT ||
  matchMode === MatchMode.PVBOT && model.turn === Side.BLACK;
const isBotTurn = () => botControlsSide() && !model.isGameOver;
const viewingHistory = () => historyCursor !== null;
const isHumanTurn = () => !viewingHistory() && !model.isGameOver && (matchMode === MatchMode.P2P
  ? p2pConnected && p2pPeerReady && model.turn === p2pLocalSide : !botControlsSide());
const sideName=side=>side.toUpperCase();
const layerLabel=()=>`Z${String(renderer.focusLayer).padStart(2,"0")}–${String(renderer.focusLayer+1).padStart(2,"0")}`;
const splitAvailable = () => canSplitGeneral(model.selected);
const splitMode = () => splitAvailable() && (splitModifier || splitGeneralId === model.selectedId);
const componentId = mask => [GeneralComponent.SPACE_DIAGONAL, GeneralComponent.PLANE_DIAGONAL, GeneralComponent.ORTHOGONAL]
  .map(component => Number((mask & component) !== 0)).join("-");
const filterSide = () => matchMode === MatchMode.P2P ? p2pLocalSide
  : matchMode === MatchMode.PVBOT ? Side.WHITE : matchMode === MatchMode.PVP ? model.turn : null;
const activeMoveFilters = () => {
  const side = filterSide();
  return new Set([...heldMoveFilters.values()].filter(hold => hold.side === side).map(hold => hold.filter));
};
const selectedMoves = () => model.visibleMoves(activeMoveFilters(), splitMode());

function syncMoveFilters() {
  const active = activeMoveFilters();
  for (const button of filterButtons) {
    const filter = button.dataset.moveFilter;
    button.setAttribute("aria-pressed", String(active.has(filter) && (filter === TRUE_3D || !active.has(TRUE_3D))));
  }
  dirty = true;
}

function holdMoveFilter(source, filter) {
  const side = filterSide();
  if (!side || heldMoveFilters.has(source)) return;
  heldMoveFilters.set(source, { side, filter });
  syncMoveFilters();
}

function releaseMoveFilter(source) {
  if (heldMoveFilters.delete(source)) syncMoveFilters();
}

function setControlsOpen(isOpen, focus = true) {
  controlsPopover.hidden = !isOpen;
  controlsButton.setAttribute("aria-expanded", String(isOpen));
  if (focus) (isOpen ? controlsClose : controlsButton).focus();
}

function startBotWorker(){
  deferredBotResult = null;
  botWorker?.terminate();botWorker=new Worker(new URL("./bot-worker.js?v=king-mate-clock",import.meta.url),{type:"module"});
  botWorker.addEventListener("message",event=>applyBotResult(event.data));
  botWorker.addEventListener("error",()=>{if(isBotTurn()){model.message=`${sideName(model.turn)} bot search failed. Undo or restart to continue.`;ui.thinking.hidden=true;syncUI()}});
}
startBotWorker();

function applyBotResult(result) {
  const {version,move} = result;
  if (version!==positionVersion||!isBotTurn()) return;
  if (transitionActive() || viewingHistory()) {
    deferredBotResult = result;
    return;
  }
  if(!move){model.message=`${sideName(model.turn)} bot has no legal move.`;ui.thinking.hidden=true;syncUI();return}
  model.setPlane(move.plane);
  if(model.select(move.pieceId) && playMove(move.target, !!move.split)){
    if(model.pendingPromotionPieceId!=null)model.promote(Kind.QUEEN);
    pendingBot=isBotTurn();
  }
  ui.thinking.hidden=true;syncUI();
}

function startTransition(movingId,moveFrom,terrainBefore,minesBefore,cluesBefore,piecesBefore){
  falls=[];terrainBreaks=[];pieceRemovals=[];transitionElapsed=0;preImpactSolids=terrainBefore;preImpactMines=minesBefore;preImpactClues=cluesBefore;preImpactPieces=piecesBefore;const delays=new Map();
  const firstFall=model.lastFalls.find(f=>f.pieceId===movingId),survivor=model.pieces.find(p=>p.id===movingId),moveTo=firstFall?.from??survivor?.position??moveFrom;let moveDuration=0;
  if(!same(moveFrom,moveTo)){
    const travel=Math.abs(moveTo.x-moveFrom.x)+Math.abs(moveTo.y-moveFrom.y)+Math.abs(moveTo.z-moveFrom.z);moveDuration=.20+travel*.045;
    const moving=piecesBefore.find(p=>p.id===movingId)??survivor??firstFall;
    falls.push({fall:{pieceId:movingId,side:moving.side,kind:moving.kind,from:{...moveFrom},to:{...moveTo},perished:false},delay:0,duration:moveDuration,elapsed:0});delays.set(movingId,moveDuration);
  }
  for(const fall of model.lastFalls){
    const distance=Math.max(1,Math.abs(fall.from.x-fall.to.x)+Math.abs(fall.from.y-fall.to.y)+Math.abs(fall.from.z-fall.to.z));
    const contact=fall.afterContact;
    const arrival=contact&&falls.findLast(animation=>animation.fall.pieceId===contact.pieceId&&same(animation.fall.to,{...contact.contact,z:contact.contact.z+1}));
    if(arrival)arrival.endsAtContact=true;
    const delay=fall.startsWithMove?(delays.get(fall.pieceId)||0):Math.max(moveDuration,delays.get(fall.pieceId)||0,arrival?arrival.delay+arrival.duration:0);
    const duration=fall.startsWithMove ? .20+distance*.045 : .24+distance*.07;
    falls.push({fall:{...fall,from:{...fall.from},to:{...fall.to}},delay,duration,elapsed:0});delays.set(fall.pieceId,delay+duration);
    if(fall.startsWithMove&&fall.pieceId===movingId)moveDuration=delay+duration;
  }
  impactTime=Math.max(.08,falls.length?Math.max(...falls.map(f=>f.delay+f.duration)):.08);dirty=true;
  const contactBreakCounts=new Map(),contactTimes=new Map();
  for(const terrainChange of model.lastTerrainChanges??[]){const contactCell=terrainChange.contact??terrainChange.cell,candidates=falls.filter(animation=>animation.fall.pieceId===terrainChange.pieceId),contact=candidates.find(animation=>same(animation.fall.to,contactCell))??candidates.find(animation=>animation.fall.to.z<=contactCell.z+1)??candidates.at(-1),contactKey=`${terrainChange.pieceId}:${contactCell.x},${contactCell.y},${contactCell.z}`,stagger=(contactBreakCounts.get(contactKey)||0)*.045;contactBreakCounts.set(contactKey,(contactBreakCounts.get(contactKey)||0)+1);const contactAt=contact?contact.delay+contact.duration*.9:terrainChange.pieceId===movingId?Math.max(.04,moveDuration*.9):impactTime;contactTimes.set(contactKey,contactTimes.get(contactKey)??contactAt);terrainBreaks.push({cell:{...terrainChange.cell},solid:terrainChange.solid,at:contactAt+stagger,applied:false})}
  for(const removal of model.lastPieceRemovals??[]){const contactCell=removal.contact,contactKey=`${removal.sourcePieceId}:${contactCell.x},${contactCell.y},${contactCell.z}`;let at=contactTimes.get(contactKey);if(at==null){const candidates=falls.filter(animation=>animation.fall.pieceId===removal.sourcePieceId),contact=candidates.find(animation=>same(animation.fall.to,contactCell))??candidates.find(animation=>animation.fall.to.z<=contactCell.z+1)??candidates.at(-1);at=contact?contact.delay+contact.duration*.9:removal.sourcePieceId===movingId?Math.max(.04,moveDuration*.9):impactTime}pieceRemovals.push({pieceId:removal.pieceId,at,applied:false})}
  if(terrainBreaks.length)impactTime=Math.max(impactTime,Math.max(...terrainBreaks.map(change=>change.at+.08)));
  if(pieceRemovals.length)impactTime=Math.max(impactTime,Math.max(...pieceRemovals.map(removal=>removal.at+.08)));
}

function showHistoryPosition(index) {
  const latest = model.history.length;
  const target = Math.max(0, Math.min(index, latest));
  if (target === (historyCursor ?? latest)) return;
  historyCursor = target === latest ? null : target;
  if (viewingHistory()) clearTransition();
  syncUI();
  if (!viewingHistory()) resumeLivePlay();
}

function stepHistory(direction) {
  showHistoryPosition((historyCursor ?? model.history.length) + direction);
}

function updateHistoryKey(now) {
  if (!heldHistoryKey || now < heldHistoryKey.next) return;
  if (ui.help.open || ui.multiplayer.open) {
    heldHistoryKey = null;
    return;
  }
  const elapsed = now - heldHistoryKey.started;
  heldHistoryKey.next = now + (elapsed >= 850 ? 55 : 95);
  stepHistory(heldHistoryKey.direction);
}
function transitionActive(){return preImpactSolids!==null}
function progress(a){return Math.max(0,Math.min(1,(transitionElapsed-a.delay)/a.duration))}
function activeFall(pieceId){const list=falls.filter(a=>a.fall.pieceId===pieceId).sort((a,b)=>a.delay-b.delay);return [...list].reverse().find(a=>transitionElapsed>=a.delay)||list[0]||null}
function animatedPosition(a){const t=progress(a),q=t*t,p={x:lerp(a.fall.from.x,a.fall.to.x,q),y:lerp(a.fall.from.y,a.fall.to.y,q),z:lerp(a.fall.from.z,a.fall.to.z,q)};if(!a.fall.perished&&!a.endsAtContact&&t>.78)p.z+=Math.sin((t-.78)/.22*Math.PI)*.16;return p}
function renderPieces(){
  const result=[];
  for(const piece of model.pieces){const animation=activeFall(piece.id),before=preImpactPieces?.find(p=>p.id===piece.id),visual=before??piece;result.push({piece:visual,position:animation?animatedPosition(animation):{...piece.position},opacity:1})}
  const finalIds=new Set(model.pieces.map(p=>p.id));
  for(const pieceId of new Set(falls.map(a=>a.fall.pieceId))){
    if(finalIds.has(pieceId)||pieceRemovals.some(removal=>removal.pieceId===pieceId&&removal.applied))continue;
    const animation=activeFall(pieceId);if(!animation)continue;const f=animation.fall,before=preImpactPieces?.find(p=>p.id===pieceId),ghost={id:f.pieceId,side:f.side,kind:f.kind,position:{...f.to}},opacity=f.perished?1-Math.pow(progress(animation),3):1;result.push({piece:before??ghost,position:animatedPosition(animation),opacity});
  }
  if(preImpactPieces){const animatedIds=new Set(falls.map(a=>a.fall.pieceId));for(const piece of preImpactPieces)if(!finalIds.has(piece.id)&&!animatedIds.has(piece.id))result.push({piece,position:{...piece.position},opacity:1})}
  return result;
}
function finishTransition(){
  clearTransition();
  syncUI();
  resumeLivePlay();
}
function resumeLivePlay(){
  if(viewingHistory())return;
  drainPeerMessages();
  if(transitionActive())return;
  if(deferredBotResult){const result=deferredBotResult;deferredBotResult=null;applyBotResult(result);}
  if(!transitionActive()&&pendingBot&&isBotTurn()&&model.pendingPromotionPieceId==null){pendingBot=false;queueBot()}
}
function updateTransition(dt){if(!transitionActive())return;transitionElapsed+=dt;for(const change of terrainBreaks)if(!change.applied&&transitionElapsed>=change.at){change.applied=true;const index=model.solidIndex(change.cell.x,change.cell.y,change.cell.z);preImpactSolids[index]=change.solid?1:0;preImpactClues?.add(`${change.cell.x},${change.cell.y},${change.cell.z}`);if(preImpactMines&&preImpactMines[index]!==model.mines[index]){preImpactMines[index]=model.mines[index];for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)for(let dz=-1;dz<=1;dz++)preImpactClues?.add(`${change.cell.x+dx},${change.cell.y+dy},${change.cell.z+dz}`)}}for(const removal of pieceRemovals)if(!removal.applied&&transitionElapsed>=removal.at){removal.applied=true;preImpactPieces=preImpactPieces?.filter(piece=>piece.id!==removal.pieceId)??null}impactTime-=dt;if(impactTime<=0)finishTransition();dirty=true}

function syncUI(){
  const snapshot = viewingHistory() ? model.history[historyCursor] : null;
  historyButton.disabled = !model.history.length;
  historyButton.textContent = snapshot ? "LIVE POSITION" : "MOVE HISTORY";
  historyButton.setAttribute("aria-expanded", String(!!snapshot));
  historyControls.hidden = !snapshot;
  historyPrevious.disabled = historyCursor === 0;
  historyPosition.textContent = snapshot ? `Move ${historyCursor} / ${model.history.length}` : "";
  const p2pWaiting = matchMode === MatchMode.P2P && (!p2pConnected || !p2pPeerReady);
  const drawReason = model.drawReason;
  ui.turn.textContent = snapshot ? `${sideName(snapshot.turn)} TO MOVE`
    : model.winner ? `${sideName(model.winner)} WINS`
    : drawReason ? `DRAW · ${drawReason}`
    : p2pWaiting ? "P2P NOT CONNECTED"
    : !ui.thinking.hidden ? `${sideName(model.turn)} BOT THINKING` : `${sideName(model.turn)} TO MOVE`;
  ui.turn.classList.toggle("black", snapshot ? snapshot.turn === Side.BLACK : model.turn === Side.BLACK && !model.isGameOver);
  const kingTurnsRemaining = snapshot ? snapshot.kingTurnsRemaining ?? null : model.kingTurnsRemaining;
  ui.kingCountdown.hidden = kingTurnsRemaining == null || (!snapshot && !!drawReason) || !!snapshot?.winner;
  const kingCountdownGoal = (snapshot?.pieces ?? model.pieces).some(piece => piece.kind === Kind.KING && piece.promoted)
    ? "to mate" : "to promote";
  ui.kingCountdown.textContent = kingTurnsRemaining == null ? ""
    : `50 moves per side ${kingCountdownGoal} · ${kingTurnsRemaining} turns left`;
  ui.message.textContent=snapshot ? "Viewing move history." : model.message;
  const piece=snapshot ? null : model.selected,promotionStatus=piece?.promoted?" ✦ TRUE 3D":piece?.pawnOrigin?" ↩ RETURN HOME":"";
  const pieceLabel=piece?.kind===Kind.GENERAL?`General ${componentId(piece.generalComponents)}${piece.promoted?" · PROMOTED":""}`:`${piece?.kind}${promotionStatus}`;
  ui.selected.textContent=piece?`${pieceLabel}  ·  ${TerrariumModel.cellName(piece.position)}`:"No piece selected";
  if (splitGeneralId !== model.selectedId) splitGeneralId = null;
  splitButton.hidden = !splitAvailable() || !isHumanTurn() || transitionActive();
  splitButton.setAttribute("aria-pressed", String(splitMode()));
  ui.thinking.innerHTML=`<i></i> ${sideName(model.turn)} BOT THINKING`;
  ui.role.textContent=matchMode===MatchMode.P2P?(p2pPeerReady?`Direct P2P · You are ${sideName(p2pLocalSide)}`:`P2P multiplayer · ${p2pStatus}`):matchMode===MatchMode.PVP?"Same-device PvP · pass control each turn":matchMode===MatchMode.BOTVBOT?"Bot vs Bot · spectator mode":"You are White · Black is the bot";
  ui.deselect.textContent=matchMode===MatchMode.P2P?"P2P moves are sent directly between browsers":model.minesweeperEnabled?"Empty cell: LMB safe · RMB flag":"Right-click to deselect";
  ui.botMarksRow.hidden=!model.minesweeperEnabled;
  ui.mine.disabled=matchMode===MatchMode.P2P;ui.undo.disabled=!!snapshot||matchMode===MatchMode.P2P||transitionActive()||!model.history.length;ui.mode.disabled=!!snapshot||matchMode===MatchMode.P2P;ui.networkTools.hidden=matchMode!==MatchMode.P2P;ui.networkSummary.textContent=p2pStatus;ui.networkLeave.hidden=matchMode!==MatchMode.P2P;ui.multiplayerReturn.hidden=!p2pConnected;
  syncMoveFilters();
  const patterns=model.minesweeperEnabled&&piece?model.scoutPatterns(piece):[],previous=ui.scoutPattern.value;ui.scout.hidden=!patterns.length;ui.scoutPattern.replaceChildren(...patterns.map(pattern=>{const option=document.createElement("option");option.value=pattern;option.textContent=pattern.replaceAll("-"," ").toUpperCase();return option}));if(patterns.includes(previous))ui.scoutPattern.value=previous;
  ui.camera.textContent=`TRUE 3D / ${Math.round(renderer.elevation).toString().padStart(2,"0")}° / ZOOM ${Math.round(renderer.zoom*100).toString().padStart(3,"0")}%`;
  if(model.pendingPromotionPieceId!=null&&isHumanTurn()&&!transitionActive()&&!ui.promotion.open)ui.promotion.showModal();else if(ui.promotion.open&&!isHumanTurn())ui.promotion.close();dirty=true;
}
function draw(){
  const snapshot = viewingHistory() ? model.history[historyCursor] : null;
  if (snapshot) {
    if (dirty) {
      const pieces = snapshot.pieces.map(piece=>({piece,position:piece.position,opacity:1}));
      renderer.render(snapshot,snapshot.solids,pieces,[],snapshot.mines,snapshot.revealedClues,false);
    }
    displayedHover = null;
    displayedMoves = [];
  } else {
    const moves = dirty ? (!transitionActive() && isHumanTurn() ? selectedMoves() : []) : displayedMoves;
    const hover = hoverPoint && !dragging && moves.length ? renderer.pickSpecialMove(hoverPoint,model,moves,splitMode()) : null;
    if (dirty || !sameMoveHover(displayedHover, hover)) {
      renderer.render(model,preImpactSolids??model.solids,renderPieces(),moves,preImpactMines??model.mines,preImpactClues??model.revealedClues,ui.botMarks.checked,hover);
    }
    displayedHover = hover;
    displayedMoves = moves;
  }
  dirty=false;hoverChanged=false;
}
function sameMoveHover(a,b) {
  return a===b || !!(a&&b&&a.pieceId===b.pieceId&&a.hidden===b.hidden&&same(a.move.target,b.move.target));
}
function frame(now){const dt=Math.min(.05,(now-lastTime)/1000);lastTime=now;updateHistoryKey(now);updateTransition(dt);if(dirty||hoverChanged)draw();requestAnimationFrame(frame)}
requestAnimationFrame(frame);new ResizeObserver(()=>{dirty=true}).observe(canvas);

function cyclePiece(backward=false){if(!isHumanTurn()||transitionActive())return;const pieces=model.pieces.filter(p=>p.side===model.turn).sort((a,b)=>a.id-b.id);if(!pieces.length)return;let i=pieces.findIndex(p=>p.id===model.selectedId);i=(i+(backward?-1:1)+pieces.length)%pieces.length;model.select(pieces[i].id);syncUI()}
function reset(){if(matchMode===MatchMode.P2P)closeP2P("You left the P2P match.");clearTimeout(botTimer);heldMoveFilters.clear();pendingBot=false;clearTransition();clearHistoryView();setControlsOpen(false,false);matchMode=MatchMode.PVBOT;ui.mode.value=matchMode;ui.mine.checked=model.minesweeperEnabled;model.reset();positionVersion++;startBotWorker();ui.thinking.hidden=true;if(ui.promotion.open)ui.promotion.close();if(ui.multiplayer.open)ui.multiplayer.close();syncUI();if(isBotTurn())queueBot()}
function setMatchMode(mode){
  if(matchMode===mode)return;const priorMode=matchMode;if(priorMode===MatchMode.P2P)closeP2P("P2P connection closed.");clearTimeout(botTimer);heldMoveFilters.clear();pendingBot=false;matchMode=mode;positionVersion++;startBotWorker();ui.thinking.hidden=true;
  if(mode===MatchMode.P2P){p2pPreviousMode=priorMode;p2pLocalSide=null;p2pConnected=false;p2pPeerReady=false;p2pSequence=0;pendingPeerMessages=[];p2pStatus="Choose whether to host or join.";resetPeerDialog();setControlsOpen(false,false);ui.multiplayer.showModal();syncUI();return}
  if(model.pendingPromotionPieceId!=null&&isBotTurn()){model.promote(Kind.QUEEN);if(ui.promotion.open)ui.promotion.close();positionVersion++;}
  syncUI();if(transitionActive())pendingBot=isBotTurn();else if(isBotTurn())queueBot();
}
function undo(){if(viewingHistory()||matchMode===MatchMode.P2P||transitionActive()||!model.undo())return;clearTimeout(botTimer);pendingBot=false;ui.thinking.hidden=true;if(matchMode===MatchMode.PVBOT&&isBotTurn())model.undo();positionVersion++;startBotWorker();syncUI();if(isBotTurn())queueBot()}
function setP2PStatus(message,error=false){p2pStatus=message;ui.multiplayerStatus.textContent=message;ui.multiplayerStatus.classList.toggle("error",error);ui.networkSummary.textContent=message}
function resetPeerDialog(){ui.peerStart.hidden=false;ui.hostStage.hidden=true;ui.joinStage.hidden=true;ui.multiplayerReturn.hidden=true;ui.inviteCode.value="";ui.responseInput.value="";ui.hostInput.value="";ui.responseCode.value="";ui.acceptResponse.disabled=false;ui.createResponse.disabled=false;ui.hostButton.disabled=false;ui.joinButton.disabled=false;setP2PStatus("Choose whether to host or join.")}
function clearTransition(){preImpactSolids=null;preImpactMines=null;preImpactClues=null;preImpactPieces=null;falls=[];terrainBreaks=[];pieceRemovals=[];impactTime=0;transitionElapsed=0}
function clearHistoryView(){historyCursor=null;heldHistoryKey=null}
function startP2PBoard(side){clearTimeout(botTimer);pendingBot=false;clearTransition();clearHistoryView();model.setMinesweeperEnabled(false);ui.mine.checked=false;p2pLocalSide=side;p2pSequence=0;pendingPeerMessages=[];positionVersion++;ui.thinking.hidden=true;if(ui.promotion.open)ui.promotion.close();syncUI()}
function showPeerSetup(stage){ui.peerStart.hidden=true;ui.hostStage.hidden=stage!=="host";ui.joinStage.hidden=stage!=="join";ui.multiplayerReturn.hidden=true;ui.acceptResponse.disabled=false;ui.createResponse.disabled=false}
async function hostP2P(){
  const setupVersion=++p2pSetupVersion;
  showPeerSetup("host");startP2PBoard(Side.WHITE);setP2PStatus("Preparing a direct invite. This can take a few seconds.");ui.hostButton.disabled=true;ui.joinButton.disabled=true;
  try{ui.inviteCode.value=await peerSession.createInvite();if(matchMode!==MatchMode.P2P||setupVersion!==p2pSetupVersion)return;setP2PStatus("Invite ready. Send it to your opponent, then paste their response below.")}
  catch(error){if(matchMode!==MatchMode.P2P||setupVersion!==p2pSetupVersion)return;ui.peerStart.hidden=false;ui.hostStage.hidden=true;ui.joinStage.hidden=true;setP2PStatus(error.message||"Could not create an invite.",true);ui.hostButton.disabled=false;ui.joinButton.disabled=false}
}
function chooseJoinP2P(){showPeerSetup("join");ui.hostInput.focus();setP2PStatus("Paste the host invite to create your response code.")}
async function createP2PResponse(){
  const setupVersion=++p2pSetupVersion;
  showPeerSetup("join");setP2PStatus("Reading the invite and finding a direct network path.");ui.createResponse.disabled=true;ui.hostButton.disabled=true;ui.joinButton.disabled=true;
  try{const answer=await peerSession.createResponse(ui.hostInput.value);if(matchMode!==MatchMode.P2P||setupVersion!==p2pSetupVersion)return;startP2PBoard(Side.BLACK);ui.responseCode.value=answer;setP2PStatus("Response ready. Send it to the host and wait for the connection.")}
  catch(error){if(matchMode!==MatchMode.P2P||setupVersion!==p2pSetupVersion)return;setP2PStatus(error.message||"Could not create a response.",true);ui.createResponse.disabled=false;ui.hostButton.disabled=false;ui.joinButton.disabled=false}
}
async function acceptP2PResponse(){setP2PStatus("Connecting directly to the guest.");ui.acceptResponse.disabled=true;try{await peerSession.acceptResponse(ui.responseInput.value);if(!p2pConnected)setP2PStatus("Waiting for the direct connection…")}catch(error){setP2PStatus(error.message||"Could not accept that response code.",true);ui.acceptResponse.disabled=false}}
async function copyPeerCode(textarea,button,label){if(!textarea.value)return;try{await navigator.clipboard.writeText(textarea.value);button.textContent="COPIED"}catch{textarea.focus();textarea.select();document.execCommand("copy");button.textContent="COPIED"}setTimeout(()=>{button.textContent=label},1200)}
function cancelP2PSetup(){if(p2pConnected)return;p2pSetupVersion++;peerSession.close();pendingPeerMessages=[];p2pLocalSide=null;p2pPeerReady=false;matchMode=p2pPreviousMode;ui.mode.value=matchMode;if(ui.multiplayer.open)ui.multiplayer.close();setP2PStatus("Choose whether to host or join.");syncUI();if(transitionActive())pendingBot=isBotTurn();else if(isBotTurn())queueBot()}
function closeP2P(reason="P2P connection closed."){p2pSetupVersion++;if(peerSession.channel?.readyState==="open")peerSession.send({type:"leave"});peerSession.close();p2pConnected=false;p2pPeerReady=false;p2pLocalSide=null;p2pSequence=0;pendingPeerMessages=[];setP2PStatus(reason)}
function sendP2PAction(action){if(!p2pConnected||!p2pPeerReady)return false;const message={...action,sequence:p2pSequence+1};if(!peerSession.send(message)){setP2PStatus("Connection lost. Leave the match or reconnect.",true);p2pConnected=false;p2pPeerReady=false;peerSession.close();syncUI();return false}p2pSequence=message.sequence;return true}
function handlePeerState(state){
  if(state==="connected"){p2pConnected=true;p2pPeerReady=false;setP2PStatus("Direct link established. Checking game version…");peerSession.send({type:"hello",protocol:P2P_PROTOCOL,side:p2pLocalSide});syncUI();return}
  if(state==="connecting"){setP2PStatus("Waiting for the direct connection…");return}
  if(state==="disconnected"){if(matchMode!==MatchMode.P2P)return;p2pConnected=false;p2pPeerReady=false;pendingPeerMessages=[];setP2PStatus("Connection lost. Leave the match to return to local play.",true);model.message="The P2P connection ended.";syncUI();return}
  if(state==="invalid-message")failP2P("The peer sent an invalid message. Leave the match to reset.");
}
function handlePeerMessage(message){
  if(!message||typeof message!=="object")return;
  if(message.type==="leave"){p2pConnected=false;p2pPeerReady=false;pendingPeerMessages=[];peerSession.close();setP2PStatus("Your opponent left the match.",true);model.message="Your opponent left the P2P match.";syncUI();return}
  if(matchMode!==MatchMode.P2P||!p2pConnected)return;
  if(message.type==="hello"){const remoteSide=p2pLocalSide===Side.WHITE?Side.BLACK:Side.WHITE;if(message.protocol!==P2P_PROTOCOL||message.side!==remoteSide){failP2P("The peer is using a different game protocol. Start a new match from the same browser version.");return}p2pPeerReady=true;setP2PStatus(`Direct connection ready. You are ${sideName(p2pLocalSide)}.`);model.message=`P2P connected. ${sideName(model.turn)} to move.`;syncUI();return}
  if(!p2pPeerReady){failP2P("The peer sent a game action before protocol setup completed.");return}
  if(transitionActive()||viewingHistory()){pendingPeerMessages.push(message);return}
  applyPeerMessage(message);
}
function applyPeerMessage(message){
  if(model.isGameOver)return false;
  const remoteSide=p2pLocalSide===Side.WHITE?Side.BLACK:Side.WHITE;
  if(message.sequence!==p2pSequence+1){failP2P("Move order no longer matches. Leave and start a new match.");return false}
  if(message.type==="move"){
    if(message.turn!==model.turn||model.turn!==remoteSide||!Object.values(Plane).includes(message.plane)||!Number.isInteger(message.pieceId)||typeof message.split!=="boolean"||!message.target||![message.target.x,message.target.y,message.target.z].every(Number.isInteger)){failP2P("The peer move did not match this board. Leave and start a new match.");return false}
    const moving=model.pieces.find(piece=>piece.id===message.pieceId);if(!moving||moving.side!==remoteSide){failP2P("The peer tried to move the wrong side. Leave and start a new match.");return false}
    model.setPlane(message.plane);
    if(!model.select(message.pieceId)||!playMove(message.target,message.split)){failP2P("The peer sent a move that is not legal on this board.");return false}
    p2pSequence=message.sequence;positionVersion++;syncUI();return true;
  }
  if(message.type==="promote"){
    if(model.turn!==remoteSide||model.pendingPromotionPieceId==null||!model.promote(message.kind)){failP2P("The peer sent an invalid promotion.");return false}
    p2pSequence=message.sequence;positionVersion++;syncUI();return true;
  }
  failP2P("The peer sent an unsupported game action.");return false;
}
function drainPeerMessages(){if(transitionActive()||viewingHistory()||!p2pConnected)return;while(pendingPeerMessages.length&&!transitionActive()){const message=pendingPeerMessages.shift();if(!applyPeerMessage(message))return}}
function failP2P(message){setP2PStatus(message,true);model.message=message;p2pConnected=false;p2pPeerReady=false;pendingPeerMessages=[];peerSession.close();syncUI()}
function closeP2PDialog(){if(p2pConnected){ui.multiplayer.close();return}cancelP2PSetup()}
function queueBot(){
  if(!isBotTurn()||model.pendingPromotionPieceId!=null||transitionActive())return;
  if(viewingHistory()){pendingBot=true;return}
  const version=++positionVersion;ui.thinking.hidden=false;syncUI();
  botTimer = setTimeout(() => {
    if (version !== positionVersion || !isBotTurn()) return;
    if (viewingHistory()) { pendingBot = true; return; }
    prepareBotTurn(model);
    syncUI();
    const state = model.cloneForBotSearch();
    botWorker.postMessage({version, state: {
      solids: [...state.solids], revealedClues: [...state.revealedClues], scanObservations: state.scanObservations,
      botSafeMarks: [...state.botSafeMarks], botMineFlags: [...state.botMineFlags],
      cavernProtected: [...state.cavernProtected], disturbedTerrain: [...state.disturbedTerrain],
      minesweeperEnabled: state.minesweeperEnabled, pieces: state.pieces, turn: state.turn, plane: state.plane,
      winner: state.winner, message: state.message, selectedId: state.selectedId,
      enPassantPawnId: state.enPassantPawnId, enPassantTarget: state.enPassantTarget,
      pendingPromotionPieceId: state.pendingPromotionPieceId, nextId: state.nextId,
      kingTurnsRemaining: model.kingTurnsRemaining,
      // Send just the recent piece placements. Full undo snapshots include hidden mines.
      recentPositions: model.history.slice(-12).map(snapshot => snapshot.pieces),
    }});
  }, 460);
}
function playMove(target, split) {
  const moving = model.selected;
  if (!moving) return false;
  const detaches = model.splitsGeneralOnMove(moving, target, split);
  const movingId = detaches ? model.nextId : moving.id, from = { ...moving.position };
  const beforeSolids = model.solids.slice(), beforeMines = model.mines.slice();
  const beforeClues = new Set(model.revealedClues), beforePieces = clonePieces(model.pieces);
  if (!model.tryMove(target, split)) return false;
  if (detaches) {
    const original = beforePieces.find(piece => piece.id === moving.id);
    beforePieces.push({ ...original, id: movingId, generalComponents: original.generalComponents ^ moving.generalComponents });
    original.generalComponents = moving.generalComponents;
  }
  startTransition(movingId, from, beforeSolids, beforeMines, beforeClues, beforePieces);
  return true;
}
function executeMove({target, plane}){
  const action={type:"move",turn:model.turn,plane,pieceId:model.selectedId,target:{...target},split:splitMode()};
  model.setPlane(plane);
  if(playMove(target,action.split)){positionVersion++;pendingBot=model.pendingPromotionPieceId==null&&isBotTurn();if(matchMode===MatchMode.P2P)sendP2PAction(action)}syncUI();
}
function hitAt(point){
  if(!isHumanTurn()||model.pendingPromotionPieceId!=null||transitionActive())return;
  const moves = selectedMoves();
  const special = moves.length && renderer.pickSpecialMove(point,model,moves,splitMode());
  if (special) { executeMove(special.move); return; }
  const moveRadius = Math.max(10,18*renderer.width/1050);
  const moveHits = moves.map(move => {
    const screen = renderer.project(renderer.targetPoint(model,move));
    return {move, depth:screen.depth, distance:Math.hypot(point.x-screen.x,point.y-screen.y)};
  }).filter(hit => hit.distance <= moveRadius).sort((a,b) => a.distance-b.distance || a.depth-b.depth);
  if(moveHits.length){executeMove(moveHits[0].move);return}
  const pieceHit=renderer.pickPiece(point,model.pieces),cellHit=cellAt(point);
  if(pieceHit&&(!cellHit||pieceHit.distance<cellHit.distance))model.select(pieceHit.piece.id);else if(!toggleCellAt(cellHit,false))model.clearSelection();syncUI();
}
function cellAt(point){return renderer.pickCell(point,model.solids,model.pieces)}
function toggleCellAt(hit,mineFlag){return !!(model.minesweeperEnabled&&hit)&&model.toggleCellMark(hit.cell,mineFlag)}
function point(e){const r=canvas.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top}}
function rememberHover(event, location = point(event)) {
  const inside = location.x >= 0 && location.y >= 0 && location.x < canvas.clientWidth && location.y < canvas.clientHeight;
  hoverPoint = event.pointerType !== "touch" && inside ? location : null;
  hoverChanged = true;
}
function clearHover() {
  hoverPoint = null;
  hoverChanged = true;
}
canvas.addEventListener("pointerdown",e=>{if(e.button===1){e.preventDefault();toggleLayer();return}if(e.button!==0)return;canvas.setPointerCapture(e.pointerId);pointerStart=pointerLast=point(e);dragging=false});
canvas.addEventListener("pointermove",e=>{const here=point(e);rememberHover(e,here);if(!pointerStart)return;if(Math.hypot(here.x-pointerStart.x,here.y-pointerStart.y)>5)dragging=true;if(dragging){renderer.yaw-=(here.x-pointerLast.x)*.009;renderer.elevation=Math.max(-90,Math.min(90,renderer.elevation+(here.y-pointerLast.y)*.18));renderer.updateCamera();syncUI()}pointerLast=here});
canvas.addEventListener("pointerup",e=>{const here=point(e);if(pointerStart&&!dragging)hitAt(here);pointerStart=pointerLast=null;dragging=false;rememberHover(e,here)});canvas.addEventListener("pointercancel",()=>{pointerStart=pointerLast=null;dragging=false;clearHover()});canvas.addEventListener("contextmenu",e=>{e.preventDefault();if(!viewingHistory()&&!transitionActive()){const here=point(e),pieceHit=renderer.pickPiece(here,model.pieces),cellHit=cellAt(here);if(pieceHit&&(!cellHit||pieceHit.distance<cellHit.distance)||!toggleCellAt(cellHit,true))model.clearSelection();syncUI()}});
canvas.addEventListener("pointerleave",clearHover);
canvas.addEventListener("wheel",e=>{e.preventDefault();if(renderer.layerFocus){renderer.focusLayer=Math.max(0,Math.min(maxFocusLayer,renderer.focusLayer-Math.sign(e.deltaY)));ui.depth.value=renderer.focusLayer;ui.depthOut.value=layerLabel();ui.layer.querySelector("b").textContent=`MB  LAYER FOCUS: ${layerLabel()}`;dirty=true;return}renderer.zoom=Math.max(.55,Math.min(2.5,renderer.zoom*Math.exp(-e.deltaY*.0015)));renderer.updateCamera();syncUI()},{passive:false});

function toggleLayer(){renderer.layerFocus=!renderer.layerFocus;renderer.focusLayer=Math.max(0,Math.min(maxFocusLayer,renderer.focusLayer));ui.layer.setAttribute("aria-pressed",String(renderer.layerFocus));ui.layer.querySelector("b").textContent=`MB  LAYER FOCUS: ${renderer.layerFocus?layerLabel():"OFF"}`;ui.depth.disabled=!renderer.layerFocus;ui.depth.value=renderer.focusLayer;ui.depthOut.value=layerLabel();dirty=true}
for (const button of filterButtons) {
  button.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    button.setPointerCapture(event.pointerId);
    holdMoveFilter(event.pointerId, button.dataset.moveFilter);
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    button.addEventListener(type, event => releaseMoveFilter(event.pointerId));
  }
  button.addEventListener("blur", () => releaseMoveFilter(button));
  button.addEventListener("keydown", event => {
    if (event.code !== "Space" && event.code !== "Enter") return;
    event.preventDefault();
    if (!event.repeat) holdMoveFilter(button, button.dataset.moveFilter);
  });
  button.addEventListener("keyup", event => {
    if (event.code === "Space" || event.code === "Enter") releaseMoveFilter(button);
  });
}
ui.layer.addEventListener("click",toggleLayer);ui.depth.addEventListener("input",()=>{renderer.focusLayer=Number(ui.depth.value);ui.depthOut.value=layerLabel();ui.layer.querySelector("b").textContent=`MB  LAYER FOCUS: ${layerLabel()}`;dirty=true});
document.querySelector("#undo-button").addEventListener("click",undo);document.querySelector("#restart-button").addEventListener("click",reset);document.querySelector("#help-button").addEventListener("click",()=>ui.help.showModal());
controlsButton.addEventListener("click",()=>setControlsOpen(controlsPopover.hidden));
controlsClose.addEventListener("click",()=>setControlsOpen(false));
historyButton.addEventListener("click",()=>viewingHistory()?showHistoryPosition(model.history.length):stepHistory(-1));
historyPrevious.addEventListener("click",()=>stepHistory(-1));
historyNext.addEventListener("click",()=>stepHistory(1));
ui.mode.addEventListener("change",()=>setMatchMode(ui.mode.value));
ui.mine.addEventListener("change",()=>{model.minesweeperEnabled=ui.mine.checked;reset()});
ui.botMarks.addEventListener("change",()=>{dirty=true});
ui.scoutButton.addEventListener("click",()=>{if(!isHumanTurn()||transitionActive()||model.scout(ui.scoutPattern.value)==null)return;positionVersion++;syncUI()});
for(const button of document.querySelectorAll("[data-kind]"))button.addEventListener("click",()=>{const promotion={type:"promote",kind:button.dataset.kind};if(model.promote(button.dataset.kind)){ui.promotion.close();positionVersion++;pendingBot=false;if(matchMode===MatchMode.P2P)sendP2PAction(promotion);syncUI();if(isBotTurn())queueBot()}});
ui.hostButton.addEventListener("click",hostP2P);ui.joinButton.addEventListener("click",chooseJoinP2P);ui.createResponse.addEventListener("click",createP2PResponse);ui.acceptResponse.addEventListener("click",acceptP2PResponse);
ui.copyInvite.addEventListener("click",()=>copyPeerCode(ui.inviteCode,ui.copyInvite,"COPY INVITE"));ui.copyResponse.addEventListener("click",()=>copyPeerCode(ui.responseCode,ui.copyResponse,"COPY RESPONSE"));
ui.networkLeave.addEventListener("click",reset);ui.multiplayerClose.addEventListener("click",closeP2PDialog);ui.multiplayerReturn.addEventListener("click",()=>ui.multiplayer.close());
ui.multiplayer.addEventListener("cancel",event=>{if(!p2pConnected){event.preventDefault();cancelP2PSetup()}});
splitButton.addEventListener("click",()=>{
  if(!splitAvailable()||!isHumanTurn()||transitionActive())return;
  splitGeneralId=splitGeneralId===model.selectedId?null:model.selectedId;
  syncUI();
});
function setSplitModifier(held) {
  if (splitModifier === held) return;
  splitModifier = held;
  if (splitAvailable()) syncUI();
}
window.addEventListener("keyup",e=>{if(e.key==="Shift")setSplitModifier(false);if(heldHistoryKey?.key===e.key)heldHistoryKey=null;releaseMoveFilter(e.code)});
window.addEventListener("blur",()=>{heldHistoryKey=null;clearHover();setSplitModifier(false);heldMoveFilters.clear();syncMoveFilters()});
window.addEventListener("keydown",e=>{
  if(ui.help.open){if(["h","Escape"].includes(e.key))ui.help.close();return}if(ui.multiplayer.open)return;
  const key=e.key.toLowerCase();
  if ((key === "arrowleft" || key === "arrowright") && !e.target.matches?.("input, select, textarea")) {
    e.preventDefault();
    if (!e.repeat) {
      const now = performance.now(), direction = key === "arrowleft" ? -1 : 1;
      heldHistoryKey = {key:e.key,direction,started:now,next:now+300};
      stepHistory(direction);
    }
    return;
  }
  if(ui.promotion.open){const promotion={q:Kind.QUEEN,r:Kind.ROOK,b:Kind.BISHOP,n:Kind.KNIGHT,t:Kind.TRISHOP}[key];if(promotion)document.querySelector(`[data-kind="${promotion}"]`).click();return}
  if (key === "escape" && !controlsPopover.hidden) {
    e.preventDefault();
    setControlsOpen(false);
    return;
  }
  if (key === "escape" && viewingHistory()) {
    showHistoryPosition(model.history.length);
    return;
  }
  if (key === "tab" && (!controlsPopover.hidden || (e.target !== canvas && e.target !== document.body))) return;
  if (controlsPopover.contains(e.target) && e.target.matches("select, input, textarea")) return;
  if(key==="shift"){setSplitModifier(true);return}
  const filterKey = /^(?:Digit|Numpad)([1-4])$/.exec(e.code);
  if (filterKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    if (!e.repeat) holdMoveFilter(e.code, filtersByKey[Number(filterKey[1]) - 1]);
    return;
  }
  if(["tab","q","e","u","r","h","m","arrowup","arrowdown"].includes(key))e.preventDefault();
  if(key==="tab")cyclePiece(e.shiftKey);else if(key==="u")undo();else if(key==="r")reset();else if(key==="h")setControlsOpen(controlsPopover.hidden);else if(key==="m")toggleLayer();else if(key==="q"||key==="e"){renderer.yaw+=(key==="e"?1:-1)*Math.PI/2;renderer.updateCamera();syncUI()}else if(key==="arrowup"||key==="arrowdown"){renderer.heightOffset=Math.max(-7,Math.min(maxCameraHeightOffset,renderer.heightOffset+(key==="arrowdown"?1:-1)));renderer.updateCamera();syncUI()}else if(key==="escape"){model.clearSelection();syncUI()}
});

syncUI();
