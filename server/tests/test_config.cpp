#include "doctest.h"

#include "config.h"

TEST_CASE("ParseArgs parses required flags") {
  const char *argv[] = {
      "afps_server",
      "--host",
      "127.0.0.1",
      "--port",
      "9000",
      "--cert",
      "cert.pem",
      "--key",
      "key.pem",
      "--auth-token",
      "secret",
      "--ice",
      "stun:stun.example.com:3478",
      "--turn-secret",
      "turnsecret",
      "--turn-user",
      "afps",
      "--turn-ttl",
      "600",
      "--snapshot-keyframe-interval",
      "3",
      "--map-seed",
      "42",
      "--map-mode",
      "legacy",
      "--max-pending-connections",
      "2",
      "--handshake-timeout",
      "12"};
  const int argc = static_cast<int>(sizeof(argv) / sizeof(argv[0]));

  const auto result = ParseArgs(argc, argv);

  CHECK(result.errors.empty());
  CHECK(result.config.max_pending_connections == 2);
  CHECK(result.config.handshake_timeout_seconds == 12);
  CHECK(result.config.host == "127.0.0.1");
  CHECK(result.config.port == 9000);
  CHECK(result.config.cert_path == "cert.pem");
  CHECK(result.config.key_path == "key.pem");
  CHECK(result.config.auth_token == "secret");
  CHECK(result.config.ice_servers.size() == 1);
  CHECK(result.config.ice_servers[0] == "stun:stun.example.com:3478");
  CHECK(result.config.turn_secret == "turnsecret");
  CHECK(result.config.turn_user == "afps");
  CHECK(result.config.turn_ttl_seconds == 600);
  CHECK(result.config.snapshot_keyframe_interval == 3);
  CHECK(result.config.map_seed == 42u);
  CHECK(result.config.map_mode == "legacy");
  CHECK(result.config.use_https);
}

TEST_CASE("ParseArgs reports missing values") {
  const char *argv[] = {"afps_server", "--port"};
  const int argc = static_cast<int>(sizeof(argv) / sizeof(argv[0]));

  const auto result = ParseArgs(argc, argv);

  CHECK(result.errors.size() == 1);
  CHECK(result.errors[0] == "Missing value for --port");
}

TEST_CASE("ValidateConfig requires cert and key when HTTPS") {
  ServerConfig config;
  config.cert_path = "";
  config.key_path = "";
  config.auth_token = "";

  const auto errors = ValidateConfig(config);

  CHECK(errors.size() == 3);
}

TEST_CASE("ValidateConfig skips cert and key when HTTP") {
  ServerConfig config;
  config.use_https = false;
  config.cert_path = "";
  config.key_path = "";
  config.auth_token = "";

  const auto errors = ValidateConfig(config);

  CHECK(errors.size() == 1);
}

TEST_CASE("ValidateConfig requires TURN ttl when secret set") {
  ServerConfig config;
  config.use_https = false;
  config.auth_token = "secret";
  config.turn_secret = "turnsecret";
  config.turn_ttl_seconds = 0;

  const auto errors = ValidateConfig(config);

  CHECK(errors.size() == 1);
  CHECK(errors[0].find("TURN TTL") != std::string::npos);
}

TEST_CASE("ParseArgs accepts --http") {
  const char *argv[] = {
      "afps_server",
      "--http",
      "--auth-token",
      "secret"};
  const int argc = static_cast<int>(sizeof(argv) / sizeof(argv[0]));

  const auto result = ParseArgs(argc, argv);

  CHECK(result.errors.empty());
  CHECK(result.config.use_https == false);
  CHECK(result.config.auth_token == "secret");
}

TEST_CASE("ParseArgs accepts --character-manifest") {
  const char *argv[] = {
      "afps_server",
      "--character-manifest",
      "manifest.json",
      "--auth-token",
      "secret"};
  const int argc = static_cast<int>(sizeof(argv) / sizeof(argv[0]));

  const auto result = ParseArgs(argc, argv);

  CHECK(result.errors.empty());
  CHECK(result.config.character_manifest_path == "manifest.json");
}

