#include "usage.h"

#include <sstream>

std::string UsageText(const char *argv0) {
  std::ostringstream out;
  out << "Usage: " << argv0
      << " --auth-token <token> [--host <host>] [--port <port>] [--cert <path> --key <path>] [--http]\n";
  out << "\nOptions:\n";
  out << "  --cert <path>   Path to TLS certificate (PEM, required for HTTPS)\n";
  out << "  --key <path>    Path to TLS private key (PEM, required for HTTPS)\n";
  out << "  --auth-token <token> Shared secret for session issuance\n";
  out << "  --host <host>   Bind host (default 0.0.0.0)\n";
  out << "  --port <port>   Bind port (default 7001)\n";
  out << "  --ice <url>     ICE server URL (repeatable)\n";
  out << "  --turn-secret <secret> TURN REST shared secret (enables time-limited credentials)\n";
  out << "  --turn-user <user> TURN REST username suffix (default afps)\n";
  out << "  --turn-ttl <seconds> TURN REST credential TTL (default 3600)\n";
  out << "  --snapshot-keyframe-interval <n> Keyframe interval in snapshots (default 5, 0=all)\n";
  out << "  --map-seed <n> Deterministic procedural map seed (default 0)\n";
  out << "  --map-mode <legacy|static> Authoritative map mode (default legacy)\n";
  out << "  --map-manifest <path> Static map manifest JSON path (required for --map-mode static)\n";
  out << "  --dump-map-signature Print deterministic map collider/pickup signature JSON and exit\n";
  out << "  --character-manifest <path> Character manifest JSON for allowlisting character ids\n";
  out << "  --max-pending-connections <n> Unfinished connections allowed per session (default 4)\n";
  out << "  --handshake-timeout <seconds> Drop connections that have not joined by then (default 30)\n";
  out << "  --match-mode <ffa|endless> Matches with a winner, or endless play (default ffa)\n";
  out << "  --match-kill-limit <n> Kills that win a match (default 20, 0=no limit)\n";
  out << "  --match-time-limit <seconds> Length of a match (default 300, 0=no limit)\n";
  out << "  --match-warmup <seconds> Countdown before a match (default 10)\n";
  out << "  --match-results <seconds> How long the results are shown (default 12)\n";
  out << "  --max-players <n> Players allowed at once (default 16, 0=no limit)\n";
  out << "  --udp-ports <first>-<last> UDP ports for game traffic (default: any)\n";
  out << "  --public-join   Let anyone join: POST /join-token needs no authorization\n";
  out << "  --join-secret <secret> Signs join tokens (default: random for each run)\n";
  out << "  --join-token-ttl <seconds> How long issued join tokens stay valid (default 120)\n";
  out << "  --metrics-token <token> Bearer token for GET /metrics (default: the auth token)\n";
  out << "  --bots <n>      Bots fill the game up to n players while anyone is there (default 4, 0=none)\n";
  out << "  --bot-difficulty <easy|normal|hard> How well bots play (default normal)\n";
  out << "  --http          Disable TLS (local development only)\n";
  out << "  -h, --help      Show this help text\n";
  out << "\nSecrets can also come from the environment: AFPS_AUTH_TOKEN, AFPS_JOIN_SECRET,\n"
         "AFPS_METRICS_TOKEN, AFPS_TURN_SECRET.\n";
  return out.str();
}
