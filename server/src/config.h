#pragma once

#include <cstdint>
#include <string>
#include <vector>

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
  bool use_https = true;
  bool show_help = false;
};

struct ParseResult {
  ServerConfig config;
  std::vector<std::string> errors;
};

ParseResult ParseArgs(int argc, const char *const *argv);
std::vector<std::string> ValidateConfig(const ServerConfig &config);
afps::match::Config BuildMatchConfig(const ServerConfig &config);
