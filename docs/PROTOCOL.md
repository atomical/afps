# AFPS Protocol (HTTP + WebRTC DataChannels)

This document describes the current signaling and gameplay protocol. Signaling is JSON over HTTPS; gameplay messages are FlatBuffers in a binary envelope over DataChannels.

---

## Versioning & constants

- Protocol version: `9`
- DataChannel labels:
  - Reliable: `afps_reliable`
  - Unreliable: `afps_unreliable`
- Server tick rate: `60` Hz
- Snapshot rate: `20` Hz
- Snapshot keyframe interval: `5` snapshots (configurable via `--snapshot-keyframe-interval`)
- Max DataChannel message size: `4096` bytes
- Max pending inputs per connection: `128`
- FlatBuffers schema: `shared/schema/afps_protocol.fbs`

---

## DataChannel envelope (binary)

All DataChannel messages use this header (little-endian), followed by a FlatBuffers payload:

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 4 | Magic `"AFPS"` |
| 4 | 2 | `protocolVersion` (u16) |
| 6 | 2 | `msgType` (u16) |
| 8 | 4 | `payloadBytes` (u32) |
| 12 | 4 | `msgSeq` (u32) |
| 16 | 4 | `serverSeqAck` (u32) |

`payloadBytes` is the length of the FlatBuffers root object that follows immediately after the header.

### Sequencing

- Clients must assign strictly increasing `msgSeq` values per connection.
- `serverSeqAck` echoes the last seen server `msgSeq`.
- On the reliable channel, a non-increasing `msgSeq` fails the handshake attempt.
- On the unreliable channel, messages can arrive out of order. The server silently ignores a message older than the newest one it has seen, and does not count it as invalid. The exception is a `FireWeaponRequest`, which is still processed. Each `clientShotSeq` fires once, whether it arrives late or repeated.
- Snapshots can also arrive out of order. The client ignores one older than the newest it has applied, apart from using it to fill a gap in another player's playback.

---

## Signaling HTTP API (JSON)

Base URL = `VITE_SIGNALING_URL` (HTTPS by default). All requests and responses are JSON.

### POST /session

Creates a short-lived session token. The token authorizes signaling only: a player who has completed the handshake stays connected after it expires.

Headers:
- `Authorization: Bearer <token>`: the server's auth token, or a join token

An expired join token gets `401 join_token_expired`, an unknown token `401 invalid_token`.

Response:
```json
{
  "sessionToken": "<hex>",
  "expiresAt": "2026-01-31T12:34:56Z"
}
```

Errors are JSON:
```json
{ "error": "<code>", "message": "<detail>" }
```

### POST /join-token

Issues a short-lived join token, which `/session` accepts in place of the auth token.

Needs `Authorization: Bearer <auth token>`, unless the server runs with `--public-join`.

```json
{ "joinToken": "v1.<expiry>.<random>.<signature>", "expiresAt": "2026-01-31T12:34:56Z" }
```

The signature is HMAC-SHA256, in hex, of everything before the last dot, keyed with `--join-secret`. The expiry is in unix seconds. Anyone with the secret can issue tokens (`tools/issue_join_token.py`).

### GET /metrics

Prometheus text. Needs `Authorization: Bearer <metrics token>`, or the auth token when no metrics token is set.

### GET /health

Public: `{ "status": "ok", "build": "<version>", "utc": "...", "https": true }`. The version comes from `git describe` at build time, or from `AFPS_BUILD_VERSION`.

### POST /webrtc/connect

Returns `503 server_full` when all `--max-players` slots are taken.

Request:
```json
{ "sessionToken": "<token>" }
```

Response:
```json
{
  "connectionId": "<hex>",
  "offer": { "type": "offer", "sdp": "..." },
  "iceServers": [
    { "urls": ["stun:..."] },
    { "urls": ["turn:turn.example.com:3478"], "username": "<turn-user>", "credential": "<turn-pass>" }
  ],
  "expiresAt": "2026-01-31T12:34:56Z"
}
```
TURN entries include `username` + `credential` (short-lived TURN REST password). `credentialType` may be supplied
as `"password"` by the server.

### POST /webrtc/answer

Request:
```json
{
  "sessionToken": "<token>",
  "connectionId": "<id>",
  "answer": { "type": "answer", "sdp": "..." }
}
```

