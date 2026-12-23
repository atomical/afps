#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <map>
#include <memory>
#include <numeric>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include <nlohmann/json.hpp>

#include "headless_client.h"
#include "httplib.h"

namespace {
using json = nlohmann::json;
using Clock = std::chrono::steady_clock;

struct Options {
  int clients = 4;
  double seconds = 20.0;
  double warmup_seconds = 3.0;
  uint32_t seed = 1337;
  ServerTarget server{"http://127.0.0.1:7001", "devtoken", kProtocolVersion};
  std::string metrics_token;
  NetworkConditions network;
  bool as_json = false;
};

const char *kUsage =
    "Usage: afps_server_loadtest [options]\n\n"
    "Joins a running server with headless players that move and shoot, over real WebRTC.\n\n"
    "  --clients <n>        Players to join (default 4)\n"
    "  --seconds <s>        Measured time after everyone joined (default 20)\n"
    "  --warmup <s>         Time between the last join and the measurement (default 3)\n"
    "  --url <url>          Server (default http://127.0.0.1:7001)\n"
    "  --auth-token <t>     Auth or join token (default devtoken)\n"
    "  --metrics-token <t>  Token for /metrics (default: the auth token)\n"
    "  --delay <ms>         One-way delay added to every packet\n"
    "  --jitter <ms>        Extra random delay, 0 to this\n"
    "  --loss <percent>     Packets dropped, each way\n"
    "  --seed <n>           Seed for movement and packet loss\n"
    "  --protocol <n>       Protocol version to announce, to measure an older server\n"
    "  --json               Print one JSON object instead of text\n";

bool ParseOptions(int argc, char **argv, Options &options) {
  for (int i = 1; i < argc; ++i) {
    const std::string arg = argv[i];
    if (arg == "--json") {
      options.as_json = true;
      continue;
    }
    if (i + 1 >= argc) {
      return false;
    }
    const std::string value = argv[++i];
    try {
      if (arg == "--clients") options.clients = std::stoi(value);
      else if (arg == "--seconds") options.seconds = std::stod(value);
      else if (arg == "--warmup") options.warmup_seconds = std::stod(value);
      else if (arg == "--url") options.server.url = value;
      else if (arg == "--auth-token") options.server.auth_token = value;
      else if (arg == "--metrics-token") options.metrics_token = value;
      else if (arg == "--delay") options.network.delay_ms = std::stod(value);
      else if (arg == "--jitter") options.network.jitter_ms = std::stod(value);
      else if (arg == "--loss") options.network.loss = std::stod(value) / 100.0;
      else if (arg == "--seed") options.seed = static_cast<uint32_t>(std::stoul(value));
      else if (arg == "--protocol") options.server.protocol_version = std::stoi(value);
      else return false;
    } catch (const std::exception &) {
      return false;
    }
  }
  if (options.metrics_token.empty()) {
    options.metrics_token = options.server.auth_token;
  }
  return options.clients > 0 && options.seconds > 0.0;
}

double Quantile(std::vector<double> values, double quantile) {
  if (values.empty()) {
    return 0.0;
  }
  const auto rank = static_cast<size_t>(quantile * static_cast<double>(values.size() - 1));
  std::nth_element(values.begin(), values.begin() + static_cast<std::ptrdiff_t>(rank), values.end());
  return values[rank];
}

// Empty when the server has no /metrics or refuses the token.
std::map<std::string, double> FetchMetrics(const Options &options) {
  httplib::Client http(options.server.url);
  http.set_read_timeout(20);
  const auto response =
      http.Get("/metrics", {{"Authorization", "Bearer " + options.metrics_token}});
  std::map<std::string, double> out;
  if (!response || response->status != 200) {
    return out;
  }
  std::istringstream lines(response->body);
  for (std::string line; std::getline(lines, line);) {
    const size_t space = line.rfind(' ');
    if (line.empty() || line[0] == '#' || space == std::string::npos) {
      continue;
    }
    out[line.substr(0, space)] = std::strtod(line.c_str() + space + 1, nullptr);
  }
  return out;
}
} // namespace

