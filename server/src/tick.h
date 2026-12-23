#pragma once

#include <chrono>
#include <cstdint>

class TickAccumulator {
public:
  using Clock = std::chrono::steady_clock;

  explicit TickAccumulator(int tick_rate);

  int Advance(Clock::time_point now);
  int tick_rate() const;
  Clock::duration tick_duration() const;
  Clock::time_point next_tick_time() const;
  bool initialized() const;
  // Most ticks one Advance returns. After a longer stall the rest are dropped, because running them
  // all would only delay the server further.
  int max_catch_up_ticks() const;
  // What the last Advance that returned ticks saw: how late it was for the first of them, and how
  // many ticks it gave up on.
  Clock::duration last_delay() const { return last_delay_; }
  int64_t last_dropped() const { return last_dropped_; }

private:
  int tick_rate_ = 1;
  Clock::duration tick_duration_{};
  Clock::time_point next_tick_time_{};
  bool initialized_ = false;
  Clock::duration last_delay_{};
  int64_t last_dropped_ = 0;
};

#ifdef AFPS_ENABLE_WEBRTC
#include <atomic>
#include <cstddef>
#include <optional>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#include "combat.h"
#include "input_queue.h"
#include "map_world.h"
#include "signaling.h"
#include "sim/sim.h"
#include "weapons/weapon_defs.h"
#include "world_collision_mesh.h"

class TickLoop {
public:
  TickLoop(SignalingStore &store,
           int tick_rate,
           int snapshot_keyframe_interval,
           uint32_t map_seed = 0,
           const afps::world::MapWorldOptions &map_options = {});
  ~TickLoop();

  void Start();
  void Stop();

private:
  struct WeaponSlotState {
    int ammo_in_mag = 0;
    double cooldown = 0.0;
    double reload_timer = 0.0;
    double heat = 0.0;
    double overheat_timer = 0.0;
  };

  // A shot fired right after a weapon switch, held until the switch lockout ends.
  struct DelayedShot {
    FireWeaponRequest request;
    double waited = 0.0;
    double rewind_tick = 0.0;
    double shooter_tick = 0.0;
  };

  struct PlayerWeaponState {
    std::vector<WeaponSlotState> slots;
    int shot_seq = 0;
    bool fired_since_spawn = false;
    afps::combat::WeaponSwitchLockout switch_lockout;
    std::optional<DelayedShot> delayed_shot;
  };

  struct PickupState {
    afps::world::PickupSpawn definition{};
    bool active = true;
    int respawn_tick = -1;
  };

  struct PendingFire {
    std::string connection_id;
    FireWeaponRequest request;
    int received_tick = 0;
    double rewind_tick = 0.0; // where the client was drawing its targets
  };

  void Run();
  void Step();
  void RecordAdvance(int ticks);
  void RecordInputQueues();

  SignalingStore &store_;
  TickAccumulator accumulator_;
  std::atomic<bool> running_{false};
  std::thread thread_;
  std::unordered_map<std::string, InputQueue> input_queues_;
  // The input simulated last tick, repeated while a client has none waiting.
  std::unordered_map<std::string, InputCmd> last_inputs_;
  // Shots waiting for the input they were fired after to be simulated.
  std::vector<PendingFire> pending_fires_;
  std::unordered_map<std::string, afps::sim::PlayerState> players_;
  std::unordered_map<std::string, int> last_input_seq_;
  std::unordered_map<std::string, afps::combat::SnapshotAckHistory> snapshot_acks_;
  std::unordered_map<std::string, StateSnapshot> last_full_snapshots_;
  std::unordered_map<std::string, int> snapshot_sequence_;
  std::unordered_map<std::string, PlayerWeaponState> weapon_states_;
  std::unordered_map<std::string, uint32_t> loadout_bits_;
  std::unordered_map<std::string, afps::combat::PoseHistory> pose_histories_;
  std::unordered_map<std::string, afps::combat::CombatState> combat_states_;
  std::vector<afps::combat::ProjectileState> projectiles_;
  std::vector<PickupState> pickups_;
  std::unordered_set<std::string> pickup_sync_sent_;
  int next_projectile_id_ = 1;
  uint32_t map_seed_ = 0;
  afps::world::MapWorldOptions map_options_{};
  afps::sim::CollisionWorld collision_world_;
  std::vector<afps::world::StaticMeshInstance> static_mesh_instances_;
  std::unordered_map<int, uint32_t> collider_instance_lookup_;
  afps::world::CollisionMeshRegistry collision_mesh_registry_{};
  std::unordered_map<std::string, size_t> collision_mesh_prefab_lookup_;
  bool collision_mesh_registry_loaded_ = false;
  afps::sim::SimConfig sim_config_ = afps::sim::kDefaultSimConfig;
  afps::weapons::WeaponConfig weapon_config_ = afps::weapons::BuildDefaultWeaponConfig();
  int server_tick_ = 0;
  int snapshot_keyframe_interval_ = kSnapshotKeyframeInterval;
  double snapshot_accumulator_ = 0.0;
  int pose_history_limit_ = 0;
  size_t batch_count_ = 0;
  size_t input_count_ = 0;
  size_t snapshot_count_ = 0;
  size_t tick_count_ = 0;
  TickAccumulator::Clock::time_point last_log_time_{};
};
#endif
