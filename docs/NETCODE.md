# Netcode Overview

This document explains the current netcode flow: signaling, handshake, input, prediction, snapshots, and metrics.

See also:
- `docs/NETWORK_STACK.md` for transport/signaling stack details.
- `docs/PROTOCOL.md` for message schemas and envelope format.

---

## Connection flow

1. **HTTPS signaling**
   - Client calls `POST /session` to get `sessionToken`.
   - Client calls `POST /webrtc/connect` to get an SDP offer and ICE servers.
   - Client sets the offer as remote description, creates an answer, and sends it to `POST /webrtc/answer`.
   - Client sends ICE candidates via `POST /webrtc/candidate` and polls `GET /webrtc/candidates`.

2. **DataChannels**
   - Server creates two channels: `afps_reliable` and `afps_unreliable`.
   - Client waits for both channels to open.

3. **Handshake**
   - Client sends `ClientHello` (FlatBuffers payload) on **reliable**.
   - Server validates the hello and responds with `ServerHello` on **reliable**.

4. **Gameplay**
   - Client sends `InputCmd`, `FireWeaponRequest`, `SetLoadoutRequest`, and `Ping` on **unreliable**.
   - Server sends `SnapshotBatch` (`StateSnapshot` keyframes and `StateSnapshotDelta` updates), `GameEvent` FX, and `Pong` on **unreliable**.
   - Server sends pickup spawn/taken, kill feed, and world-impact `GameEvent`s on **reliable**.

---

## Envelope sequencing

Every DataChannel message includes a binary header:

- `msgSeq`: monotonically increasing client sequence.
- `serverSeqAck`: last seen server `msgSeq`.

The server rejects non-monotonic sequences and logs abuse events.

---

## Tick model

- Server tick: `60 Hz`. After a stall the server runs at most half a second of missed ticks and drops the rest.
- Snapshot rate: `20 Hz`.
- Client prediction uses the server tick rate after `ServerHello`.
- Clients can read `snapshotKeyframeInterval` from `ServerHello` for diagnostics.
- `ServerHello.mapSeed` is used to select/generate the deterministic map so collision and pickup layout match the server world.

## Hitscan lag compensation

- The client draws other players slightly in the past (see Interpolation). Each `FireWeaponRequest` says which tick that was in `renderTick`, and the server rewinds hitscan targets to it, interpolating between recorded poses.
- The server does not take `renderTick` on trust. It records which tick each recent snapshot message described, and maps the newest `serverSeqAck` from that client back to a tick. `renderTick` is clamped to at most 150 ms before and 100 ms after that tick, which are the client's own interpolation and extrapolation limits.
- Rewind is capped at 250 ms in total. If the ack is 0 or older than the recorded snapshots, targets are not rewound.
- Only targets are rewound. Projectiles, explosions, and shockwaves use current positions.
- A shot waits until the server has simulated the input it was fired after (`inputSeq`), for at most 10 ticks. It leaves from the point on the shooter's own last three ticks of movement closest to the camera position in the request, so it never starts anywhere the shooter was not.
- Waiting does not change what a shot hits. The target tick, 250 ms limit included, is settled when the request arrives. A hitscan shot held for a weapon switch also keeps the shooter position it had when the hold began. A held projectile also starts from where the shooter was when they fired.
- Spread is drawn from a random key the server makes at startup and never sends (`server/src/spread.h`), so a client cannot work out where a shot will go.
- Shield state and facing are checked at the current tick.
- Dead players have no pose history, so they do not block shots, and a rewind never reaches back past a respawn.

## Hitscan world resolution

- Hitscan authority is server-side.
- World blocking for hitscan now uses dual-trace corner handling:
  - Eye-origin intent trace.
  - Muzzle-origin obstruction trace.
  - Near-muzzle grace retrace with one-collider ignore.
- This reduces false world blocks when firing around corners on AABB-heavy maps while preserving server authority.

---

## Snapshots

- All players' snapshots of one tick travel together in a `SnapshotBatch`, split only where it would outgrow a packet (`docs/PROTOCOL.md`). The rules below apply to each player in it separately.

- The server sends a full `StateSnapshot` every 5 snapshots by default (keyframe interval, configurable on the server).
- Between keyframes, the server sends `StateSnapshotDelta` with a bitmask of changed fields.
- The client applies deltas to the last keyframe. If that keyframe is missing, a delta that carries a position is completed from the newest known state and marked `partial`. Partial snapshots draw other players but never correct the local prediction. Other deltas without their keyframe are ignored.
  - Deltas with `mask: 0` are valid and indicate no field changes for that tick.

---

## Input sampling & sending

