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
#include <memory>
#include <optional>
#include <random>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#include "bots.h"
#include "combat.h"
#include "input_queue.h"
#include "map_world.h"
#include "match.h"
#include "signaling.h"
#include "sim/sim.h"
#include "spawn_points.h"
#include "spread.h"
#include "weapons/weapon_defs.h"
#include "world_collision_mesh.h"

class TickLoop {
public:
  TickLoop(SignalingStore &store,
           int tick_rate,
           int snapshot_keyframe_interval,
           uint32_t map_seed = 0,
           const afps::world::MapWorldOptions &map_options = {},
           const afps::match::Config &match_config = {},
           const afps::bots::Config &bot_config = {});
  ~TickLoop();

  void Start();
  void Stop();

  // For code on the tick thread, such as bots.
  const afps::match::Match &match() const { return match_; }

private:
  friend struct TickLoopProbe; // tests drive and inspect ticks directly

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
    int reload_slot = -1; // slot the player asked to reload, until this tick has handled it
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

  struct RecentDeath {
    afps::spawn::Point position;
    int tick = 0;
  };

  void Run();
  void Step();
  // Match bookkeeping around the simulation; the state machine itself is in match.h.
  void KeepDepartedScores(const std::unordered_set<std::string> &active);
  void RestoreScore(const std::string &connection_id);
  void SendMatchState(const std::vector<std::string> &active_ids);
  // Bots, in tick_bots.cpp. Everyone in the game is the connections followed by the bots.
  std::vector<std::string> AddBots(const std::vector<std::string> &connection_ids);
  PlayerIdentity IdentityOf(const std::string &id) const;
  void SendBotProfiles(const std::vector<std::string> &connection_ids);
  void ThinkBots(std::vector<InputBatch> &inputs);
  // Used for the first join and every respawn.
  afps::sim::PlayerState MakeSpawnState(const std::string &connection_id);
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
  afps::match::Match match_;
  MatchState match_state_; // as last announced
  bool match_state_stale_ = true;
  std::unordered_set<std::string> match_state_sent_;
  std::unordered_map<std::string, PlayerIdentity> identities_;
  struct KeptScore {
    int kills = 0;
    int deaths = 0;
  };
  // Scores of players who left this match, by connection nonce, in case they reconnect.
  std::unordered_map<std::string, KeptScore> departed_scores_;
  std::unique_ptr<afps::bots::Bots> bots_;
  std::vector<FireRequestBatch> bot_fires_; // decided this tick
  std::unordered_map<std::string, int> bot_profiles_sent_; // newest bot number sent to a connection
  std::unordered_map<std::string, int> heard_shots_;       // shot_seq bots have heard up to
  int next_projectile_id_ = 1;
  const afps::spread::Key spread_key_ = afps::spread::RandomKey();
  uint32_t map_seed_ = 0;
  afps::world::MapWorldOptions map_options_{};
  afps::sim::CollisionWorld collision_world_;
  afps::spawn::WalkableArea walkable_area_;
  std::vector<RecentDeath> recent_deaths_;
  std::mt19937 spawn_rng_{std::random_device{}()};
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
