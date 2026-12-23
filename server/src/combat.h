#pragma once

#include <cstdint>
#include <deque>
#include <functional>
#include <limits>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

#include "sim/sim.h"

namespace afps::combat {

struct Vec3 {
  double x = 0.0;
  double y = 0.0;
  double z = 0.0;
};

struct ViewAngles {
  double yaw = 0.0;
  double pitch = 0.0;
};

struct PoseSample {
  int server_tick = 0;
  afps::sim::PlayerState state{};
};

struct CombatState {
  double health = 100.0;
  int kills = 0;
  int deaths = 0;
  bool alive = true;
  double respawn_timer = 0.0;
  bool damage_off = false; // set while the match results are shown
};

class PoseHistory {
public:
  explicit PoseHistory(size_t max_samples = 0);

  void SetMaxSamples(size_t max_samples);
  void Push(int server_tick, const afps::sim::PlayerState &state);
  bool SampleAtOrBefore(int server_tick, afps::sim::PlayerState &out) const;
  // Pose at a fractional tick: position is interpolated, everything else comes from the older tick.
  bool SampleAt(double server_tick, afps::sim::PlayerState &out) const;
  void Clear();
  int OldestTick() const;
  size_t size() const;

private:
  void Trim();

  size_t max_samples_ = 0;
  std::deque<PoseSample> samples_;
};

// Remembers which server tick each recent snapshot message to one client described, so an acked
// message sequence can be turned back into the tick that client was looking at.
class SnapshotAckHistory {
public:
  // Messages sent for the same tick collapse to the last one: the tick counts as seen once all of
  // its snapshots are acked.
  void Record(uint32_t msg_seq, int server_tick);
  // Newest tick fully covered by the ack, or nullopt when the ack is 0 or predates the history.
  std::optional<int> TickForAck(uint32_t acked_seq) const;

private:
  struct Entry {
    uint32_t msg_seq = 0;
    int server_tick = 0;
  };
  std::deque<Entry> entries_;
};

constexpr double kMaxRewindSeconds = 0.25;
// How far from the newest acked snapshot a client may be drawing other players. The client keeps to
// the same limits (client/src/net/remote_timeline.ts).
constexpr double kMaxInterpolationSeconds = 0.15;
constexpr double kMaxExtrapolationSeconds = 0.1;
constexpr double kUnknownRenderTick = -1.0;

// Tick to rewind hitscan targets to. An unknown ack means no rewind. render_tick is the tick the
// client says it was drawing; it only counts within the interpolation limits around the acked
// snapshot, and without it the acked snapshot itself is used.
double ResolveRewindTick(const SnapshotAckHistory *history, int acked_seq, int server_tick,
                         int tick_rate, double render_tick = kUnknownRenderTick);

// Tick to fire a shot from: the point on the shooter's own recent path nearest to where the client
// says its camera was. Clients draw between ticks, so this is rarely a whole tick.
double ResolveShooterTick(const PoseHistory &history, const Vec3 &claimed_eye, int server_tick,
                          const afps::sim::SimConfig &config);

struct HitResult {
  bool hit = false;
  std::string target_id;
  double distance = 0.0;
  Vec3 position{};
};

struct ProjectileState {
  int id = 0;
  std::string owner_id;
  Vec3 position{};
  Vec3 velocity{};
  double ttl = 0.0;
  double radius = 0.0;
  double damage = 0.0;
  double explosion_radius = 0.0;
  int weapon_slot = 0;
};

struct ProjectileImpact {
  bool hit = false;
  bool hit_world = false;
  std::string target_id;
  double t = 1.0;
  Vec3 position{};
  Vec3 normal{0.0, 0.0, 1.0};
  uint8_t surface_type = 0;
};

struct ProjectileWorldImpact {
  bool hit = false;
  double t = 1.0;
  Vec3 position{};
  Vec3 normal{0.0, 0.0, 1.0};
  uint8_t surface_type = 0;
};

using ProjectileWorldImpactResolver = std::function<ProjectileWorldImpact(
    const ProjectileState &projectile, const Vec3 &delta, const afps::sim::SimConfig &config,
    const afps::sim::CollisionWorld *world)>;

// Returns true when world geometry blocks the straight line between two points.
using LineBlockedFn = std::function<bool(const Vec3 &from, const Vec3 &to)>;

// Distance an explosion is moved off the surface it hit, so that surface does not block its own side.
constexpr double kExplosionSurfaceOffset = 0.05;

struct ExplosionHit {
  std::string target_id;
  double damage = 0.0;
  double distance = 0.0;
};

struct ShockwaveHit {
  std::string target_id;
  Vec3 impulse{};
  double damage = 0.0;
  double distance = 0.0;
};

constexpr double kMaxHealth = 100.0;
constexpr double kRespawnDelaySeconds = 3.0;
constexpr double kPlayerHeight = 1.7;
constexpr double kPlayerEyeHeight = 1.6;
constexpr double kShieldBlockDot = 0.0;

CombatState CreateCombatState();
bool ApplyDamage(CombatState &target, CombatState *attacker, double damage);
double ApplyShieldMultiplier(double damage, bool shield_active, double shield_multiplier);
bool ApplyDamageWithShield(CombatState &target, CombatState *attacker, double damage,
                           bool shield_active, double shield_multiplier);
// Same, and also reports the health actually removed.
struct DamageResult {
  double applied = 0.0;
  bool killed = false;
};
DamageResult DealDamage(CombatState &target, CombatState *attacker, double damage,
                        bool shield_active, double shield_multiplier);
bool UpdateRespawn(CombatState &state, double dt);

// Records a living player's pose. A dead player has no hit volume, so their history is dropped;
// this also keeps rewinds from reaching back across a respawn.
void RecordPose(PoseHistory &history, const CombatState &combat, int server_tick,
                const afps::sim::PlayerState &state);

// Fire requests arrive with up to a tick of jitter, so a shot may be up to one tick early. The time
// it was early by is added to the next cooldown, which keeps the average rate at the weapon's.
bool IsFireCooldownReady(double cooldown, double dt);
void StartFireCooldown(double &cooldown, double weapon_cooldown);

// Shots from two different slots are at least this far apart, whatever their own cooldowns, so one
// player cannot fire several weapons at once.
constexpr double kWeaponSwitchLockoutSeconds = 0.1;

struct WeaponSwitchLockout {
  int slot = -1; // slot of the last shot; -1 before the first one
  double remaining = 0.0;
};

bool CanFireFromSlot(const WeaponSwitchLockout &lockout, int slot);
void StartSwitchLockout(WeaponSwitchLockout &lockout, int slot);
void UpdateSwitchLockout(WeaponSwitchLockout &lockout, double dt);

// Ammo left in a magazine after its capacity changes. Only a player who has not fired since spawning
// gets the new capacity filled; otherwise changing the loadout would work as an instant reload.
int MagazineAfterLoadoutChange(int ammo_in_mag, int next_max, bool fired_since_spawn);

// Whether a requested reload does anything: not while one is running, and not with a full magazine.
bool CanStartReload(int ammo_in_mag, int max_ammo, double reload_timer, double reload_seconds);

// Adds pickup ammo (amount <= 0 fills the magazine). A full magazine ends any reload in progress.
void ApplyAmmoPickup(int &ammo_in_mag, double &reload_timer, int amount, int max_ammo);

ViewAngles SanitizeViewAngles(double yaw, double pitch);
Vec3 ViewDirection(const ViewAngles &angles);
bool IsShieldFacing(const Vec3 &target_pos, const ViewAngles &target_view, const Vec3 &source_pos,
                    double min_dot = kShieldBlockDot);

// Targets are sampled at rewind_tick, and so is the shooter unless shooter_tick is given.
HitResult ResolveHitscan(const std::string &shooter_id,
                         const std::unordered_map<std::string, PoseHistory> &histories,
                         double rewind_tick, const ViewAngles &view,
                         const afps::sim::SimConfig &config, double range,
                         const afps::sim::CollisionWorld *world = nullptr,
                         std::optional<double> shooter_tick = std::nullopt);

ProjectileImpact ResolveProjectileImpact(
    const ProjectileState &projectile, const Vec3 &delta, const afps::sim::SimConfig &config,
    const std::unordered_map<std::string, afps::sim::PlayerState> &players,
    const std::string &ignore_id, const afps::sim::CollisionWorld *world = nullptr,
    const ProjectileWorldImpactResolver &world_resolver = {});

std::vector<ExplosionHit>
ComputeExplosionDamage(const Vec3 &center, double radius, double max_damage,
                       const std::unordered_map<std::string, afps::sim::PlayerState> &players,
                       const std::string &ignore_id);

// With line_blocked set, a player is safe only when their feet, center and eyes are all behind cover.
std::vector<ExplosionHit>
ComputeExplosionDamage(const Vec3 &center, double radius, double max_damage,
                       const afps::sim::SimConfig &config,
                       const std::unordered_map<std::string, afps::sim::PlayerState> &players,
                       const std::string &ignore_id, const LineBlockedFn &line_blocked = {});

// Where an explosion's blast starts: just off the surface for world hits.
Vec3 ExplosionOrigin(const ProjectileImpact &impact);

std::vector<ShockwaveHit>
ComputeShockwaveHits(const Vec3 &center, double radius, double max_impulse, double max_damage,
                     const afps::sim::SimConfig &config,
                     const std::unordered_map<std::string, afps::sim::PlayerState> &players,
                     const std::string &ignore_id,
                     const afps::sim::CollisionWorld *world = nullptr);

} // namespace afps::combat