- The client samples input every frame and emits an `InputCmd` per simulation tick.
- Input commands are serialized via FlatBuffers and sent over the **unreliable** channel.
- `inputSeq` is strictly monotonic per connection and used for reconciliation.

---

## Prediction & reconciliation

- Client prediction uses a deterministic sim step per tick.
- Prediction collision now uses a multi-collider world (AABBs), not a single obstacle rectangle.
- Procedural map buildings provide per-model collider profiles with optional multi-part AABBs; profile parts are rotated per door-facing orientation before being installed into prediction.
- The server simulates exactly one input per tick for each player and acks the one it simulated (`server/src/input_queue.h`). It holds inputs just long enough to cover 98% of that client's recent arrival jitter, at most 5 ticks. With nothing to simulate it repeats the last input, then folds the late ones together to catch up. A player never gets more than one simulation step per tick.
- When a `StateSnapshot` arrives:
  1. Reset predicted state to the snapshot position.
  2. Restore predicted velocity from the snapshot (including vertical Z velocity).
  3. Replay un-acked inputs from history.
- History is capped (`MAX_HISTORY = 120`).
- When map seed or map data changes, the client updates the prediction collider set to keep movement/raycast parity with the active world.

---

## Interpolation

- Other players are played back from a buffer on one shared clock (`client/src/net/remote_timeline.ts`). The delay is one snapshot interval plus the measured arrival jitter, at most 150 ms.
- Positions follow the snapshot velocities between snapshots, except across impacts and dashes, where they move in a straight line. Yaw turns the short way round. Weapon, flags and health change when playback reaches their snapshot.
- Effects are shown at the tick they belong to. One that is over 150 ms late is dropped, except that the player's own shots, hit confirmations and kill feed entries are still shown up to 1 s late (`client/src/net/event_queue.ts`). A single long frame is enough to make them that late.
- When snapshots are missing, players are extrapolated for up to 100 ms and then held. They glide back to the real path when data returns. Deaths, respawns and teleports snap.
- `GameEvent` effects are played on the same clock, so they line up with the players on screen.
- The camera glides between predicted ticks and eases server corrections in over about 0.2 s (`client/src/net/view_smoother.ts`). Corrections over 1.5 m, such as respawns, are applied at once. Mouse look turns the camera on every frame.
- The local player has a separate snapshot buffer. If prediction has not started yet, rendering uses the interpolated snapshot.

---

## Match resets

- The server clears the match and respawns everyone in one tick (`server/src/tick.cpp`, state machine in `server/src/match.h`). It announces that tick when the warm-up or the results begin, so clients know it before it is drawn.
- Snapshots at and after the reset are keyframes. Pose history restarts, and a shot aimed at a tick before the reset is dropped.
- The client clears predicted ability state with the first snapshot from the reset on. Other players jump to their new place, however close it is. Projectiles and weapon cooldowns are dropped when the reset is drawn.

---

## Own effects without waiting

- The client shows its own muzzle flash, tracer, sound and casing when it sends a shot (`client/src/weapons/shot_prediction.ts`). When the server's `ShotFired` for that `clientShotSeq` arrives, it is not shown again. Impacts, decals, hit markers and dry-fire clicks always come from the server.
- A shot is only predicted when the server is expected to accept it: alive, not reloading, not overheated, ammo left after shots still in flight, outside the cooldown and outside the 0.1 s lockout after firing another weapon. Any other shot is shown when the server reports it.
- Dash and shockwave effects of the player start when the prediction uses them. The server's copy is ignored.
- `DamageTaken` is shown on arrival instead of on the playback clock.

---

## Leaving

- A page that is closed, reloaded or left closes its connection at once. The server then sends `PlayerLeft` to everyone else.
- A joined player who sends nothing for 5 seconds, after a crash or lost network, is disconnected (`silence_timeout` in `server/src/signaling.h`). Clients send at least one ping per second.
- Clients still drop a player they have heard nothing about for 8 seconds.

---

## Latency metrics

- Client sends `Ping` every second with `clientTimeMs`.
- Server replies `Pong` echoing the same timestamp.
- Client computes RTT and displays:
  - `rtt` (ms)
  - `snap` (snapshot age)
  - `drift` (prediction error)
- The HUD metrics also show `kf` (snapshot keyframe interval) from `ServerHello`, even before the first snapshot arrives.

---

## Determinism & WASM

- The shared C++ sim is the source of truth for movement.
- The client can load the WASM sim by setting:
  - `VITE_WASM_SIM_URL=/wasm/afps_sim.js`
- Optional parity check on startup:
  - `VITE_WASM_SIM_PARITY=1`
- Deterministic replay fixtures live in `shared/sim/replays/`.

---

## Known gaps

- A predicted tracer points straight ahead, because only the server knows the spread. The impact shows where the shot really went.
