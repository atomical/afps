# Hosting a public server

One `afps_server` process is one match. The page is static files that can be hosted anywhere.

---

## 1. Server

```bash
cmake -S server -B server/build     # optimised by default
cmake --build server/build --target afps_server

export AFPS_AUTH_TOKEN="$(openssl rand -hex 32)"
export AFPS_METRICS_TOKEN="$(openssl rand -hex 32)"
./server/build/afps_server \
  --cert /etc/letsencrypt/live/play.example.com/fullchain.pem \
  --key /etc/letsencrypt/live/play.example.com/privkey.pem \
  --port 7001 --udp-ports 40000-40099 --max-players 16 \
  --ice stun:stun.example.com:3478 \
  --public-join
```

Give secrets through the environment, because command lines are visible to every user of the machine. Run it from the repository: it reads collision meshes and the character list from there.

**Firewall.** Open TCP for `--port`, and UDP for `--udp-ports`. Each connection takes one UDP port, including connections that are still being set up or have just dropped, so open several times `--max-players`.

**NAT.** If the machine does not hold its public address itself (most cloud VMs), it needs a STUN server in `--ice` to learn it. Players behind strict firewalls also need TURN: `docs/TURN.md`.

**Reverse proxy.** Signaling can sit behind one, but game traffic goes straight to the UDP ports. The HTTP rate limit counts by remote address and does not read `X-Forwarded-For`, so behind a proxy all players share one allowance (40 requests, refilled at 20 per second). Rate-limit at the proxy as well.

**Linux priority.** The tick thread asks for nice -10. Without permission it logs `running at normal priority` and still works. With systemd, `LimitNICE=-10` allows it.

## 2. Page

```bash
cd client
VITE_SIGNALING_URL=https://play.example.com:7001 npm run build
```

Upload `client/dist`. **Do not set `VITE_SIGNALING_AUTH_TOKEN` for a public build.** Everything in a `VITE_` variable is readable by every visitor. That variable is for local development.

Map settings (`VITE_PROCEDURAL_MAP`, `VITE_MAP_MANIFEST_URL`) must match the server's `--map-mode`. The seed is sent by the server.

## 3. Who can join

Players join with a **join token**: signed, valid for a short time, and only good for joining. The page looks for one before each connection:

| Setup | Server | How players join |
| --- | --- | --- |
| Open to anyone | `--public-join` | The page asks the server for a token |
| Invite only | `AFPS_JOIN_SECRET` set, no `--public-join` | Invite links |
| Your own site decides | `AFPS_JOIN_SECRET` set, page built with `VITE_JOIN_TOKEN_URL` | Your site answers a `POST` with `{"joinToken": "..."}` |

Make an invite link:

```bash
AFPS_JOIN_SECRET=... ./tools/issue_join_token.py --ttl 14400 --url https://play.example.com/
```

- A token is not single-use. Anyone with the link can join until it expires.
- Expiry does not end a running game, but a player who has to reconnect after it needs a new link. Choose a lifetime that covers the session.
- Without `AFPS_JOIN_SECRET` the server makes a new secret at each start, which is fine for `--public-join`. Set it for invites, or links stop working when the server restarts.
- To cancel every outstanding token, change the secret and restart.
- `--public-join` keeps the long-lived token out of the page. It does not stop bots, since anyone may ask for a token. The player cap and rate limits still apply.

## 4. Player cap

`--max-players` (default 16, 0 for no limit). When all slots are taken, new players see "Server full: all 16 player slots are taken" and the page keeps retrying. A player who loses their connection holds the slot until the server notices, which can take about 30 seconds.

## 5. Monitoring

`GET /health` is public and reports the build version. `GET /metrics` is Prometheus text and needs a token:

```yaml
scrape_configs:
  - job_name: afps
    scheme: https
    authorization: { credentials: <AFPS_METRICS_TOKEN> }
    static_configs: [{ targets: ["play.example.com:7001"] }]
```

Worth an alert:

- `rate(afps_ticks_dropped_total[1m]) > 0`: the game ran slower than real time.
- `rate(afps_ticks_late_total[1m]) > 1`: it is close to that.
- `afps_tick_duration_seconds{quantile="0.99"} > 0.008`: half the 16.7 ms tick is used up. If `afps_tick_cpu_seconds` is much lower, the machine is busy with something else.
- `afps_tick_start_delay_seconds`: how late the system wakes the tick thread.

Percentiles cover the last 3600 ticks, one minute.

Logs go to standard output as JSON lines, written by a separate thread. If nothing reads them the game carries on, and lines beyond 4 MiB are dropped and counted.

## 6. How many players fit

Measure on the machine that will host it, with the server running with `--bots 0` so that only the clients count:

```bash
cmake --build server/build --target afps_server_loadtest
./server/build/afps_server_loadtest --url https://play.example.com:7001 --auth-token "$AFPS_AUTH_TOKEN" \
  --clients 16 --seconds 30 --delay 40 --jitter 15 --loss 1
```

Each client is a real WebRTC connection that moves and shoots. `--delay`, `--jitter` and `--loss` apply in both directions. Measured on an Apple M-series laptop that was also running other heavy work, 15 seconds each:

| Players | Tick time mean / p99 | To each client | Out of the server |
| --- | --- | --- | --- |
| 2 | 0.08 / 0.27 ms | 5.6 kB/s, 23 messages/s | 11 kB/s |
| 4 | 0.21 / 0.74 ms | 11.8 kB/s, 30 messages/s | 47 kB/s |
| 8 | 0.27 / 0.89 ms | 22 kB/s, 43 messages/s | 180 kB/s |
| 16 | 0.80 / 2.24 ms | 42 kB/s, 78 messages/s | 670 kB/s |

These count game messages. Encryption and packet headers add roughly 90 bytes per packet.

CPU is not the limit at 16 players. Lossy connections are: with 40 ms each way and 3% loss, round trips stayed near 105 ms at 8 players but rose to about 250 ms (median) at 16, because the transport slows down when packets are lost.