The server also accepts a flattened format:
```json
{
  "sessionToken": "<token>",
  "connectionId": "<id>",
  "sdp": "...",
  "type": "answer"
}
```

Response:
```json
{ "status": "ok" }
```

### POST /webrtc/candidate

Request:
```json
{
  "sessionToken": "<token>",
  "connectionId": "<id>",
  "candidate": "candidate:...",
  "sdpMid": "0"
}
```

Server also accepts `mid` instead of `sdpMid`.

Response:
```json
{ "status": "ok" }
```

Send candidates only after `POST /webrtc/answer` succeeds. The server ignores candidates that arrive before the answer.

### GET /webrtc/candidates

Query params: `sessionToken`, `connectionId`

Response:
```json
{
  "candidates": [
    { "candidate": "candidate:...", "sdpMid": "0" }
  ]
}
```

---

## DataChannel handshake (FlatBuffers payloads)

### ClientHello (client → server, reliable)

Fields (see schema):
- `protocolVersion`
- `sessionToken`
- `connectionId`
- `build`
- `resumeNonce` (optional): the `connectionNonce` of this client's previous connection, to get its score in the running match back. It works once; an unknown value is ignored.

Validation rules:
- `protocolVersion` must match server expectations.
- `sessionToken` and `connectionId` must match signaling session.
- `build` is optional but if present must be non-empty.

### ServerHello (server → client, reliable)

Fields (see schema):
- `protocolVersion`
- `connectionId`
- `clientId`
- `serverTickRate`
- `snapshotRate`
- `snapshotKeyframeInterval`
- `motd` (optional)
- `connectionNonce` (optional)
- `mapSeed` (u32, deterministic world seed; `0` by default)

### Error (server → client, reliable)

Fields:
- `code`
- `message`

During the handshake this means the player was refused: `server_full` when the last slot was taken in the meantime, or `protocol_mismatch`. The client ends the attempt and shows the reason.

---

## Gameplay messages (FlatBuffers payloads)

### InputCmd (client → server, unreliable)

Fields include:
- `inputSeq` (monotonic)
- `moveX`, `moveY`
- `lookDeltaX`, `lookDeltaY`
- `viewYaw`, `viewPitch`
- `weaponSlot`, `jump`, `fire`, `sprint`, `dash`, `grapple`, `shield`, `shockwave`
- `recent` (v8): up to 8 earlier `InputCmd`s, oldest first, with strictly increasing `inputSeq` below this one. The client repeats its last 3 inputs so a lost message costs nothing. The server skips any it already has.
- `reload` (v9): asks to reload `weaponSlot`. The client sets it in one input per key press. The server acts only when it changes to true between simulated inputs, and ignores it for a full magazine, during a reload or while dead. It answers with `ReloadFx` and the reloading player flag.

### FireWeaponRequest / SetLoadoutRequest (client → server, unreliable)

Fields include:
- `FireWeaponRequest`: `weaponSlot`, `clientShotSeq`, and since v8:
  - `renderTick`: fractional server tick the client was drawing other players at. Negative means unknown. See `docs/NETCODE.md` for how the server limits it.
  - `inputSeq`: last input the client had predicted when it fired. The server holds the shot until it has simulated that input. Negative means unknown.
  - The client sends each shot three times: at once, and with the next two inputs.
- `SetLoadoutRequest`: `loadoutBits`

### SnapshotBatch (server → client, unreliable, v9)

- `keyframes`: `StateSnapshot`s
- `deltas`: `StateSnapshotDelta`s

Each client gets one batch per snapshot tick with every player in it, including itself. A batch is split into more messages, by whole players, before it would exceed 1100 bytes, so that each fits one packet. Every message stands on its own: losing one costs only the players in it. All messages of one tick describe the same `serverTick`.

Since v9 the server no longer sends the two types below as messages of their own. The client still accepts them.

### StateSnapshot / StateSnapshotDelta (server → client, inside SnapshotBatch)

Snapshots include:
- `serverTick`, `lastProcessedInputSeq`
- `posX/posY/posZ`, `velX/velY/velZ`
- `weaponSlot`, `dashCooldown`, `health`, `kills`, `deaths`
- `playerFlags`: bit 6 (v9) means hanging from a grapple rope
- `grappleXQ/YQ/ZQ` (v9): where that rope is attached, signed int16 at `0.01m`. Zero without a rope. Delta mask bit 17.

