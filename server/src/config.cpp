#include "config.h"

#include <algorithm>
#include <limits>
#include <sstream>
#include <string>

namespace {
// Tokens are public, so a short secret could be guessed from one of them.
constexpr size_t kMinJoinSecretBytes = 16;

int ParsePort(const std::string &value, std::vector<std::string> &errors) {
  try {
    size_t idx = 0;
    int port = std::stoi(value, &idx);
    if (idx != value.size()) {
      errors.push_back("Invalid port value: " + value);
      return -1;
    }
    if (port <= 0 || port > 65535) {
      errors.push_back("Port out of range: " + value);
      return -1;
    }
    return port;
  } catch (const std::exception &) {
    errors.push_back("Invalid port value: " + value);
    return -1;
  }
}

int ParseNonNegativeInt(const std::string &value, const std::string &label,
                        std::vector<std::string> &errors) {
  try {
    size_t idx = 0;
    int parsed = std::stoi(value, &idx);
    if (idx != value.size()) {
      errors.push_back("Invalid " + label + " value: " + value);
      return -1;
    }
    if (parsed < 0) {
      errors.push_back(label + " must be >= 0");
      return -1;
    }
    return parsed;
  } catch (const std::exception &) {
    errors.push_back("Invalid " + label + " value: " + value);
    return -1;
  }
}

uint32_t ParseUnsigned32(const std::string &value, const std::string &label,
                         std::vector<std::string> &errors, bool &ok) {
  ok = false;
  try {
    size_t idx = 0;
    const unsigned long long parsed = std::stoull(value, &idx);
    if (idx != value.size()) {
      errors.push_back("Invalid " + label + " value: " + value);
      return 0;
    }
    if (parsed > std::numeric_limits<uint32_t>::max()) {
      errors.push_back(label + " out of range: " + value);
      return 0;
    }
    ok = true;
    return static_cast<uint32_t>(parsed);
  } catch (const std::exception &) {
    errors.push_back("Invalid " + label + " value: " + value);
    return 0;
  }
}
}