TEST_CASE("ParseArgs accepts static map mode + manifest") {
  const char *argv[] = {
      "afps_server",
      "--map-mode",
      "static",
      "--map-manifest",
      "map.json",
      "--auth-token",
      "secret"};
  const int argc = static_cast<int>(sizeof(argv) / sizeof(argv[0]));

  const auto result = ParseArgs(argc, argv);

  CHECK(result.errors.empty());
  CHECK(result.config.map_mode == "static");
  CHECK(result.config.map_manifest_path == "map.json");
}

TEST_CASE("ParseArgs accepts --dump-map-signature") {
  const char *argv[] = {
      "afps_server",
      "--dump-map-signature",
      "--map-mode",
      "legacy"};
  const int argc = static_cast<int>(sizeof(argv) / sizeof(argv[0]));

  const auto result = ParseArgs(argc, argv);

  CHECK(result.errors.empty());
  CHECK(result.config.dump_map_signature == true);
}

TEST_CASE("ValidateConfig requires static manifest path in static mode") {
  ServerConfig config;
  config.use_https = false;
  config.auth_token = "secret";
  config.map_mode = "static";
  config.map_manifest_path.clear();

  const auto errors = ValidateConfig(config);

  CHECK(errors.size() == 1);
  CHECK(errors[0].find("--map-manifest") != std::string::npos);
}

TEST_CASE("ValidateConfig skips auth and TLS requirements for map signature dump mode") {
  ServerConfig config;
  config.use_https = true;
  config.auth_token.clear();
  config.dump_map_signature = true;
  config.map_mode = "legacy";

  const auto errors = ValidateConfig(config);

  CHECK(errors.empty());
}

TEST_CASE("ValidateConfig requires positive connection limits") {
  ServerConfig config;
  config.use_https = false;
  config.auth_token = "secret";
  CHECK(ValidateConfig(config).empty());

  config.max_pending_connections = 0;
  config.handshake_timeout_seconds = 0;
  CHECK(ValidateConfig(config).size() == 2);
}

TEST_CASE("Match options default to a free-for-all and can be changed") {
  ServerConfig config;
  config.use_https = false;
  config.auth_token = "secret";
  CHECK(ValidateConfig(config).empty());
  const auto defaults = BuildMatchConfig(config);
  CHECK(defaults.mode == afps::match::Mode::FreeForAll);
  CHECK(defaults.kill_limit == 20);
  CHECK(defaults.time_limit_seconds == 300);

  const char *args[] = {"server",         "--match-kill-limit", "7", "--match-time-limit", "90",
                        "--match-warmup", "3",                  "--match-results",         "4"};
  const auto result = ParseArgs(9, args);
  CHECK(result.errors.empty());
  const auto match = BuildMatchConfig(result.config);
  CHECK(match.kill_limit == 7);
  CHECK(match.time_limit_seconds == 90);
  CHECK(match.warmup_seconds == 3);
  CHECK(match.results_seconds == 4);

  const char *endless[] = {"server", "--match-mode", "endless"};
  CHECK(BuildMatchConfig(ParseArgs(3, endless).config).mode == afps::match::Mode::Endless);
}

TEST_CASE("ValidateConfig rejects matches that could never end") {
  ServerConfig config;
  config.use_https = false;
  config.auth_token = "secret";
  config.match_kill_limit = 0;
  CHECK(ValidateConfig(config).empty());
  config.match_time_limit_seconds = 0;
  CHECK(ValidateConfig(config).size() == 1);
  config.match_mode = "endless";
  CHECK(ValidateConfig(config).empty());
  config.match_mode = "deathmatch";
  CHECK(ValidateConfig(config).size() == 1);
  config.match_mode = "ffa";
  config.match_time_limit_seconds = 100000000;
  CHECK(ValidateConfig(config).size() == 1);
}

