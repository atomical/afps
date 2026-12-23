#pragma once

#include <cstdint>
#include <functional>
#include <string>
#include <vector>

#include "bots.h"
#include "match.h"
#include "protocol.h"

struct ServerConfig {
  std::string host = "0.0.0.0";
  int port = 7001;
  std::string cert_path;
  std::string key_path;
  std::string auth_token;
  std::vector<std::string> ice_servers;
  std::string turn_secret;
  std::string turn_user = "afps";
  int turn_ttl_seconds = 3600;
  int snapshot_keyframe_interval = kSnapshotKeyframeInterval;
  uint32_t map_seed = 0;
  std::string map_mode = "legacy";
  std::string map_manifest_path;
  bool dump_map_signature = false;
  std::string character_manifest_path;
  int max_pending_connections = 4;
  int handshake_timeout_seconds = 30;
  std::string match_mode = "ffa";
  int match_kill_limit = 20;
  int match_time_limit_seconds = 300;
  int match_warmup_seconds = 10;
  int match_results_seconds = 12;
  int max_players = 16; // 0 = no limit
  // Signs join tokens. Random for each run when empty.
  std::string join_secret;
  int join_token_ttl_seconds = 120;
  bool public_join = false; // hand join tokens to anyone who asks
  std::string metrics_token;
  // UDP ports for game traffic. 0 lets the system choose.
  int udp_port_begin = 0;
  int udp_port_end = 0;
  // On by default so that whoever arrives first has a match to play. Never more than four in a game
  // because of bots, and none once four people are there.
  int bots = 4;
  std::string bot_difficulty = "normal";
  bool use_https = true;
  bool show_help = false;
};

struct ParseResult {
  ServerConfig config;
  std::vector<std::string> errors;
};

ParseResult ParseArgs(int argc, const char *const *argv);
// Fills secrets that were not given as arguments from AFPS_AUTH_TOKEN, AFPS_JOIN_SECRET,
// AFPS_METRICS_TOKEN and AFPS_TURN_SECRET. Arguments are visible to every user of the machine.
void ApplySecretsFromEnvironment(ServerConfig &config,
                                 const std::function<const char *(const char *)> &getenv);
std::vector<std::string> ValidateConfig(const ServerConfig &config);
afps::match::Config BuildMatchConfig(const ServerConfig &config);
// Without characters, which come from the manifest.
afps::bots::Config BuildBotConfig(const ServerConfig &config);
