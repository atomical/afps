# AFPS Server (C++)

## Build (HTTPS)

```bash
cmake -S . -B build
cmake --build build
```

Builds are optimised unless `CMAKE_BUILD_TYPE` says otherwise. Use `-DCMAKE_BUILD_TYPE=Debug` for debugging.

Build uses FetchContent to pull libdatachannel by default. To disable WebRTC integration:

```bash
cmake -S . -B build -DAFPS_ENABLE_WEBRTC=OFF
cmake --build build
```

## Generate dev certs

```bash
cd certs
openssl req -x509 -newkey rsa:2048 -keyout key.pem -out cert.pem -days 365 -nodes -subj "/CN=localhost"
```

## Run

```bash
./build/afps_server --cert certs/cert.pem --key certs/key.pem --host 0.0.0.0 --port 7001
```

Deterministic procedural world seed:

```bash
./build/afps_server --cert certs/cert.pem --key certs/key.pem --map-seed 1337 --host 0.0.0.0 --port 7001
```

Optional: provide ICE servers (repeatable):

```bash
./build/afps_server --cert certs/cert.pem --key certs/key.pem --ice stun:stun.example.com:3478
```

Limits on connections that have not joined yet (defaults shown):

```bash
./build/afps_server ... --max-pending-connections 4 --handshake-timeout 30
```

- `--max-pending-connections`: unfinished connections one session may hold.
- `--handshake-timeout`: seconds before an unfinished connection is closed.

Players and access (`docs/DEPLOYMENT.md` explains them):

- `--max-players`: players allowed at once (default 16, 0 for no limit).
- `--public-join`, `--join-secret`, `--join-token-ttl`: join tokens.
- `--metrics-token`: token for `GET /metrics` (default: the auth token).
- `--udp-ports 40000-40099`: ports for game traffic.

```bash
curl -H "Authorization: Bearer devtoken" http://localhost:7001/metrics
```

## Load test

`afps_server_loadtest` joins a running server with players that move and shoot over real WebRTC, and reports tick cost and traffic. See `--help`.

## Tests

```bash
cmake -S . -B build
cmake --build build
ctest --test-dir build
```