int main(int argc, char **argv) {
  Options options;
  if (!ParseOptions(argc, argv, options)) {
    std::cerr << kUsage;
    return 2;
  }
  rtc::InitLogger(rtc::LogLevel::Error);

  std::unique_ptr<UdpShaper> shaper;
  if (options.network.Any()) {
    shaper = std::make_unique<UdpShaper>(options.network, options.seed);
  }
  std::vector<std::unique_ptr<HeadlessClient>> clients;
  for (int i = 0; i < options.clients; ++i) {
    clients.push_back(std::make_unique<HeadlessClient>(options.server, shaper.get(),
                                                       options.seed + static_cast<uint32_t>(i)));
  }

  std::atomic<bool> running{true};
  std::atomic<size_t> joined{0};
  std::atomic<uint64_t> driver_ticks{0};
  // Players already in the match keep playing while others join.
  std::thread driver([&] {
    const auto interval = std::chrono::nanoseconds(1'000'000'000 / kServerTickRate);
    auto next = Clock::now();
    while (running) {
      const size_t count = joined;
      for (size_t i = 0; i < count; ++i) {
        clients[i]->Tick();
      }
      ++driver_ticks;
      next = std::max(next + interval, Clock::now() - std::chrono::milliseconds(100));
      std::this_thread::sleep_until(next);
    }
  });
  const auto stop = [&] {
    running = false;
    driver.join();
  };

  for (size_t i = 0; i < clients.size(); ++i) {
    const auto error = clients[i]->Join(std::chrono::seconds(60));
    if (!error.empty()) {
      std::cerr << "client " << i + 1 << " could not join: " << error << "\n";
      stop();
      return 1;
    }
    joined = i + 1;
  }
  std::this_thread::sleep_for(std::chrono::duration<double>(options.warmup_seconds));

  for (const auto &client : clients) {
    client->ResetStats();
  }
  const auto before = FetchMetrics(options);
  const auto start = Clock::now();
  const uint64_t driver_start = driver_ticks;
  std::this_thread::sleep_for(std::chrono::duration<double>(options.seconds));
  const double elapsed = std::chrono::duration<double>(Clock::now() - start).count();
  const uint64_t driver_run = driver_ticks - driver_start;
  const auto after = FetchMetrics(options);
  std::vector<ClientStats> stats;
  size_t connected = 0;
  for (const auto &client : clients) {
    stats.push_back(client->Stats());
    connected += client->Connected() ? 1 : 0;
  }
  stop();

  const double players = static_cast<double>(clients.size());
  double tick_rate = 0.0;
  uint64_t messages_in = 0, bytes_in = 0, messages_out = 0, bytes_out = 0;
  uint64_t snapshot_messages = 0, snapshot_bytes = 0, largest = 0, orphans = 0, shots = 0;
  int deaths = 0;
  std::vector<double> gaps, rtts;
  for (const auto &stat : stats) {
    tick_rate += (stat.last_tick - stat.first_tick) / elapsed / players;
    for (const auto &[type, count] : stat.messages_in) {
      const uint64_t bytes = stat.bytes_in.at(type);
      messages_in += count;
      bytes_in += bytes;
      if (type == MessageType::StateSnapshot || type == MessageType::StateSnapshotDelta ||
          type == MessageType::SnapshotBatch) {
        snapshot_messages += count;
        snapshot_bytes += bytes;
      }
    }
    messages_out += stat.messages_out;
    bytes_out += stat.bytes_out;
    largest = std::max(largest, stat.largest_snapshot_message);
    orphans += stat.deltas_without_keyframe;
    shots += stat.shots;
    deaths += stat.deaths;
    gaps.insert(gaps.end(), stat.snapshot_gaps_ms.begin(), stat.snapshot_gaps_ms.end());
    rtts.insert(rtts.end(), stat.rtt_ms.begin(), stat.rtt_ms.end());
  }
  const auto per_client = [&](uint64_t total) {
    return static_cast<double>(total) / players / elapsed;
  };

  json report;
  report["clients"] = options.clients;
  report["connected_at_end"] = connected;
  report["seconds"] = elapsed;
  report["network"] = {{"delay_ms", options.network.delay_ms},
                       {"jitter_ms", options.network.jitter_ms},
                       {"loss_percent", options.network.loss * 100.0}};
  // Below the tick rate means this machine could not keep up as a client.
  report["client_ticks_per_second"] = static_cast<double>(driver_run) / elapsed;
  report["server_ticks_per_second_seen"] = tick_rate;
  report["per_client"] = {{"messages_in_per_second", per_client(messages_in)},
                          {"bytes_in_per_second", per_client(bytes_in)},
                          {"snapshot_messages_per_second", per_client(snapshot_messages)},
                          {"snapshot_bytes_per_second", per_client(snapshot_bytes)},
                          {"messages_out_per_second", per_client(messages_out)},
                          {"bytes_out_per_second", per_client(bytes_out)}};
  report["largest_snapshot_message_bytes"] = largest;
  report["deltas_without_keyframe"] = orphans;
  report["snapshot_gap_ms"] = {{"p50", Quantile(gaps, 0.5)}, {"p99", Quantile(gaps, 0.99)}};
  report["rtt_ms"] = {{"p50", Quantile(rtts, 0.5)}, {"p99", Quantile(rtts, 0.99)}};
  report["shots"] = shots;
  report["deaths"] = deaths;
  if (!before.empty() && !after.empty()) {
    const auto value = [](const std::map<std::string, double> &metrics, const std::string &name) {
      const auto iter = metrics.find(name);
      return iter == metrics.end() ? 0.0 : iter->second;
    };
    const auto delta = [&](const std::string &name) {
      return value(after, name) - value(before, name);
    };
    const auto mean_ms = [&](const std::string &name) {
      const double count = delta(name + "_count");
      return count > 0 ? delta(name + "_sum") / count * 1000.0 : 0.0;
    };
    const auto quantile_ms = [&](const std::string &name, const std::string &quantile) {
      return value(after, name + "{quantile=\"" + quantile + "\"}") * 1000.0;
    };
    const double due = delta("afps_ticks_due_total");
    json server;
    server["ticks_due"] = due;
    server["ticks_run"] = delta("afps_ticks_run_total");
    server["ticks_late"] = delta("afps_ticks_late_total");
    server["ticks_dropped"] = delta("afps_ticks_dropped_total");
    for (const auto &[key, name] : std::map<std::string, std::string>{
             {"tick_ms", "afps_tick_duration_seconds"},
             {"tick_cpu_ms", "afps_tick_cpu_seconds"},
             {"start_delay_ms", "afps_tick_start_delay_seconds"}}) {
      server[key] = {{"mean", mean_ms(name)},
                     {"p50", quantile_ms(name, "0.5")},
                     {"p99", quantile_ms(name, "0.99")},
                     {"max", quantile_ms(name, "1")}};
    }
    server["messages_rejected"] = {
        {"invalid", delta("afps_messages_rejected_total{reason=\"invalid\"}")},
        {"rate_limited", delta("afps_messages_rejected_total{reason=\"rate_limited\"}")}};
    server["messages_sent_per_second"] =
        (delta("afps_messages_sent_total{channel=\"reliable\"}") +
         delta("afps_messages_sent_total{channel=\"unreliable\"}")) / elapsed;
    server["bytes_sent_per_second"] = (delta("afps_bytes_sent_total{channel=\"reliable\"}") +
                                       delta("afps_bytes_sent_total{channel=\"unreliable\"}")) /
                                      elapsed;
    server["input_queue_max"] = value(after, "afps_input_queue_depth_max");
    report["server"] = server;
  }

  if (options.as_json) {
    std::cout << report.dump() << "\n";
  } else {
    std::cout << report.dump(2) << "\n";
  }
  return connected == clients.size() ? 0 : 1;
}
