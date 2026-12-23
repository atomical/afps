# AFPS Browser Game

Living spec: `docs/LIVING_SPEC.md`.

## Docs

- Engine stack overview: `docs/ENGINE_STACK.md`
- Network stack overview: `docs/NETWORK_STACK.md`
- Protocol reference: `docs/PROTOCOL.md`
- Netcode flow: `docs/NETCODE.md`
- Rendering: `docs/RENDERING.md`
- Hosting a public server: `docs/DEPLOYMENT.md`
- Weapon mount editor: `docs/WEAPON_MOUNT_EDITOR.md`
- Advanced suburban map generation: `docs/ADVANCED_SUBURBAN_GENERATOR.md`
- World collision meshes + shot-debug triage: `docs/WORLD_COLLISION_MESHES.md`
- Rectangle collider strategy matrix: `docs/RECTANGLE_COLLIDER_OPTIONS.md`

## Controls

- `WASD` / arrow keys: movement
- `Space`: jump
- `C`: crouch
- Mouse left/right: fire / ADS
- `R`: reload
- `1` to `9`, `0`, `-`, `=`, `[`, `]` (or mouse wheel): weapon select
- `V`: shockwave
- `Escape`: settings (audio, keys, controls, graphics, loadout)
- `P` (hold): scoreboard overlay (player + kills)
- `N`: toggle player name tags
- `` ` `` (backquote): toggle debug overlays and print local coords

## Client

```bash
cd client
npm install
npm run dev
```

To auto-connect to the signaling server, set:

```bash
VITE_SIGNALING_URL=http://localhost:7001 VITE_SIGNALING_AUTH_TOKEN=devtoken npm run dev
```

The auth token is for local use only: anything built into the page is public. `docs/DEPLOYMENT.md` explains join tokens.

Optional map/debug flags:

```bash
VITE_PROCEDURAL_MAP=true \
VITE_PROCEDURAL_GENERATOR=advanced \
VITE_PROCEDURAL_CLOUDS=true \
VITE_DEBUG_COLLIDERS=true \
VITE_DEBUG_INTERIORS=true \
VITE_DEBUG_ROAD_GRAPH=true \
npm run dev
```

Disable procedural cloud layer (enabled by default on procedural maps):

```bash
VITE_PROCEDURAL_CLOUDS=false npm run dev
```

For static map manifests (including generated advanced maps), override the manifest URL:

```bash
VITE_PROCEDURAL_MAP=false \
VITE_MAP_MANIFEST_URL=/assets/environments/generated/advanced_map.json \
npm run dev
```

To run server + client together (HTTP signaling, default):

```bash
./tools/run_dev.sh
```

`run_dev.sh` defaults the server world-hit backend to `mesh_only` (triangle-authoritative building hits). Override with:

```bash
./tools/run_dev.sh --world-hit-backend hybrid
```

To enable shot debug logging and write per-shot JSON lines to `tmp/shot_debug.log`:

```bash
AFPS_WORLD_HIT_BACKEND=mesh_only AFPS_LOG_SHOTS=1 AFPS_SHOT_LOG_PATH=tmp/shot_debug.log ./tools/run_dev.sh

# rebuild building mesh-collider registry from OBJ assets
node tools/build_collision_meshes.mjs
```

Server startup now auto-builds the collision mesh registry when the file is missing, any prefab is missing explicit `triangles`, or the map uses a prefab it does not have.

Map mode/seed with `run_dev.sh`:

```bash
# Procedural map (default): streets, houses, walls, barriers and trees from a seed that the
# server sends to its clients:
./tools/run_dev.sh --procedural --map-seed 1337

# Advanced suburban (parity-safe): generates a static manifest and uses it on client+server:
./tools/run_dev.sh --advanced-generator --map-seed 1337

# The same default generator, named explicitly:
./tools/run_dev.sh --procedural --legacy-generator --map-seed 1337

# Static client map manifest:
./tools/run_dev.sh --static
```

Map parity matrix check (legacy, static manifest, advanced-generator manifest):

```bash
node tools/check_map_parity.mjs
```

CI also runs this as a dedicated required job (`map-parity`) in `.github/workflows/ci.yml`.

Two real clients in a real match, one killing the other (needs a built server; same CI job):

```bash
cd client
npm run test:match                    # AFPS_SERVER_BIN picks another server
AFPS_MATCH_DRAW=1 npm run test:match  # also draw, and save screenshots
```

Full test suite:

```bash
# strict (default): coverage threshold failures fail the suite
./tools/run_all_tests.sh

# optional: if coverage gate fails, rerun client unit tests without coverage
CLIENT_COVERAGE_MODE=optional ./tools/run_all_tests.sh

# off: skip coverage-gated unit run and execute unit tests without coverage
CLIENT_COVERAGE_MODE=off ./tools/run_all_tests.sh
```

To enable the WASM sim (requires Emscripten):

```bash
cd client
npm run wasm:build
VITE_WASM_SIM_URL=/wasm/afps_sim.js npm run dev
```

Optional parity check on startup:

```bash
VITE_WASM_SIM_PARITY=1 VITE_WASM_SIM_URL=/wasm/afps_sim.js npm run dev
```

Offline parity check against the built WASM module:

```bash
cd client
npm run wasm:check
```

## Server

```bash
cd server
cmake -S . -B build
cmake --build build
./build/afps_server --http --auth-token devtoken --host 0.0.0.0 --port 7001 --snapshot-keyframe-interval 5
```

Recommended (strict collision-mesh validation + auto-rebuild if needed):

```bash
AFPS_STRICT_COLLISION_MESH=1 \
AFPS_WORLD_HIT_BACKEND=mesh_only \
./build/afps_server --http --auth-token devtoken --host 0.0.0.0 --port 7001 --snapshot-keyframe-interval 5
```

Set a deterministic procedural map seed:

```bash
./build/afps_server --http --auth-token devtoken --map-seed 1337
```

The server plays free-for-all matches: first to 20 kills or 5 minutes, with a 10 s warm-up and 12 s of results, once two players are there, bots included. Change that with `--match-kill-limit`, `--match-time-limit`, `--match-warmup` and `--match-results` (`0` removes a limit), or use `--match-mode endless` to play without matches.

Bots fill the game up to 4 players while anyone is connected, so one person can play a match. Set the number with `--bots` (`0` for none) and their skill with `--bot-difficulty easy|normal|hard`.

`--snapshot-keyframe-interval` controls how often each player's full `StateSnapshot` keyframe is sent (0 = always full).

To run HTTPS locally (optional):

```bash
cd server
mkdir -p certs
openssl req -x509 -newkey rsa:2048 -keyout certs/key.pem -out certs/cert.pem -days 365 -nodes -subj "/CN=localhost"
./build/afps_server --cert certs/cert.pem --key certs/key.pem --auth-token devtoken --host 0.0.0.0 --port 7001 --snapshot-keyframe-interval 5
```

TURN (coturn) setup and TURN REST credentials:

```bash
./build/afps_server --auth-token devtoken --ice turn:turn.example.com:3478 --turn-secret supersecret
```

See `docs/TURN.md` for the full coturn recipe.

Load test with real WebRTC clients against a running server (start it with `--bots 0`, so that only the clients are measured):

```bash
./server/build/afps_server_loadtest --clients 8 --seconds 20 --delay 40 --jitter 15 --loss 1
```
