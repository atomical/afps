#pragma once

#include <chrono>
#include <cstdint>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <random>
#include <string>
#include <unordered_map>
#include <vector>

#include "combat.h"
#include "protocol.h"
#include "rtc_echo.h"
#include "udp_shaper.h"

struct ServerTarget {
  std::string url;
  std::string auth_token;
  int protocol_version = kProtocolVersion; // to measure an older server with the same client
};

struct ClientStats {
  std::map<MessageType, uint64_t> messages_in;
  std::map<MessageType, uint64_t> bytes_in;
  uint64_t messages_out = 0;
  uint64_t bytes_out = 0;
  uint64_t shots = 0;
  uint64_t largest_snapshot_message = 0;
  // Deltas that arrived without the keyframe they build on.
  uint64_t deltas_without_keyframe = 0;
  int first_tick = -1; // newest server tick at the start of the measurement and now
  int last_tick = -1;
  std::vector<double> snapshot_gaps_ms; // between arrivals of new server ticks
  std::vector<double> rtt_ms;
  int kills = 0;
  int deaths = 0;
};

// One player without a browser: joins over HTTP and WebRTC like the real client, then walks around
// and shoots at the nearest opponent.
class HeadlessClient {
public:
  HeadlessClient(ServerTarget target, UdpShaper *shaper, uint32_t seed);
  ~HeadlessClient();

  // Blocks until the server accepts the player. Returns an error, or an empty string.
  std::string Join(std::chrono::seconds timeout);
  // Sends one tick of input. Call at the server's tick rate.
  void Tick();
  void ResetStats();
  ClientStats Stats() const;
  bool Connected() const;

private:
  using Clock = std::chrono::steady_clock;
  struct Opponent {
    afps::combat::Vec3 position{};
    double health = 0.0;
    int keyframe_tick = -1;
    int newest_tick = -1;
    int kills = 0;
    int deaths = 0;
    Clock::time_point seen_at{};
  };

  void OnMessage(const rtc::binary &message);
  bool SendMessage(const char *label, MessageType type, const std::vector<uint8_t> &payload);
  void AddServerCandidate(const std::string &candidate, const std::string &mid);
  std::vector<uint8_t> BuildInput(double yaw, double pitch, bool fire);

  template <typename T> void OnSnapshot(const T &snapshot, int base_tick, int mask);

  ServerTarget target_;
  UdpShaper *shaper_;
  std::mt19937 rng_;
  std::shared_ptr<RtcEchoPeer> peer_;
  std::string id_;
  bool link_added_ = false;

  mutable std::mutex mutex_;
  bool closed_ = false;
  bool hello_received_ = false;
  std::string refused_;
  std::unordered_map<std::string, Opponent> players_;
  uint32_t newest_server_seq_ = 0;
  Clock::time_point newest_tick_at_{};
  ClientStats stats_;

  // Only touched by the thread that calls Tick.
  uint32_t next_seq_ = 0;
  int input_seq_ = 0;
  int shot_seq_ = 0;
  double heading_ = 0.0;
  int turn_in_ = 0;
  std::vector<InputCmd> recent_;
  std::vector<uint8_t> shot_;
  int shot_repeats_ = 0;
  int next_shot_tick_ = 0;
};