TEST_CASE("ParseArgs accepts hosting options") {
  const char *argv[] = {"afps_server",     "--max-players", "24",   "--public-join",
                        "--join-secret",   "sixteen chars ok", "--join-token-ttl", "300",
                        "--metrics-token", "scrape",        "--udp-ports", "40000-40050"};
  const int argc = static_cast<int>(sizeof(argv) / sizeof(argv[0]));

  auto result = ParseArgs(argc, argv);

  CHECK(result.errors.empty());
  CHECK(result.config.max_players == 24);
  CHECK(result.config.public_join);
  CHECK(result.config.join_secret == "sixteen chars ok");
  CHECK(result.config.join_token_ttl_seconds == 300);
  CHECK(result.config.metrics_token == "scrape");
  CHECK(result.config.udp_port_begin == 40000);
  CHECK(result.config.udp_port_end == 40050);

  const char *single[] = {"afps_server", "--udp-ports", "40000"};
  CHECK(ParseArgs(3, single).config.udp_port_end == 40000);
  const char *bad[] = {"afps_server", "--udp-ports", "40000-", "--max-players", "-1",
                       "--join-token-ttl", "x"};
  CHECK(ParseArgs(7, bad).errors.size() == 3);
}

TEST_CASE("ValidateConfig checks hosting options") {
  ServerConfig config;
  config.use_https = false;
  config.auth_token = "secret";
  CHECK(config.max_players == 16);
  CHECK_FALSE(config.public_join);

  config.join_secret = "too short";
  config.join_token_ttl_seconds = 0;
  config.udp_port_begin = 40010;
  config.udp_port_end = 40000;
  CHECK(ValidateConfig(config).size() == 3);

  config.join_secret.clear();
  config.join_token_ttl_seconds = 60;
  config.udp_port_end = 40024;
  REQUIRE(ValidateConfig(config).size() == 1);
  CHECK(ValidateConfig(config)[0].find("one port per player") != std::string::npos);
  config.udp_port_end = 40025;
  CHECK(ValidateConfig(config).empty());
}

TEST_CASE("Secrets come from the environment unless given as arguments") {
  ServerConfig config;
  config.metrics_token = "argument";
  ApplySecretsFromEnvironment(config, [](const char *name) -> const char * {
    const std::string key = name;
    if (key == "AFPS_AUTH_TOKEN") return "from env";
    if (key == "AFPS_METRICS_TOKEN") return "ignored";
    return nullptr;
  });
  CHECK(config.auth_token == "from env");
  CHECK(config.metrics_token == "argument");
  CHECK(config.join_secret.empty());
}

TEST_CASE("Bots fill up to four players by default and can be turned off") {
  const auto defaults = BuildBotConfig(ServerConfig{});
  CHECK(defaults.fill == 4);
  CHECK(defaults.difficulty == afps::bots::Difficulty::Normal);

  const char *args[] = {"server", "--bots", "0", "--bot-difficulty", "hard"};
  const auto result = ParseArgs(5, args);
  CHECK(result.errors.empty());
  CHECK(BuildBotConfig(result.config).fill == 0);
  CHECK(BuildBotConfig(result.config).difficulty == afps::bots::Difficulty::Hard);
  // A small server is not overfilled by bots.
  ServerConfig small;
  small.max_players = 2;
  CHECK(BuildBotConfig(small).fill == 2);
  small.max_players = 0;
  CHECK(BuildBotConfig(small).fill == 4);

  ServerConfig config;
  config.use_https = false;
  config.auth_token = "secret";
  CHECK(ValidateConfig(config).empty());
  config.bots = 33;
  CHECK(ValidateConfig(config).size() == 1);
  config.bots = 0;
  config.bot_difficulty = "impossible";
  CHECK(ValidateConfig(config).size() == 1);
  const char *negative[] = {"server", "--bots", "-1"};
  CHECK(ParseArgs(3, negative).errors.size() == 1);
}
