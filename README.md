# Terrarium Gladiators

A local single-player isometric chess prototype built with MonoGame. The 8×8×24
arena runs from Z0 to Z23. An 8×8×8 destructible cube occupies the bottom eight
layers, and the standard chess position begins on its top face at Z8.
Eight floating Generals per side defend each back rank.

## Browser / GitHub Pages edition

The browser port is a dependency-free static site in [`docs/`](docs/). It keeps the
desktop game's three movement planes, destructible terrain, gravity and tower rules,
promotion, castling, en passant, undo behavior, and Black bot. It also adds responsive
mouse, touch, and keyboard controls.

To preview it locally, serve the repository root with any static HTTP server and open
`/docs/`. For example, with Python installed:

```powershell
python -m http.server 8080
```

Then visit `http://localhost:8080/docs/`. Opening `index.html` directly is not
recommended because browser module security rules differ for `file://` URLs.

The browser edition supports direct P2P matches. Choose **P2P Multiplayer**, then
have one player host as White and the other join as Black. Exchange the invite and
response codes through a private channel; after setup, moves travel directly between
the browsers over WebRTC. The site does not run matchmaking or a relay server, so
both players need a secure page (HTTPS or localhost), and some network configurations
may prevent a direct connection. Minesweeper is disabled in P2P matches so its hidden
minefield is not included in the connection codes. P2P is currently available in the
browser edition; the MonoGame desktop app keeps its local play modes.

Deployment is configured in [`.github/workflows/pages.yml`](.github/workflows/pages.yml).

**Required one-time setup:** before the first deployment, open the repository's
**Settings → Pages → Build and deployment** and set **Source** to **GitHub Actions**.
GitHub returns a `Get Pages site failed: Not Found` error until this is enabled.
Afterward, every push to `main` tests the rules engine and publishes the repository
root; its landing page redirects into `docs/`. All site links are relative, so project Pages URLs such as
`https://owner.github.io/repository/` work without a hard-coded base path.

Run the browser rule tests with:

```powershell
npm test
```

## Play

For a packaged release, extract the entire ZIP and double-click
`TerrariumGladiators.exe`. Keep the `Content` folder beside the executable.

To run from source:

```powershell
dotnet run
```

The standard Pawn, Knight, Bishop, Rook, Queen, and King use the supplied white
and black GLB models in [`Content/Pieces/`](Content/Pieces/). The desktop build
copies these assets beside the executable, and the browser edition loads the same
files from the repository. Each model is grounded using its lowest transformed
vertex, so its source origin does not affect how it sits on the board.

Click a piece to show all legal moves, then click a highlighted destination.
Open **Controls** for play modes, board settings, move details, and rules.
**Move History** opens the previous position. Use **Left** or **Right** to step
one move at a time, or hold either key to step faster. Continue playing from the
latest position or return to it with **Esc**.
In the desktop app, choose same-device PvP, Player vs Bot (White player), or Bot
vs Bot from the mode selector. The browser edition also offers P2P Multiplayer,
described above. The bot takes immediate wins, checks every reply for threats to
its king, and weighs captures against the material it could lose. It advances
pawns and Generals, seeks true-3D upgrades, and brings pawn-origin pieces home
to awaken their extra moves.

Against a bare king, the bot looks for a move that leaves no surviving reply.
It counts distinct escapes after gravity settles, brings its king closer and
uses a rook to cut off ranks and files. With just a king and a queen, rook or
bishop against a king on a level surface, it can also work backward from
winning captures to find forced sequences. The search allows vertical hops
that land back in place and treats a drop into a hole as a possible escape.
When it cannot prove a win, the bot keeps playing and tries to avoid repeating
its recent positions.
When only two unpromoted Kings remain, each side has 50 moves to promote.
If neither has promoted by the 100th turn, the game is drawn. A promoted King
can checkmate an unpromoted King. When just one King promotes, a fresh 100-turn
clock starts for checkmate. Two promoted Kings draw immediately.

With Minesweeper enabled, the bot receives no hidden mine array. Before moving
it freely scans every available one-cell Rook, Bishop, or Trishop pattern. Each
scan returns only the total number of mines in that pattern; overlapping totals
and public clues feed exact-count plus subset deduction. Its move search
simulates only confirmed mines; unknown mines remain
unknown until scouting, deduction, or an explosion reveals them.
The desktop window is freely resizable; the game preserves its aspect ratio and
keeps mouse picking aligned at every size.
The game starts in borderless fullscreen at the desktop's current resolution.

Move colors predict the landing result: teal is an ordinary safe move, yellow
is a direct excavation or a survivable crater-producing impact, and red means
the moving piece cannot survive the fall. A General can turn a long drop into
a safe landing.

Hover over a legal dig to highlight the whole terrain cell. Hidden dig targets
appear as small yellow cubes. Hover over a legal capture to tint the target piece red.