Deltas include a `mask` describing which fields are present.

### GameEvent (server → client, unreliable)

Examples:
- `HitConfirmed` (`damage` is the health actually removed, after shields; not sent for damage to yourself; `shielded` since v9)
- `ShotFired`: since v9 `clientShotSeq` is the number from the `FireWeaponRequest`, so the shooter can recognise a shot it has already shown. `-1` means unknown.
- `DamageTaken` (v9, only to the player who was hurt)
- `AbilityUsed` (v9)
- `ShotTrace` (hitscan impact/tracer metadata)
- `ProjectileSpawn`
- `ProjectileRemove`
- `PickupSpawned`
- `PickupTaken`
- `KillFeed` (sent on the reliable channel)

Event fields:
- `PickupSpawned`: `pickupId`, `kind` (`Health`/`Weapon`), `posXQ`, `posYQ`, `posZQ`, `weaponSlot`, `amount`
- `PickupTaken`: `pickupId`, optional `takerId`, `serverTick`
- `ShotTrace`: `dirOct*`, `hitDistQ`, `hitKind`, `surfaceType`, `normalOct*`, `showTracer`, `hitPosXQ/YQ/ZQ`
- `DamageTaken`: `damage` (health lost), `direction`, `shielded`. `direction` is one of 8 world compass sectors the damage came from: 0 is towards sim -y, and they count clockwise seen from above. `255` means no clear direction. The attacker and the exact angle are not sent.
- `AbilityUsed`: `playerId`, `ability` (`Dash`/`Shockwave`), `posXQ/YQ/ZQ` at `0.01m` (the feet for a dash, the centre of the blast for a shockwave), `dirYawQ`
- `KillFeed`: `killerId`, `victimId`, `cause` (`Unknown`/`Hitscan`/`Explosion`/`Shockwave`), `weaponSlot`. For a projectile, `weaponSlot` is the weapon that fired it, even if the killer has switched since; it has no meaning for a shockwave. `cause` and `weaponSlot` were appended, so messages from an older server read as `Unknown` and slot 0.

Quantization notes:
- `ShotTrace` hit positions use signed int16 quantization (`hitPos*Q`) at `0.01m` step.
- Pickup positions use signed int16 quantization (`*_Q`) with the same shared helpers as other gameplay FX.
- Server and client currently use a pickup position step of `1/16` meter.

### Ping / Pong (client ↔ server, unreliable)

- `Ping` carries `clientTimeMs`; `Pong` echoes it.

### PlayerProfile (server → client, reliable)

- `clientId`, `displayName`, `characterId`, `team`
- Also sent for bots, whose IDs start with `bot:`: to everyone when a bot joins, and to each new connection.

### MatchState (server → client, reliable)

Sent to everyone when the match changes phase, and to each player who joins. Nothing about it is sent on the unreliable channel. Clients work out every countdown from `phaseEndTick` and the server tick they are drawing.

- `phase`: `Endless`, `Waiting`, `Warmup`, `Live`, `Results`
- `serverTick`: when this was sent
- `phaseEndTick`: when the phase ends, `-1` if it has no end
- `resetTick`: the coming reset (end of warm-up or results), or else the last one. At that tick scores, projectiles, pickups, weapons and abilities are cleared and everyone respawns.
- `killLimit`, `timeLimitSeconds`: `0` for no limit
- `shortHanded`: a live match has too few players and ends at `phaseEndTick` unless someone joins
- `endReason`: `None`, `KillLimit`, `TimeLimit`, `PlayersLeft`
- `standings`: during `Results` only, in order: `clientId`, `nickname`, `place` (shared on a tie), `kills`, `deaths`. At most the first 24 plus the receiving player.

Scores during a match come from `kills` and `deaths` in the snapshots.

### PlayerLeft (server → client, reliable, v9)

- `clientId`. Sent once to everyone else when a player disconnects. Snapshots of that player that arrive later are ignored.

---

## Validation

- Envelope header must match magic, version, and payload length.
- Payloads are verified with FlatBuffers verifiers before parsing.
- Numerical inputs must be finite and within expected ranges.
- Input sequences are monotonic and bounded by rate limits.