ParseResult ParseArgs(int argc, const char *const *argv) {
  ParseResult result;

  for (int i = 1; i < argc; ++i) {
    std::string arg = argv[i];
    if (arg == "--help" || arg == "-h") {
      result.config.show_help = true;
      continue;
    }

    auto require_value = [&](const char *flag) -> std::string {
      if (i + 1 >= argc) {
        result.errors.push_back(std::string("Missing value for ") + flag);
        return {};
      }
      return std::string(argv[++i]);
    };

    if (arg == "--host") {
      auto value = require_value("--host");
      if (!value.empty()) {
        result.config.host = value;
      }
    } else if (arg == "--http") {
      result.config.use_https = false;
    } else if (arg == "--https") {
      result.config.use_https = true;
    } else if (arg == "--port") {
      auto value = require_value("--port");
      if (!value.empty()) {
        int port = ParsePort(value, result.errors);
        if (port > 0) {
          result.config.port = port;
        }
      }
    } else if (arg == "--cert") {
      auto value = require_value("--cert");
      if (!value.empty()) {
        result.config.cert_path = value;
      }
    } else if (arg == "--auth-token") {
      auto value = require_value("--auth-token");
      if (!value.empty()) {
        result.config.auth_token = value;
      }
    } else if (arg == "--key") {
      auto value = require_value("--key");
      if (!value.empty()) {
        result.config.key_path = value;
      }
    } else if (arg == "--ice") {
      auto value = require_value("--ice");
      if (!value.empty()) {
        result.config.ice_servers.push_back(value);
      }
    } else if (arg == "--turn-secret") {
      auto value = require_value("--turn-secret");
      result.config.turn_secret = value;
    } else if (arg == "--turn-user") {
      auto value = require_value("--turn-user");
      result.config.turn_user = value;
    } else if (arg == "--turn-ttl") {
      auto value = require_value("--turn-ttl");
      if (!value.empty()) {
        const int ttl = ParseNonNegativeInt(value, "turn ttl", result.errors);
        if (ttl >= 0) {
          result.config.turn_ttl_seconds = ttl;
        }
      }
    } else if (arg == "--snapshot-keyframe-interval") {
      auto value = require_value("--snapshot-keyframe-interval");
      if (!value.empty()) {
        const int interval = ParseNonNegativeInt(value, "snapshot keyframe interval",
                                                 result.errors);
        if (interval >= 0) {
          result.config.snapshot_keyframe_interval = interval;
        }
      }
    } else if (arg == "--map-seed") {
      auto value = require_value("--map-seed");
      if (!value.empty()) {
        bool ok = false;
        const uint32_t parsed = ParseUnsigned32(value, "map seed", result.errors, ok);
        if (ok) {
          result.config.map_seed = parsed;
        }
      }
    } else if (arg == "--map-mode") {
      auto value = require_value("--map-mode");
      if (!value.empty()) {
        result.config.map_mode = value;
      }
    } else if (arg == "--map-manifest") {
      auto value = require_value("--map-manifest");
      if (!value.empty()) {
        result.config.map_manifest_path = value;
      }
    } else if (arg == "--dump-map-signature") {
      result.config.dump_map_signature = true;
    } else if (arg == "--character-manifest") {
      auto value = require_value("--character-manifest");
      if (!value.empty()) {
        result.config.character_manifest_path = value;
      }
    } else if (arg == "--max-pending-connections") {
      auto value = require_value("--max-pending-connections");
      if (!value.empty()) {
        const int limit =
            ParseNonNegativeInt(value, "max pending connections", result.errors);
        if (limit >= 0) {
          result.config.max_pending_connections = limit;
        }
      }
    } else if (arg == "--handshake-timeout") {
      auto value = require_value("--handshake-timeout");
      if (!value.empty()) {
        const int seconds = ParseNonNegativeInt(value, "handshake timeout", result.errors);
        if (seconds >= 0) {
          result.config.handshake_timeout_seconds = seconds;
        }
      }
    } else if (arg == "--match-mode") {
      auto value = require_value("--match-mode");
      if (!value.empty()) {
        result.config.match_mode = value;
      }
    } else if (arg == "--match-kill-limit") {
      auto value = require_value("--match-kill-limit");
      if (!value.empty()) {
        const int parsed = ParseNonNegativeInt(value, "match kill limit", result.errors);
        if (parsed >= 0) {
          result.config.match_kill_limit = parsed;
        }
      }
    } else if (arg == "--match-time-limit") {
      auto value = require_value("--match-time-limit");
      if (!value.empty()) {
        const int parsed = ParseNonNegativeInt(value, "match time limit", result.errors);
        if (parsed >= 0) {
          result.config.match_time_limit_seconds = parsed;
        }
      }
    } else if (arg == "--match-warmup") {
      auto value = require_value("--match-warmup");
      if (!value.empty()) {
        const int parsed = ParseNonNegativeInt(value, "match warmup", result.errors);
        if (parsed >= 0) {
          result.config.match_warmup_seconds = parsed;
        }
      }
    } else if (arg == "--match-results") {
      auto value = require_value("--match-results");
      if (!value.empty()) {
        const int parsed = ParseNonNegativeInt(value, "match results", result.errors);
        if (parsed >= 0) {
          result.config.match_results_seconds = parsed;
        }
      }
    } else if (arg == "--max-players") {
      auto value = require_value("--max-players");
      if (!value.empty()) {
        const int limit = ParseNonNegativeInt(value, "max players", result.errors);
        if (limit >= 0) {
          result.config.max_players = limit;
        }
      }
    } else if (arg == "--join-secret") {
      result.config.join_secret = require_value("--join-secret");
    } else if (arg == "--join-token-ttl") {
      auto value = require_value("--join-token-ttl");
      if (!value.empty()) {
        const int ttl = ParseNonNegativeInt(value, "join token ttl", result.errors);
        if (ttl >= 0) {
          result.config.join_token_ttl_seconds = ttl;
        }
      }
    } else if (arg == "--public-join") {
      result.config.public_join = true;
    } else if (arg == "--metrics-token") {
      result.config.metrics_token = require_value("--metrics-token");
    } else if (arg == "--udp-ports") {
      auto value = require_value("--udp-ports");
      if (!value.empty()) {
        const size_t dash = value.find('-');
        const int begin = ParsePort(value.substr(0, dash), result.errors);
        const int end = dash == std::string::npos
                            ? begin
                            : ParsePort(value.substr(dash + 1), result.errors);
        if (begin > 0 && end > 0) {
          result.config.udp_port_begin = begin;
          result.config.udp_port_end = end;
        }
      }
    } else if (arg == "--bots") {
      auto value = require_value("--bots");
      if (!value.empty()) {
        const int parsed = ParseNonNegativeInt(value, "bots", result.errors);
        if (parsed >= 0) {
          result.config.bots = parsed;
        }
      }
    } else if (arg == "--bot-difficulty") {
      auto value = require_value("--bot-difficulty");
      if (!value.empty()) {
        result.config.bot_difficulty = value;
      }
    } else {
      result.errors.push_back("Unknown argument: " + arg);
    }
  }

  return result;
}

