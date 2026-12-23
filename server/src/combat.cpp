#include "combat.h"

#include <algorithm>
#include <cmath>

namespace afps::combat {

namespace {
constexpr double kPi = 3.14159265358979323846;
constexpr double kMaxPitch = (kPi / 2.0) - 0.01;

double WrapAngle(double angle) {
  if (!std::isfinite(angle)) {
    return 0.0;
  }
  double wrapped = std::fmod(angle + kPi, 2.0 * kPi);
  if (wrapped < 0.0) {
    wrapped += 2.0 * kPi;
  }
  return wrapped - kPi;
}

double RaycastAabb2D(double origin_x, double origin_y, double dir_x, double dir_y, double min_x,
                     double max_x, double min_y, double max_y) {
  const double inf = std::numeric_limits<double>::infinity();
  const double epsilon = 1e-8;
  double t_min = -inf;
  double t_max = inf;

  auto update_axis = [&](double origin, double dir, double min_bound, double max_bound) -> bool {
    if (std::abs(dir) < epsilon) {
      return origin >= min_bound && origin <= max_bound;
    }
    double t1 = (min_bound - origin) / dir;
    double t2 = (max_bound - origin) / dir;
    if (t1 > t2) {
      std::swap(t1, t2);
    }
    t_min = std::max(t_min, t1);
    t_max = std::min(t_max, t2);
    return t_min <= t_max;
  };

  if (!update_axis(origin_x, dir_x, min_x, max_x)) {
    return inf;
  }
  if (!update_axis(origin_y, dir_y, min_y, max_y)) {
    return inf;
  }
  if (t_max < 0.0) {
    return inf;
  }
  if (t_min >= 0.0) {
    return t_min;
  }
  return t_max;
}

double RaycastArena(const Vec3 &origin, const Vec3 &dir, const afps::sim::SimConfig &config) {
  if (!std::isfinite(config.arena_half_size) || config.arena_half_size <= 0.0) {
    return std::numeric_limits<double>::infinity();
  }
  const double half = std::max(0.0, config.arena_half_size);
  return RaycastAabb2D(origin.x, origin.y, dir.x, dir.y, -half, half, -half, half);
}

double RaycastObstacle(const Vec3 &origin, const Vec3 &dir, const afps::sim::SimConfig &config) {
  if (!std::isfinite(config.obstacle_min_x) || !std::isfinite(config.obstacle_max_x) ||
      !std::isfinite(config.obstacle_min_y) || !std::isfinite(config.obstacle_max_y)) {
    return std::numeric_limits<double>::infinity();
  }
  if (config.obstacle_min_x >= config.obstacle_max_x ||
      config.obstacle_min_y >= config.obstacle_max_y) {
    return std::numeric_limits<double>::infinity();
  }
  return RaycastAabb2D(origin.x, origin.y, dir.x, dir.y, config.obstacle_min_x,
                       config.obstacle_max_x, config.obstacle_min_y, config.obstacle_max_y);
}

// Parameter range over which the line origin + dir * t is inside a capped vertical cylinder.
bool CylinderInterval(const Vec3 &origin, const Vec3 &dir, const Vec3 &base, double height,
                      double radius, double &t_enter, double &t_exit) {
  const double epsilon = 1e-8;
  t_enter = -std::numeric_limits<double>::infinity();
  t_exit = std::numeric_limits<double>::infinity();

  const double a = dir.x * dir.x + dir.y * dir.y;
  const double ox = origin.x - base.x;
  const double oy = origin.y - base.y;
  const double c = ox * ox + oy * oy - radius * radius;
  if (a <= epsilon) {
    if (c > 0.0) {
      return false;
    }
  } else {
    const double b = 2.0 * (ox * dir.x + oy * dir.y);
    const double discriminant = b * b - 4.0 * a * c;
    if (discriminant < 0.0) {
      return false;
    }
    const double sqrt_disc = std::sqrt(discriminant);
    t_enter = (-b - sqrt_disc) / (2.0 * a);
    t_exit = (-b + sqrt_disc) / (2.0 * a);
  }

  if (std::abs(dir.z) <= epsilon) {
    if (origin.z < base.z || origin.z > base.z + height) {
      return false;
    }
  } else {
    double t0 = (base.z - origin.z) / dir.z;
    double t1 = (base.z + height - origin.z) / dir.z;
    if (t0 > t1) {
      std::swap(t0, t1);
    }
    t_enter = std::max(t_enter, t0);
    t_exit = std::min(t_exit, t1);
  }
  return std::isfinite(t_enter) && std::isfinite(t_exit) && t_enter <= t_exit;
}

// Reports t = 0 when the origin is already inside the cylinder.
bool RaycastCylinder(const Vec3 &origin, const Vec3 &dir, const Vec3 &base, double height,
                     double radius, double &t) {
  double t_enter = 0.0;
  double t_exit = 0.0;
  if (!CylinderInterval(origin, dir, base, height, radius, t_enter, t_exit) || t_exit < 0.0) {
    return false;
  }
  t = std::max(0.0, t_enter);
  return true;
}

bool IsAheadHorizontally(const Vec3 &origin, const Vec3 &dir, const Vec3 &point) {
  constexpr double kEpsilon = 1e-9;
  return (point.x - origin.x) * dir.x + (point.y - origin.y) * dir.y >= -kEpsilon;
}

bool SegmentCylinder(const Vec3 &origin, const Vec3 &delta, const Vec3 &base, double height,
                     double radius, double &t) {
  return RaycastCylinder(origin, delta, base, height, radius, t) && t <= 1.0;
}

double ResolveRadius(const afps::sim::SimConfig &config) {
  if (std::isfinite(config.player_radius) && config.player_radius > 0.0) {
    return config.player_radius;
  }
  return 0.5;
}

double ResolveHeight(const afps::sim::SimConfig &config) {
  if (std::isfinite(config.player_height) && config.player_height > 0.0) {
    return config.player_height;
  }
  return kPlayerHeight;
}

double ResolveHeight(const afps::sim::SimConfig &config, const afps::sim::PlayerState &state) {
  const double height = afps::sim::ResolveCollisionPlayerHeight(config, &state);
  if (std::isfinite(height) && height > 0.0) {
    return height;
  }
  return ResolveHeight(config);
}

double ResolveEyeHeight(const afps::sim::SimConfig &config, const afps::sim::PlayerState &state) {
  const double eye_height = afps::sim::ResolveEyeHeight(config, state.crouched);
  if (std::isfinite(eye_height) && eye_height > 0.0) {
    return eye_height;
  }
  return std::min(ResolveHeight(config, state), kPlayerEyeHeight);
}

double ResolveCenterHeight(const afps::sim::SimConfig &config,
                           const afps::sim::PlayerState &state) {
  return ResolveHeight(config, state) * 0.5;
}
} // namespace

PoseHistory::PoseHistory(size_t max_samples) : max_samples_(max_samples) {}

void PoseHistory::SetMaxSamples(size_t max_samples) {
  max_samples_ = max_samples;
  Trim();
}

void PoseHistory::Push(int server_tick, const afps::sim::PlayerState &state) {
  if (max_samples_ == 0) {
    return;
  }
  samples_.push_back({server_tick, state});
  Trim();
}

bool PoseHistory::SampleAtOrBefore(int server_tick, afps::sim::PlayerState &out) const {
  if (samples_.empty()) {
    return false;
  }
  for (auto iter = samples_.rbegin(); iter != samples_.rend(); ++iter) {
    if (iter->server_tick <= server_tick) {
      out = iter->state;
      return true;
    }
  }
  return false;
}

bool PoseHistory::SampleAt(double server_tick, afps::sim::PlayerState &out) const {
  if (!std::isfinite(server_tick)) {
    return false;
  }
  for (size_t i = samples_.size(); i-- > 0;) {
    const PoseSample &older = samples_[i];
    if (older.server_tick > server_tick) {
      continue;
    }
    out = older.state;
    if (i + 1 < samples_.size()) {
      const PoseSample &newer = samples_[i + 1];
      const double t = (server_tick - older.server_tick) / (newer.server_tick - older.server_tick);
      out.x += (newer.state.x - out.x) * t;
      out.y += (newer.state.y - out.y) * t;
      out.z += (newer.state.z - out.z) * t;
    }
    return true;
  }
  return false;
}

void PoseHistory::Clear() {
  samples_.clear();
}

int PoseHistory::OldestTick() const {
  if (samples_.empty()) {
    return 0;
  }
  return samples_.front().server_tick;
}

size_t PoseHistory::size() const {
  return samples_.size();
}

void PoseHistory::Trim() {
  while (samples_.size() > max_samples_) {
    samples_.pop_front();
  }
}

void SnapshotAckHistory::Record(uint32_t msg_seq, int server_tick) {
  constexpr size_t kMaxEntries = 64;
  if (!entries_.empty() && entries_.back().server_tick == server_tick) {
    entries_.back().msg_seq = msg_seq;
    return;
  }
  entries_.push_back({msg_seq, server_tick});
  if (entries_.size() > kMaxEntries) {
    entries_.pop_front();
  }
}

std::optional<int> SnapshotAckHistory::TickForAck(uint32_t acked_seq) const {
  if (acked_seq == 0) {
    return std::nullopt;
  }
  for (auto iter = entries_.rbegin(); iter != entries_.rend(); ++iter) {
    if (iter->msg_seq <= acked_seq) {
      return iter->server_tick;
    }
  }
  return std::nullopt;
}

double ResolveRewindTick(const SnapshotAckHistory *history, int acked_seq, int server_tick,
                         int tick_rate, double render_tick) {
  if (!history || acked_seq <= 0) {
    return server_tick;
  }
  const auto acked_tick = history->TickForAck(static_cast<uint32_t>(acked_seq));
  if (!acked_tick) {
    return server_tick;
  }
  const double rate = std::max(1, tick_rate);
  double seen_tick = *acked_tick;
  if (std::isfinite(render_tick) && render_tick >= 0.0) {
    seen_tick = std::clamp(render_tick, seen_tick - kMaxInterpolationSeconds * rate,
                           seen_tick + kMaxExtrapolationSeconds * rate);
  }
  const double oldest = server_tick - std::floor(kMaxRewindSeconds * rate);
  return std::clamp(seen_tick, oldest, static_cast<double>(server_tick));
}

double ResolveShooterTick(const PoseHistory &history, const Vec3 &claimed_eye, int server_tick,
                          const afps::sim::SimConfig &config) {
  constexpr int kPathTicks = 3;
  if (!std::isfinite(claimed_eye.x) || !std::isfinite(claimed_eye.y) ||
      !std::isfinite(claimed_eye.z)) {
    return server_tick;
  }
  double best_tick = server_tick;
  double best_distance_sq = std::numeric_limits<double>::infinity();
  for (int tick = server_tick; tick > server_tick - kPathTicks; --tick) {
    afps::sim::PlayerState from;
    afps::sim::PlayerState to;
    if (!history.SampleAtOrBefore(tick - 1, from) || !history.SampleAtOrBefore(tick, to)) {
      break;
    }
    const double eye_height = ResolveEyeHeight(config, to);
    const Vec3 path{to.x - from.x, to.y - from.y, to.z - from.z};
    const Vec3 offset{claimed_eye.x - from.x, claimed_eye.y - from.y,
                      claimed_eye.z - eye_height - from.z};
    const double path_sq = path.x * path.x + path.y * path.y + path.z * path.z;
    double t = 1.0;
    if (path_sq > 1e-12) {
      t = std::clamp((offset.x * path.x + offset.y * path.y + offset.z * path.z) / path_sq, 0.0,
                     1.0);
    }
    const double dx = offset.x - path.x * t;
    const double dy = offset.y - path.y * t;
    const double dz = offset.z - path.z * t;
    const double distance_sq = dx * dx + dy * dy + dz * dz;
    if (distance_sq + 1e-9 < best_distance_sq) {
      best_distance_sq = distance_sq;
      best_tick = tick - 1 + t;
    }
  }
  return best_tick;
}

CombatState CreateCombatState() {
  CombatState state;
  state.health = kMaxHealth;
  state.kills = 0;
  state.deaths = 0;
  state.alive = true;
  state.respawn_timer = 0.0;
  return state;
}

bool ApplyDamage(CombatState &target, CombatState *attacker, double damage) {
  if (!target.alive || target.damage_off) {
    return false;
  }
  if (!std::isfinite(damage) || damage <= 0.0) {
    return false;
  }
  target.health = std::max(0.0, target.health - damage);
  if (target.health > 0.0) {
    return false;
  }
  target.alive = false;
  target.respawn_timer = kRespawnDelaySeconds;
  target.deaths += 1;
  if (attacker && attacker != &target) {
    attacker->kills += 1;
  }
  return true;
}

double ApplyShieldMultiplier(double damage, bool shield_active, double shield_multiplier) {
  if (!std::isfinite(damage) || damage <= 0.0) {
    return damage;
  }
  if (!shield_active) {
    return damage;
  }
  const double multiplier =
      std::isfinite(shield_multiplier) ? std::max(0.0, std::min(1.0, shield_multiplier)) : 1.0;
  return damage * multiplier;
}

bool ApplyDamageWithShield(CombatState &target, CombatState *attacker, double damage,
                           bool shield_active, double shield_multiplier) {
  const double adjusted = ApplyShieldMultiplier(damage, shield_active, shield_multiplier);
  return ApplyDamage(target, attacker, adjusted);
}

DamageResult DealDamage(CombatState &target, CombatState *attacker, double damage,
                        bool shield_active, double shield_multiplier) {
  const double health_before = target.health;
  DamageResult result;
  result.killed =
      ApplyDamageWithShield(target, attacker, damage, shield_active, shield_multiplier);
  result.applied = health_before - target.health;
  return result;
}

bool UpdateRespawn(CombatState &state, double dt) {
  if (state.alive) {
    return false;
  }
  if (!std::isfinite(dt) || dt <= 0.0) {
    return false;
  }
  state.respawn_timer = std::max(0.0, state.respawn_timer - dt);
  if (state.respawn_timer > 0.0) {
    return false;
  }
  state.alive = true;
  state.health = kMaxHealth;
  return true;
}

void RecordPose(PoseHistory &history, const CombatState &combat, int server_tick,
                const afps::sim::PlayerState &state) {
  if (!combat.alive) {
    history.Clear();
    return;
  }
  history.Push(server_tick, state);
}

bool IsFireCooldownReady(double cooldown, double dt) {
  constexpr double kEpsilon = 1e-6;
  return cooldown <= std::max(0.0, dt) + kEpsilon;
}

void StartFireCooldown(double &cooldown, double weapon_cooldown) {
  cooldown = std::max(0.0, cooldown) + weapon_cooldown;
}

bool CanFireFromSlot(const WeaponSwitchLockout &lockout, int slot) {
  constexpr double kEpsilon = 1e-6;
  return lockout.slot < 0 || lockout.slot == slot || lockout.remaining <= kEpsilon;
}

void StartSwitchLockout(WeaponSwitchLockout &lockout, int slot) {
  lockout.slot = slot;
  lockout.remaining = kWeaponSwitchLockoutSeconds;
}

void UpdateSwitchLockout(WeaponSwitchLockout &lockout, double dt) {
  lockout.remaining = std::max(0.0, lockout.remaining - dt);
}

int MagazineAfterLoadoutChange(int ammo_in_mag, int next_max, bool fired_since_spawn) {
  const int capacity = std::max(0, next_max);
  return fired_since_spawn ? std::min(ammo_in_mag, capacity) : capacity;
}

bool CanStartReload(int ammo_in_mag, int max_ammo, double reload_timer, double reload_seconds) {
  return reload_timer <= 0.0 && reload_seconds > 0.0 && ammo_in_mag < max_ammo;
}

void ApplyAmmoPickup(int &ammo_in_mag, double &reload_timer, int amount, int max_ammo) {
  if (max_ammo <= 0) {
    return;
  }
  ammo_in_mag = amount > 0 ? std::min(max_ammo, ammo_in_mag + amount) : max_ammo;
  if (ammo_in_mag >= max_ammo) {
    reload_timer = 0.0;
  }
}

ViewAngles SanitizeViewAngles(double yaw, double pitch) {
  ViewAngles result;
  result.yaw = WrapAngle(yaw);
  const double safe_pitch = std::isfinite(pitch) ? pitch : 0.0;
  result.pitch = std::max(-kMaxPitch, std::min(kMaxPitch, safe_pitch));
  return result;
}

// View pitch is positive when looking down, matching the client camera and wire format.
Vec3 ViewDirection(const ViewAngles &angles) {
  const double cos_pitch = std::cos(angles.pitch);
  Vec3 dir{std::sin(angles.yaw) * cos_pitch, -std::cos(angles.yaw) * cos_pitch,
           -std::sin(angles.pitch)};
  const double len = std::sqrt(dir.x * dir.x + dir.y * dir.y + dir.z * dir.z);
  if (len <= 0.0 || !std::isfinite(len)) {
    return {0.0, -1.0, 0.0};
  }
  dir.x /= len;
  dir.y /= len;
  dir.z /= len;
  return dir;
}

bool IsShieldFacing(const Vec3 &target_pos, const ViewAngles &target_view, const Vec3 &source_pos,
                    double min_dot) {
  const Vec3 forward = ViewDirection(target_view);
  Vec3 to_source{source_pos.x - target_pos.x, source_pos.y - target_pos.y,
                 source_pos.z - target_pos.z};
  const double len =
      std::sqrt(to_source.x * to_source.x + to_source.y * to_source.y + to_source.z * to_source.z);
  if (len <= 1e-6 || !std::isfinite(len)) {
    return true;
  }
  to_source.x /= len;
  to_source.y /= len;
  to_source.z /= len;
  const double dot = forward.x * to_source.x + forward.y * to_source.y + forward.z * to_source.z;
  if (!std::isfinite(dot)) {
    return false;
  }
  const double threshold = std::isfinite(min_dot) ? min_dot : kShieldBlockDot;
  return dot >= threshold;
}

HitResult ResolveHitscan(const std::string &shooter_id,
                         const std::unordered_map<std::string, PoseHistory> &histories,
                         double rewind_tick, const ViewAngles &view,
                         const afps::sim::SimConfig &config, double range,
                         const afps::sim::CollisionWorld *world,
                         std::optional<double> shooter_tick) {
  HitResult result;
  const auto shooter_iter = histories.find(shooter_id);
  if (shooter_iter == histories.end()) {
    return result;
  }
  afps::sim::PlayerState shooter_state;
  if (!shooter_iter->second.SampleAt(shooter_tick.value_or(rewind_tick), shooter_state)) {
    return result;
  }

  const ViewAngles safe_view = SanitizeViewAngles(view.yaw, view.pitch);
  const Vec3 dir = ViewDirection(safe_view);
  if (!std::isfinite(dir.x) || !std::isfinite(dir.y) || !std::isfinite(dir.z)) {
    return result;
  }

  const Vec3 origin{shooter_state.x, shooter_state.y,
                    shooter_state.z + ResolveEyeHeight(config, shooter_state)};
  const double max_range =
      (std::isfinite(range) && range > 0.0) ? range : std::numeric_limits<double>::infinity();
  const afps::sim::RaycastHit world_hit =
      afps::sim::RaycastWorld({origin.x, origin.y, origin.z}, {dir.x, dir.y, dir.z}, config, world);
  double world_distance = std::numeric_limits<double>::infinity();
  if (world_hit.hit && std::isfinite(world_hit.t) && world_hit.t >= 0.0) {
    world_distance = world_hit.t;
  }

  const double radius = ResolveRadius(config);
  double best_t = std::numeric_limits<double>::infinity();
  std::string best_target;
  for (const auto &entry : histories) {
    if (entry.first == shooter_id) {
      continue;
    }
    afps::sim::PlayerState target_state;
    if (!entry.second.SampleAt(rewind_tick, target_state)) {
      continue;
    }
    const Vec3 base{target_state.x, target_state.y, target_state.z};
    const double height = ResolveHeight(config, target_state);
    double t = 0.0;
    if (!RaycastCylinder(origin, dir, base, height, radius, t)) {
      continue;
    }
    if (t < 0.0 || t > max_range) {
      continue;
    }
    // Players can overlap. When the eye is inside the target, only a target in front counts.
    if (t <= 0.0 && !IsAheadHorizontally(origin, dir, base)) {
      continue;
    }
    if (t < best_t) {
      best_t = t;
      best_target = entry.first;
    }
  }

  if (best_target.empty()) {
    return result;
  }
  if (std::isfinite(world_distance) && world_distance >= 0.0 && best_t > world_distance) {
    return result;
  }

  result.hit = true;
  result.target_id = best_target;
  result.distance = best_t;
  result.position = {origin.x + dir.x * best_t, origin.y + dir.y * best_t,
                     origin.z + dir.z * best_t};
  return result;
}

ProjectileImpact
ResolveProjectileImpact(const ProjectileState &projectile, const Vec3 &delta,
                        const afps::sim::SimConfig &config,
                        const std::unordered_map<std::string, afps::sim::PlayerState> &players,
                        const std::string &ignore_id, const afps::sim::CollisionWorld *world,
                        const ProjectileWorldImpactResolver &world_resolver) {
  ProjectileImpact impact;
  if (!std::isfinite(delta.x) || !std::isfinite(delta.y) || !std::isfinite(delta.z)) {
    return impact;
  }

  const Vec3 origin = projectile.position;
  double best_t = std::numeric_limits<double>::infinity();
  std::string best_target;

  const double radius = std::max(0.0, projectile.radius);
  const double player_radius = ResolveRadius(config) + radius;

  for (const auto &entry : players) {
    if (entry.first == ignore_id) {
      continue;
    }
    const auto &state = entry.second;
    const Vec3 base{state.x, state.y, state.z};
    const double height = ResolveHeight(config, state);
    double t = 0.0;
    if (!SegmentCylinder(origin, delta, base, height, player_radius, t)) {
      continue;
    }
    if (t < 0.0 || t > 1.0) {
      continue;
    }
    if (t < best_t) {
      best_t = t;
      best_target = entry.first;
    }
  }

  ProjectileWorldImpact world_impact;
  if (world_resolver) {
    world_impact = world_resolver(projectile, delta, config, world);
    if (!world_impact.hit || !std::isfinite(world_impact.t) || world_impact.t < 0.0 ||
        world_impact.t > 1.0) {
      world_impact = ProjectileWorldImpact{};
    }
  } else {
    const afps::sim::RaycastHit world_hit = afps::sim::RaycastWorld(
        {origin.x, origin.y, origin.z}, {delta.x, delta.y, delta.z}, config, world);
    if (world_hit.hit && std::isfinite(world_hit.t) && world_hit.t >= 0.0 && world_hit.t <= 1.0) {
      world_impact.hit = true;
      world_impact.t = world_hit.t;
      world_impact.position = {origin.x + delta.x * world_hit.t, origin.y + delta.y * world_hit.t,
                               origin.z + delta.z * world_hit.t};
      world_impact.normal = {world_hit.normal_x, world_hit.normal_y, world_hit.normal_z};
      world_impact.surface_type = world_hit.surface_type;
    }
  }
  if (!world_impact.hit && std::isfinite(delta.z) && delta.z < 0.0) {
    if (origin.z <= 0.0) {
      world_impact.hit = true;
      world_impact.t = 0.0;
      world_impact.position = origin;
      world_impact.normal = {0.0, 0.0, 1.0};
      world_impact.surface_type = 2;
    } else {
      const double t_ground = (0.0 - origin.z) / delta.z;
      if (t_ground >= 0.0 && t_ground <= 1.0) {
        world_impact.hit = true;
        world_impact.t = t_ground;
        world_impact.position = {origin.x + delta.x * t_ground, origin.y + delta.y * t_ground,
                                 origin.z + delta.z * t_ground};
        world_impact.normal = {0.0, 0.0, 1.0};
        world_impact.surface_type = 2;
      }
    }
  }

  bool hit_world = false;
  if (!best_target.empty()) {
    if (world_impact.hit && std::isfinite(world_impact.t) && world_impact.t <= best_t) {
      hit_world = true;
      best_target.clear();
      best_t = world_impact.t;
    }
  } else if (world_impact.hit && std::isfinite(world_impact.t)) {
    hit_world = true;
    best_t = world_impact.t;
  }

  if (!std::isfinite(best_t) || best_t < 0.0 || best_t > 1.0) {
    return impact;
  }

  impact.hit = true;
  impact.hit_world = hit_world;
  impact.target_id = best_target;
  impact.t = best_t;
  impact.position = {origin.x + delta.x * best_t, origin.y + delta.y * best_t,
                     origin.z + delta.z * best_t};
  if (hit_world) {
    if (std::isfinite(world_impact.position.x) && std::isfinite(world_impact.position.y) &&
        std::isfinite(world_impact.position.z)) {
      impact.position = world_impact.position;
    }
    impact.normal = world_impact.normal;
    impact.surface_type = world_impact.surface_type;
  }
  return impact;
}

std::vector<ExplosionHit>
ComputeExplosionDamage(const Vec3 &center, double radius, double max_damage,
                       const std::unordered_map<std::string, afps::sim::PlayerState> &players,
                       const std::string &ignore_id) {
  return ComputeExplosionDamage(center, radius, max_damage, afps::sim::kDefaultSimConfig, players,
                                ignore_id);
}

Vec3 ExplosionOrigin(const ProjectileImpact &impact) {
  if (!impact.hit_world) {
    return impact.position;
  }
  return {impact.position.x + impact.normal.x * kExplosionSurfaceOffset,
          impact.position.y + impact.normal.y * kExplosionSurfaceOffset,
          impact.position.z + impact.normal.z * kExplosionSurfaceOffset};
}

std::vector<ExplosionHit>
ComputeExplosionDamage(const Vec3 &center, double radius, double max_damage,
                       const afps::sim::SimConfig &config,
                       const std::unordered_map<std::string, afps::sim::PlayerState> &players,
                       const std::string &ignore_id, const LineBlockedFn &line_blocked) {
  std::vector<ExplosionHit> hits;
  if (!std::isfinite(max_damage) || max_damage <= 0.0) {
    return hits;
  }
  if (!std::isfinite(radius) || radius <= 0.0) {
    return hits;
  }
  const double radius_sq = radius * radius;
  for (const auto &entry : players) {
    if (!ignore_id.empty() && entry.first == ignore_id) {
      continue;
    }
    const auto &state = entry.second;
    const Vec3 target{state.x, state.y, state.z + ResolveCenterHeight(config, state)};
    const double dx = target.x - center.x;
    const double dy = target.y - center.y;
    const double dz = target.z - center.z;
    const double dist_sq = dx * dx + dy * dy + dz * dz;
    if (!std::isfinite(dist_sq) || dist_sq > radius_sq) {
      continue;
    }
    const double dist = std::sqrt(dist_sq);
    const double falloff = std::max(0.0, 1.0 - (dist / radius));
    const double damage = max_damage * falloff;
    if (!std::isfinite(damage) || damage <= 0.0) {
      continue;
    }
    if (line_blocked) {
      constexpr double kFeetClearance = 0.1;
      const Vec3 feet{state.x, state.y, state.z + kFeetClearance};
      const Vec3 eyes{state.x, state.y, state.z + ResolveEyeHeight(config, state)};
      if (line_blocked(center, target) && line_blocked(center, eyes) &&
          line_blocked(center, feet)) {
        continue;
      }
    }
    hits.push_back({entry.first, damage, dist});
  }
  return hits;
}

std::vector<ShockwaveHit>
ComputeShockwaveHits(const Vec3 &center, double radius, double max_impulse, double max_damage,
                     const afps::sim::SimConfig &config,
                     const std::unordered_map<std::string, afps::sim::PlayerState> &players,
                     const std::string &ignore_id, const afps::sim::CollisionWorld *world) {
  std::vector<ShockwaveHit> hits;
  if (!std::isfinite(radius) || radius <= 0.0) {
    return hits;
  }
  const double safe_impulse = std::isfinite(max_impulse) ? std::max(0.0, max_impulse) : 0.0;
  const double safe_damage = std::isfinite(max_damage) ? std::max(0.0, max_damage) : 0.0;
  if (safe_impulse <= 0.0 && safe_damage <= 0.0) {
    return hits;
  }
  const double radius_sq = radius * radius;
  for (const auto &entry : players) {
    if (!ignore_id.empty() && entry.first == ignore_id) {
      continue;
    }
    const auto &state = entry.second;
    const Vec3 target{state.x, state.y, state.z + ResolveCenterHeight(config, state)};
    const double dx = target.x - center.x;
    const double dy = target.y - center.y;
    const double dz = target.z - center.z;
    const double dist_sq = dx * dx + dy * dy + dz * dz;
    if (!std::isfinite(dist_sq) || dist_sq > radius_sq) {
      continue;
    }
    const double dist = std::sqrt(dist_sq);
    const double falloff = std::max(0.0, 1.0 - (dist / radius));
    if (falloff <= 0.0) {
      continue;
    }
    if (dist > 1e-6 && std::isfinite(dist)) {
      const afps::sim::Vec3 origin{center.x, center.y, center.z};
      const afps::sim::Vec3 dir{dx / dist, dy / dist, dz / dist};
      const afps::sim::RaycastHit los_hit = afps::sim::RaycastWorld(origin, dir, config, world);
      if (los_hit.hit && los_hit.t + 1e-4 < dist) {
        continue;
      }
    }
    const double impulse_mag = safe_impulse * falloff;
    const double damage = safe_damage * falloff;
    if (!std::isfinite(impulse_mag) && !std::isfinite(damage)) {
      continue;
    }
    Vec3 dir{0.0, 0.0, 1.0};
    if (dist > 1e-6 && std::isfinite(dist)) {
      dir = {dx / dist, dy / dist, dz / dist};
    }
    Vec3 impulse{dir.x * impulse_mag, dir.y * impulse_mag, dir.z * impulse_mag};
    if (!std::isfinite(impulse.x)) {
      impulse.x = 0.0;
    }
    if (!std::isfinite(impulse.y)) {
      impulse.y = 0.0;
    }
    if (!std::isfinite(impulse.z)) {
      impulse.z = 0.0;
    }
    hits.push_back({entry.first, impulse, std::max(0.0, damage), dist});
  }
  return hits;
}

} // namespace afps::combat