- Hold `1` for the X plane (YZ), `2` for the Y plane (XZ), or `3` for the Z plane (XY).
  Hold several together to show moves in those planes.
- Hold `4` to show only moves that change all three coordinates. It takes priority
  over the plane filters. Release the filters to see all moves again.
- `M`: toggle the optional Minesweeper addon (restarts the match)
- `B`: show or hide the bot's blue clear markers and orange mine flags
- `X`: cycle the selected piece's scouting pattern; `S`: scan for free
- With Minesweeper enabled, LMB an unoccupied terrain cell to toggle a safe
  marker and RMB it to toggle a suspected-mine flag; annotations are turn-free
  and never inspect or modify the terrain or hidden minefield
- `WASD`: move parallel to the board; `Space` / `Shift`: fly up / down
- Right-click: toggle mouse panning; move the mouse to look around while enabled
- Click: select or move at the centered crosshair
- `Q`, `E`: rotate the camera by 90 degrees
- Middle mouse button: toggle two-layer focus
- Mouse wheel outside layer focus: zoom the perspective camera in or out
- Mouse wheel while layer focus is active: select adjacent windows from Z0–Z1
  through Z22–Z23; every other terrain layer is hidden. Chess pieces remain
  fully visible on every layer, and legal destinations remain visible.
- `Tab` / `Shift+Tab`: cycle through the current player's pieces
- Hold `Shift` while choosing a compound General's destination to send one component.
  The browser edition also has a **Split General** toggle.
- `U`: undo
- `R`: restart
- `H`: open or close Game Controls. Choose **Rules** to open the rules overlay.
- Right-click: deselect
- `Esc`: close rules or Game Controls. On the board, it deselects in the browser and quits on desktop.

## Implemented rules

- Standard pieces begin in the standard chess arrangement.
- Each home rank has a General at Z10 above every starting piece. Above the king
  and queen the mask is `1-1-1`. Above bishops it is orthogonal (`0-0-1`), above
  knights it is plane-diagonal (`0-1-0`), and above rooks it is space-diagonal (`1-0-0`).
- Each General is a solid cube with thick edges. Its corner markers show space
  diagonals, edge markers show plane diagonals, and face markers show orthogonal steps.
  Promoted Generals have gold markers.
- Generals float and can step one cell in each direction allowed by their mask,
  across all movement planes. They can excavate and enter a solid cell one step
  away in any enabled direction, including downward. Move into a friendly General
  with no component in common to merge their masks. In split mode, the direction
  selects the component that moves, captures, or merges. The other components
  stay at the original cell. Both merging and splitting take a turn.
- A General moving onto the enemy back rank at any elevation promotes automatically
  to `1-1-1` and can no longer split. A compound sends the component that can reach
  the destination, leaving the rest and any riders at the source. A friendly piece
  occupying the destination blocks promotion.
- A General carries ordinary pieces when it moves. A General above another mover
  floats in place. An orthogonal General can capture an enemy directly above it.
- Rook, Bishop, Queen, King, and Knight movement rotates into the chosen plane.
- Pawns move normally on XY. On either XZ or YZ, every pawn may hop straight up
  one cell without a wall latch; an unmoved pawn may hop two cells. On YZ, a
  wall-latched pawn can also advance one rank while climbing or descending one
  Z cell and capture an enemy on either diagonal. Empty climb destinations must
  remain latched or supported. Upward excavation still requires a wall latch.
- En passant is available only on the immediate reply to a two-square pawn
  move and captures the passed pawn at its actual elevation.
- An unmoved King and Rook may castle on XY when they remain aligned on their
  home rank, every cell between them is empty, and the King is not under direct
  attack on its starting, crossing, or destination cell on any movement plane.
- A pawn reaching the enemy's far Y rank promotes at any elevation. Play pauses
  after landing so White can choose Queen, Rook, Bishop, Knight, or the pawn-only
  `(1,1,1)`-sliding Trishop; the bot chooses automatically. A pawn-origin piece
  must then return to its own home Y rank before its added true-3D movement
  awakens.
- A starting conventional piece other than a pawn awakens true-3D movement on
  reaching the enemy back rank. That movement is
  always available regardless of the selected plane. Promoted Bishops, Rooks,
  and Queens add Trishop rays; Kings add one-step space diagonals; Knights add
  every `(1,1,2)` permutation to their ordinary `(0,1,2)` jumps.
- Empty-cell destinations from true-3D movement are shown as small cubes centered
  in their cells; plane-based destinations retain their oriented flat markers.
- The opt-in Minesweeper addon generates a fresh randomized minefield with 90
  mines—20% of the 448 eligible cells below the excluded, guaranteed-safe top
  terrain layer. Its one-cell clue shell
  expands the 8×8×24 play volume to 10×10×26.
  Pregame zero-clue flood fills carve stable cavern systems beneath the surface.
