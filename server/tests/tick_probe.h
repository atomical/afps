#pragma once

#include "tick.h"

#include <algorithm>
#include <ctime>
#include <string>
#include <vector>

// Runs a TickLoop by hand and looks inside it. Not while its own thread is running.
struct TickLoopProbe {
  TickLoop &loop;

  void Step() const { loop.Step(); }
  int tick() const { return loop.server_tick_; }
  const auto &players() const { return loop.players_; }
  const auto &world() const { return loop.collision_world_; }
  const auto &config() const { return loop.sim_config_; }
  const auto &bots() const { return *loop.bots_; }
  const auto &pickups() const { return loop.pickups_; }
  const auto &weapon_config() const { return loop.weapon_config_; }
  auto &combat() const { return loop.combat_states_; }
  const auto &inputs() const { return loop.last_inputs_; }
  int shots(const std::string &id) const { return loop.weapon_states_.at(id).shot_seq; }
  const auto &weapon(const std::string &id) const { return loop.weapon_states_.at(id); }
  void SeedSpawns(uint32_t seed) const { loop.spawn_rng_.seed(seed); }
  size_t snapshots_sent() const { return loop.snapshot_count_; }
  size_t tracked_receivers() const {
    return loop.snapshot_acks_.size() + loop.match_state_sent_.size() +
           loop.pickup_sync_sent_.size();
  }
};

namespace tick_probe {
inline double Quantile(std::vector<double> values, double share) {
  if (values.empty()) {
    return 0.0;
  }
  std::sort(values.begin(), values.end());
  return values[static_cast<size_t>(share * static_cast<double>(values.size() - 1))];
}

// Of this thread only: wall time says more about the other programs on the machine.
inline double CpuMicroseconds() {
  timespec now{};
  clock_gettime(CLOCK_THREAD_CPUTIME_ID, &now);
  return static_cast<double>(now.tv_sec) * 1e6 + static_cast<double>(now.tv_nsec) / 1e3;
}
} // namespace tick_probe