void ApplySecretsFromEnvironment(ServerConfig &config,
                                 const std::function<const char *(const char *)> &getenv) {
  const auto fill = [&getenv](std::string &target, const char *name) {
    const char *value = target.empty() ? getenv(name) : nullptr;
    if (value) {
      target = value;
    }
  };
  fill(config.auth_token, "AFPS_AUTH_TOKEN");
  fill(config.join_secret, "AFPS_JOIN_SECRET");
  fill(config.metrics_token, "AFPS_METRICS_TOKEN");
  fill(config.turn_secret, "AFPS_TURN_SECRET");
}

std::vector<std::string> ValidateConfig(const ServerConfig &config) {
  std::vector<std::string> errors;
  const bool runtime_mode = !config.dump_map_signature;
  if (runtime_mode && config.use_https) {
    if (config.cert_path.empty()) {
      errors.push_back("Missing --cert path");
    }
    if (config.key_path.empty()) {
      errors.push_back("Missing --key path");
    }
  }
  if (runtime_mode && config.auth_token.empty()) {
    errors.push_back("Missing --auth-token value (or AFPS_AUTH_TOKEN)");
  }
  if (config.snapshot_keyframe_interval < 0) {
    errors.push_back("Snapshot keyframe interval must be >= 0");
  }
  if (config.max_pending_connections <= 0) {
    errors.push_back("Max pending connections must be > 0");
  }
  if (config.handshake_timeout_seconds <= 0) {
    errors.push_back("Handshake timeout must be > 0");
  }
  if (config.join_token_ttl_seconds <= 0) {
    errors.push_back("Join token TTL must be > 0");
  }
  if (!config.join_secret.empty() && config.join_secret.size() < kMinJoinSecretBytes) {
    errors.push_back("Join secret must have at least 16 characters");
  }
  if (config.udp_port_begin > config.udp_port_end) {
    errors.push_back("--udp-ports must be <first>-<last>");
  } else if (config.udp_port_begin > 0 && config.max_players > 0 &&
             config.udp_port_end - config.udp_port_begin + 1 < config.max_players) {
    errors.push_back("--udp-ports needs at least one port per player");
  }
  if (!config.turn_secret.empty() && config.turn_ttl_seconds <= 0) {
    errors.push_back("TURN TTL must be > 0 when --turn-secret is set");
  }
  if (!(config.map_mode == "legacy" || config.map_mode == "static")) {
    errors.push_back("Map mode must be one of: legacy, static");
  }
  if (!(config.match_mode == "ffa" || config.match_mode == "endless")) {
    errors.push_back("Match mode must be one of: ffa, endless");
  }
  if (config.match_mode == "ffa" && config.match_kill_limit == 0 &&
      config.match_time_limit_seconds == 0) {
    errors.push_back("A match needs a kill limit or a time limit; use --match-mode endless for neither");
  }
  if (config.match_time_limit_seconds > afps::match::kMaxPhaseSeconds ||
      config.match_warmup_seconds > afps::match::kMaxPhaseSeconds ||
      config.match_results_seconds > afps::match::kMaxPhaseSeconds) {
    errors.push_back("Match times must be at most a day");
  }
  if (config.bots > afps::bots::kMaxPlayers) {
    errors.push_back("Bots must fill up to at most " + std::to_string(afps::bots::kMaxPlayers) +
                     " players");
  }
  if (!afps::bots::ParseDifficulty(config.bot_difficulty)) {
    errors.push_back("Bot difficulty must be one of: easy, normal, hard");
  }
  if (config.map_mode == "static" && config.map_manifest_path.empty()) {
    errors.push_back("Static map mode requires --map-manifest <path>");
  }
  return errors;
}

afps::match::Config BuildMatchConfig(const ServerConfig &config) {
  afps::match::Config match;
  match.mode = config.match_mode == "endless" ? afps::match::Mode::Endless
                                              : afps::match::Mode::FreeForAll;
  match.kill_limit = config.match_kill_limit;
  match.time_limit_seconds = config.match_time_limit_seconds;
  match.warmup_seconds = config.match_warmup_seconds;
  match.results_seconds = config.match_results_seconds;
  return match;
}

afps::bots::Config BuildBotConfig(const ServerConfig &config) {
  afps::bots::Config bots;
  bots.fill = config.max_players > 0 ? std::min(config.bots, config.max_players) : config.bots;
  bots.difficulty = afps::bots::ParseDifficulty(config.bot_difficulty)
                        .value_or(afps::bots::Difficulty::Normal);
  return bots;
}
