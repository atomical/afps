# Security Notes

This document summarizes the current security posture and remaining gaps.

---

## Transport security

- HTTPS is the default for all signaling endpoints, with HSTS enabled.
- HTTP is allowed only with `--http` for local dev.
- WebRTC DataChannels run over DTLS/SCTP (encrypted by default).

---

## Authentication

- `/session` requires a Bearer token when `--auth-token` is configured.
- If `--auth-token` is empty, the endpoint is open (dev mode).

Auth errors are returned as:
```json
{ "error": "<code>", "message": "<detail>" }
```

---

## Rate limits & size limits

HTTP layer (pre-routing):
- Token bucket keyed by `remote_addr`.
- Capacity: `40` tokens, refill: `20`/sec.
- Max request payload: `32 KiB`.

Signaling layer:
- Rate limit per session token and per connection ID. Unknown tokens and IDs are rejected without being counted.
- A session may hold `--max-pending-connections` (default `4`) connections that have not finished the handshake; more are refused with `429 too_many_connections`.
- Connections that have not finished the handshake after `--handshake-timeout` (default `30`) seconds are closed.
- Joined players who send nothing for 5 seconds are disconnected.
- Neither limit caps the number of players or sessions.

DataChannel layer:
- Max message size: `4096` bytes.
- Input rate limiter per connection:
  - `input_max_tokens = 120`
  - `input_refill_per_second = 120`
- Pending input queue cap: `128` inputs.

Abuse handling:
- Counts are per message, and fade over time, so occasional faults and one-off bursts do not add up.
- Invalid messages: the connection closes at `max_invalid_inputs = 5`, fading by `0.1`/sec. Reliable messages after the handshake count as invalid.
- Rate-limit drops: the connection closes at `max_rate_limit_drops = 600`, fading by `10`/sec. A client that stalls for several seconds and sends its backlog at once stays connected.

Session tokens and connection IDs come from OpenSSL's random generator, or the operating system's when OpenSSL is disabled.

---

## Validation

- All DataChannel messages are validated via the binary header (magic/version/length).
- FlatBuffers payloads are verified before parsing.
- Numerical inputs must be finite and within expected ranges.
- `msgSeq` and `inputSeq` must be monotonic per connection.

---

## Observability

- HTTP requests include `X-Request-Id` and are logged in JSON.
- Audit logs capture:
  - auth failures
  - session issuance
  - connection creation/handshake completion/closure
  - invalid DataChannel messages and rate limits

---

## TURN

- A coturn deployment recipe lives in `tools/turn/`.
- TURN REST credentials are generated per connection when `--turn-secret` is set.
- Configure signaling with:
  - `--ice turn:turn.example.com:3478`
  - `--turn-secret <shared-secret>`
  - `--turn-user <suffix>`
  - `--turn-ttl <seconds>`
- A helper generator is available: `tools/turn_rest_credentials.py`.

---

## Known gaps / TODOs

- CSRF protection (only relevant if cookies are introduced).
- TLS certificate rotation/pinning policy.