- A selected Rook-, Bishop-, or Trishop-moving piece can freely scout one cell
  away using one chosen component of its movement pattern across all three
  planes at once. Queen and King can
  choose their Rook or Bishop component, while eligible promoted pieces also
  gain the Trishop component. Pawns and Knights cannot scout. Scouting returns
  one integer—the total mines in the scanned pattern—without revealing specific
  cells or consuming the turn.
- On bot turns, every available scouting pattern is used before search. The
  bot's blue clear markers and orange mine flags can be hidden without changing
  its accumulated knowledge.
- Standing above a mine is safe. Excavating or impact-cratering its terrain cell
  detonates it, destroying pieces in a 3×3×3 volume while leaving neighboring
  terrain intact.
- A falling piece that collides with a mine is destroyed at that contact point;
  its projectile path ends immediately and cannot continue through the blast.
- Conventional non-pawns may excavate reachable solid cells on their own Z level or above.
  Rooks, Bishops, and Queens stop one cell before the excavated cell; Knights
  excavate without moving; Kings enter the newly opened cell immediately.
- Unsupported drops of one cell are safe and allow pieces to form towers.
- A drop of two or more cells is an impact. Terrain shatters and ordinary pieces
  can be squashed. A tower that contains Generals cushions the impact.
- A cushioned impact pushes the Generals and their riders down by up to the fall
  distance. Each General absorbs three cells of impact, regardless of its mask.
  If an obstruction stops the descent, the residual impact can squash the piece
  beneath the Generals or crush the lowest General against terrain. Surviving
  attackers come to rest on the compressed stack.
- If an impact punches through unsupported terrain, the destroyed cell becomes
  the start of a new fall segment. Distance and damage reset there, then apply
  normally to each later impact.
- Falling pieces behave as vertical projectiles: every collision is resolved at
  contact, then any resulting cave-in or terrain fall settles before the next
  projectile segment is traced. Multi-impact falls therefore update the visible
  environment several times instead of committing all damage at the end.
- A piece falling four or more cells also perishes unless another piece breaks
  its fall.
- Moving a piece carries the contiguous ordinary pieces above it as a tower. If that
  transported tower falls two or more cells onto terrain, its moved bottom
  piece is squashed by the pieces above it and the impact leaves a crater.
- Pawns, Kings, Rooks, and Queens may move straight upward into cells currently
  occupied by a contiguous tower; those cells are vacated as the carried section
  translates upward. Kings, Rooks, and Queens capture an enemy immediately above
  them, while a Pawn cannot make that vertical capture and shifts the tower instead.
- Sliding Rooks, Bishops, and Queens sweep their carried towers through the
  whole path, where terrain or any non-carried piece blocks an intermediate
  step. At the landing cells above a captured tower base, a same-side piece
  obstructs the colliding carried member: that member and everything above it
  detach and fall normally. An opposing piece in that landing cell is captured.
  Knights jump and carry the tower upward from its base only until the first
  member whose destination intersects terrain. That member and the entire
  section above it stay behind and then obey gravity.
- When a piece drops two or more cells onto a stationary tower of ordinary pieces, it lands on top
  of that tower. The stationary tower's bottom piece is squashed into a new
  crater, the falling tower survives, and the combined survivors compress into
  one stack.
- When a flat solid 3×3 shelf has no solid cells anywhere in the 3×3 layer
  immediately beneath it, its center cell falls. Falling terrain squashes the
  first piece in its path, including a King.
- Capturing, squashing, or checkmating a King wins. A forced win can play out
  to the King's removal. Kings may cross attacked cells; an attacked King with
  no safe effective move is checkmated.
- Two unpromoted Kings get 50 moves each to promote. If neither promotes by
  the 100th turn, the game is drawn. When one King promotes, a fresh 100-turn
  clock starts for checkmate. Stalemate is a draw. A promoted King can
  checkmate an unpromoted King, while two promoted Kings draw immediately.
- A single Bishop can squash a King from above, and even a lone Knight can
  help trap one next to a pit.

The world renderer uses true 3D geometry rather than screen-space isometric
tiles. Its perspective camera begins side-aligned at 45 degrees, supports
continuous horizontal orbit and a pole-safe 180-degree vertical orbit from
underneath to overhead, translates along world Z with the arrow keys, and zooms
with the mouse wheel outside layer focus. Mine clues are centered in their cells
and built from depth-tested cuboids whose local plane continuously faces the camera.
It uses depth-tested cube faces, sculpted piece meshes, and true two-layer
isolation. Piece falls animate with acceleration
and a landing bounce; captures and crater changes are committed visually only
at impact, and pieces that perish fade during their fall.
