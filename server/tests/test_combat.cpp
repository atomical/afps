#include "doctest.h"

#include "combat.h"
#include "sim/sim.h"
#include "world_hit.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <random>
#include <string>
#include <unordered_map>
#include <vector>

using afps::combat::ApplyDamage;
using afps::combat::ApplyDamageWithShield;
using afps::combat::ApplyShieldMultiplier;
using afps::combat::ComputeExplosionDamage;
using afps::combat::ComputeShockwaveHits;
using afps::combat::CreateCombatState;
using afps::combat::IsShieldFacing;
using afps::combat::PoseHistory;
using afps::combat::ProjectileState;
using afps::combat::ResolveHitscan;
using afps::combat::ResolveProjectileImpact;
using afps::combat::SanitizeViewAngles;
using afps::combat::UpdateRespawn;
using afps::combat::ViewAngles;
using afps::combat::ViewDirection;

namespace {
constexpr const char *kProjectilePrefabId = "projectile-building-test.glb";

afps::world::CollisionMeshRegistry MakeProjectileCollisionMeshRegistry(bool with_triangle) {
  afps::world::CollisionMeshRegistry registry;
  registry.version = 1;

  afps::world::CollisionMeshPrefab prefab;
  prefab.id = kProjectilePrefabId;
  prefab.surface_type = static_cast<uint8_t>(SurfaceType::Metal);
  prefab.has_explicit_triangles = true;
  prefab.bounds.min_x = 0.0;
  prefab.bounds.min_y = -1.0;
  prefab.bounds.min_z = 0.0;
  prefab.bounds.max_x = 3.0;
  prefab.bounds.max_y = 1.0;
  prefab.bounds.max_z = 2.0;
  if (with_triangle) {
    prefab.triangle_count = 1;
    prefab.triangles.push_back({1.0, -1.0, 0.0, 1.0, 1.0, 0.0, 1.0, 0.0, 2.0});
    prefab.triangle_indices.push_back(0);
    afps::world::CollisionMeshPrefab::BvhNode node;
    node.bounds = prefab.bounds;
    node.begin = 0;
    node.end = 1;
    node.leaf = true;
    prefab.bvh_nodes.push_back(node);
  }
  registry.prefabs.push_back(prefab);
  return registry;
}

std::vector<afps::world::StaticMeshInstance> MakeProjectileMeshInstances() {
  afps::world::StaticMeshInstance instance;
  instance.instance_id = 77;
  instance.prefab_id = kProjectilePrefabId;
  instance.scale = 1.0;
  instance.first_collider_id = 42;
  instance.last_collider_id = 42;
  return {instance};
}

afps::sim::CollisionWorld MakeProjectileCoarseWorld() {
  afps::sim::CollisionWorld world;
  afps::sim::AddAabbCollider(world, {42, 0.0, -1.0, 0.0, 3.0, 1.0, 2.0, 1, 0});
  return world;
}

afps::combat::ProjectileWorldImpact ResolveProjectileWorldHitWithMesh(
    const afps::combat::ProjectileState &projectile, const afps::combat::Vec3 &delta,
    const afps::sim::SimConfig &config, const afps::sim::CollisionWorld *world,
    const std::vector<afps::world::StaticMeshInstance> &instances,
    const afps::world::CollisionMeshRegistry &registry,
    const std::unordered_map<std::string, size_t> &prefab_lookup,
    const std::unordered_map<int, uint32_t> &collider_instance_lookup) {
  afps::combat::ProjectileWorldImpact out;
  const double len = std::sqrt(delta.x * delta.x + delta.y * delta.y + delta.z * delta.z);
  if (!std::isfinite(len) || len <= 1e-9) {
    return out;
  }
  const afps::combat::Vec3 dir{delta.x / len, delta.y / len, delta.z / len};
  const auto hit = afps::server::ResolveWorldRaycast(
      projectile.position, dir, config, world, instances, registry, prefab_lookup, true, len,
      afps::server::WorldHitBackendMode::MeshOnly, &collider_instance_lookup);
  if (!hit.hit || !std::isfinite(hit.distance) || hit.distance < 0.0 || hit.distance > len) {
    return out;
  }
  out.hit = true;
  out.t = hit.distance / len;
  out.position = hit.position;
  out.normal = hit.normal;
  out.surface_type = static_cast<uint8_t>(hit.surface);
  return out;
}
} // namespace

TEST_CASE("PoseHistory returns latest sample at or before tick") {
  PoseHistory history(3);
  afps::sim::PlayerState state;
  state.x = 1.0;
  history.Push(1, state);
  state.x = 2.0;
  history.Push(3, state);
  state.x = 3.0;
  history.Push(5, state);

  afps::sim::PlayerState out;
  CHECK(history.SampleAtOrBefore(4, out));
  CHECK(out.x == doctest::Approx(2.0));
  CHECK(history.SampleAtOrBefore(5, out));
  CHECK(out.x == doctest::Approx(3.0));
}

TEST_CASE("ViewDirection aligns with yaw/pitch conventions") {
  const auto angles = SanitizeViewAngles(0.0, 0.0);
  const auto dir = ViewDirection(angles);
  CHECK(dir.x == doctest::Approx(0.0));
  CHECK(dir.y == doctest::Approx(-1.0));
  CHECK(dir.z == doctest::Approx(0.0));

  // Positive pitch looks down, as sent by the client.
  CHECK(ViewDirection(SanitizeViewAngles(0.0, 0.5)).z < 0.0);
  CHECK(afps::sim::ViewDirection(afps::sim::SanitizeViewAngles(0.0, 0.5)).z < 0.0);
}

TEST_CASE("ApplyDamage reduces health and increments scores on kill") {
  auto attacker = CreateCombatState();
  auto target = CreateCombatState();

  CHECK_FALSE(ApplyDamage(target, &attacker, 25.0));
  CHECK(target.health == doctest::Approx(75.0));
  CHECK(target.alive);
  CHECK(attacker.kills == 0);

  CHECK(ApplyDamage(target, &attacker, 100.0));
  CHECK_FALSE(target.alive);
  CHECK(target.health == doctest::Approx(0.0));
  CHECK(target.deaths == 1);
  CHECK(attacker.kills == 1);
}

TEST_CASE("ApplyDamage clamps health and prevents double-kill credit") {
  auto attacker = CreateCombatState();
  auto target = CreateCombatState();

  CHECK(ApplyDamage(target, &attacker, 250.0));
  CHECK(target.health == doctest::Approx(0.0));
  CHECK_FALSE(target.alive);
  CHECK(target.deaths == 1);
  CHECK(attacker.kills == 1);

  CHECK_FALSE(ApplyDamage(target, &attacker, 10.0));
  CHECK(target.health == doctest::Approx(0.0));
  CHECK(target.deaths == 1);
  CHECK(attacker.kills == 1);
}

TEST_CASE("ApplyDamage keeps health within bounds under random damage") {
  std::mt19937 rng(7);
  std::uniform_real_distribution<double> damage_dist(1.0, 75.0);

  for (int i = 0; i < 256; ++i) {
    auto target = CreateCombatState();
    double total_damage = 0.0;
    for (int hit = 0; hit < 8; ++hit) {
      const double damage = damage_dist(rng);
      total_damage += damage;
      ApplyDamage(target, nullptr, damage);
      CHECK(target.health >= 0.0);
      CHECK(target.health <= afps::combat::kMaxHealth);
      if (!target.alive) {
        break;
      }
    }
    if (total_damage >= afps::combat::kMaxHealth) {
      CHECK_FALSE(target.alive);
    }
  }
}

TEST_CASE("ApplyDamageWithShield reduces incoming damage") {
  auto attacker = CreateCombatState();
  auto target = CreateCombatState();

  CHECK_FALSE(ApplyDamageWithShield(target, &attacker, 50.0, true, 0.4));
  CHECK(target.health == doctest::Approx(80.0));
  CHECK(target.alive);
  CHECK(attacker.kills == 0);

  CHECK(ApplyDamageWithShield(target, &attacker, 80.0, false, 0.4));
  CHECK_FALSE(target.alive);
  CHECK(target.health == doctest::Approx(0.0));
  CHECK(attacker.kills == 1);
}

TEST_CASE("ApplyShieldMultiplier clamps to valid range") {
  CHECK(ApplyShieldMultiplier(10.0, true, 2.0) == doctest::Approx(10.0));
  CHECK(ApplyShieldMultiplier(10.0, true, -1.0) == doctest::Approx(0.0));
  CHECK(ApplyShieldMultiplier(10.0, false, 0.2) == doctest::Approx(10.0));
}

TEST_CASE("Shield directionality blocks attacks from the front") {
  const afps::combat::Vec3 target{0.0, 0.0, 0.0};
  const auto view = SanitizeViewAngles(0.0, 0.0);
  const afps::combat::Vec3 front{0.0, -5.0, 0.0};
  const afps::combat::Vec3 back{0.0, 5.0, 0.0};

  CHECK(IsShieldFacing(target, view, front));
  CHECK_FALSE(IsShieldFacing(target, view, back));
}

TEST_CASE("ComputeShockwaveHits applies falloff impulse inside radius") {
  std::unordered_map<std::string, afps::sim::PlayerState> players;
  afps::sim::PlayerState self{};
  self.x = 0.0;
  self.y = 0.0;
  self.z = 0.0;
  afps::sim::PlayerState near{};
  near.x = 3.0;
  near.y = 0.0;
  near.z = 0.0;
  afps::sim::PlayerState far{};
  far.x = 6.0;
  far.y = 0.0;
  far.z = 0.0;
  players.emplace("self", self);
  players.emplace("near", near);
  players.emplace("far", far);

  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 50.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;
  const afps::combat::Vec3 center{0.0, 0.0, afps::combat::kPlayerHeight * 0.5};
  const auto hits = ComputeShockwaveHits(center, 5.0, 10.0, 5.0, config, players, "self");
  REQUIRE(hits.size() == 1);
  CHECK(hits[0].target_id == "near");
  CHECK(hits[0].distance == doctest::Approx(3.0));
  CHECK(hits[0].impulse.x == doctest::Approx(4.0));
  CHECK(hits[0].impulse.y == doctest::Approx(0.0));
  CHECK(hits[0].impulse.z == doctest::Approx(0.0));
  CHECK(hits[0].damage == doctest::Approx(2.0));
}

TEST_CASE("ComputeShockwaveHits respects line of sight") {
  std::unordered_map<std::string, afps::sim::PlayerState> players;
  afps::sim::PlayerState self{};
  self.x = 0.0;
  self.y = 0.0;
  self.z = 0.0;
  afps::sim::PlayerState blocked{};
  blocked.x = 3.0;
  blocked.y = 0.0;
  blocked.z = 0.0;
  players.emplace("self", self);
  players.emplace("blocked", blocked);

  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 10.0;
  config.obstacle_min_x = 1.0;
  config.obstacle_max_x = 2.0;
  config.obstacle_min_y = -1.0;
  config.obstacle_max_y = 1.0;

  const afps::combat::Vec3 center{0.0, 0.0, afps::combat::kPlayerHeight * 0.5};
  const auto hits = ComputeShockwaveHits(center, 6.0, 10.0, 5.0, config, players, "self");
  CHECK(hits.empty());
}

TEST_CASE("ComputeShockwaveHits uses crouched player center height") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 50.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;
  config.player_height = 1.7;
  config.crouch_height = 0.8;

  std::unordered_map<std::string, afps::sim::PlayerState> players;
  afps::sim::PlayerState target{};
  target.crouched = true;
  players.emplace("target", target);

  const afps::combat::Vec3 standing_center{0.0, 0.0, afps::combat::kPlayerHeight * 0.5};
  const auto crouched_hits =
      ComputeShockwaveHits(standing_center, 0.3, 10.0, 5.0, config, players, "");
  CHECK(crouched_hits.empty());

  players["target"].crouched = false;
  const auto standing_hits =
      ComputeShockwaveHits(standing_center, 0.3, 10.0, 5.0, config, players, "");
  REQUIRE(standing_hits.size() == 1);
  CHECK(standing_hits[0].target_id == "target");
}

TEST_CASE("UpdateRespawn restores health after timer") {
  auto state = CreateCombatState();
  CHECK(ApplyDamage(state, nullptr, 150.0));
  CHECK_FALSE(state.alive);

  CHECK_FALSE(UpdateRespawn(state, 0.5));
  CHECK_FALSE(state.alive);
  CHECK(UpdateRespawn(state, 5.0));
  CHECK(state.alive);
  CHECK(state.health == doctest::Approx(afps::combat::kMaxHealth));
}

TEST_CASE("ResolveHitscan rewinds target positions") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 100.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;

  PoseHistory shooter(10);
  PoseHistory target(10);
  afps::sim::PlayerState shooter_state;
  shooter_state.x = 0.0;
  shooter_state.y = 0.0;
  shooter_state.z = 0.0;
  shooter.Push(10, shooter_state);

  afps::sim::PlayerState target_state;
  target_state.x = 0.0;
  target_state.y = -5.0;
  target_state.z = 0.0;
  target.Push(10, target_state);
  target_state.y = 5.0;
  target.Push(11, target_state);

  std::unordered_map<std::string, PoseHistory> histories;
  histories.emplace("shooter", shooter);
  histories.emplace("target", target);

  const auto hit = ResolveHitscan("shooter", histories, 10, {0.0, 0.0}, config, 50.0);
  CHECK(hit.hit);
  CHECK(hit.target_id == "target");

  const auto miss = ResolveHitscan("shooter", histories, 11, {0.0, 0.0}, config, 50.0);
  CHECK_FALSE(miss.hit);
}

TEST_CASE("ResolveHitscan respects obstacle occlusion") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 100.0;
  config.obstacle_min_x = -1.0;
  config.obstacle_max_x = 1.0;
  config.obstacle_min_y = -3.0;
  config.obstacle_max_y = -2.0;

  PoseHistory shooter(10);
  PoseHistory target(10);
  afps::sim::PlayerState shooter_state;
  shooter_state.x = 0.0;
  shooter_state.y = 0.0;
  shooter.Push(10, shooter_state);

  afps::sim::PlayerState target_state;
  target_state.x = 0.0;
  target_state.y = -5.0;
  target.Push(10, target_state);

  std::unordered_map<std::string, PoseHistory> histories;
  histories.emplace("shooter", shooter);
  histories.emplace("target", target);

  const auto blocked = ResolveHitscan("shooter", histories, 10, {0.0, 0.0}, config, 50.0);
  CHECK_FALSE(blocked.hit);
}

TEST_CASE("ResolveHitscan ignores obstacles behind the target") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 100.0;
  config.obstacle_min_x = -1.0;
  config.obstacle_max_x = 1.0;
  config.obstacle_min_y = -8.0;
  config.obstacle_max_y = -7.0;

  PoseHistory shooter(10);
  PoseHistory target(10);
  afps::sim::PlayerState shooter_state;
  shooter_state.x = 0.0;
  shooter_state.y = 0.0;
  shooter.Push(10, shooter_state);

  afps::sim::PlayerState target_state;
  target_state.x = 0.0;
  target_state.y = -5.0;
  target.Push(10, target_state);

  std::unordered_map<std::string, PoseHistory> histories;
  histories.emplace("shooter", shooter);
  histories.emplace("target", target);

  const auto hit = ResolveHitscan("shooter", histories, 10, {0.0, 0.0}, config, 50.0);
  CHECK(hit.hit);
  CHECK(hit.target_id == "target");
}

TEST_CASE("ResolveHitscan misses when target history does not reach rewind tick") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 100.0;

  PoseHistory shooter(10);
  PoseHistory target(1);
  afps::sim::PlayerState shooter_state;
  shooter_state.x = 0.0;
  shooter_state.y = 0.0;
  shooter.Push(10, shooter_state);

  afps::sim::PlayerState target_state;
  target_state.x = 0.0;
  target_state.y = -5.0;
  target.Push(20, target_state);

  std::unordered_map<std::string, PoseHistory> histories;
  histories.emplace("shooter", shooter);
  histories.emplace("target", target);

  const auto miss = ResolveHitscan("shooter", histories, 10, {0.0, 0.0}, config, 50.0);
  CHECK_FALSE(miss.hit);
}

TEST_CASE("ResolveHitscan returns no hit when shooter is missing") {
  std::unordered_map<std::string, PoseHistory> histories;
  const auto miss =
      ResolveHitscan("missing", histories, 5, {0.0, 0.0}, afps::sim::kDefaultSimConfig, 50.0);
  CHECK_FALSE(miss.hit);
}

TEST_CASE("ResolveHitscan respects weapon range") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 100.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;

  PoseHistory shooter(10);
  PoseHistory target(10);
  afps::sim::PlayerState shooter_state;
  shooter_state.x = 0.0;
  shooter_state.y = 0.0;
  shooter_state.z = 0.0;
  shooter.Push(1, shooter_state);

  afps::sim::PlayerState target_state;
  target_state.x = 0.0;
  target_state.y = -10.0;
  target_state.z = 0.0;
  target.Push(1, target_state);

  std::unordered_map<std::string, PoseHistory> histories;
  histories.emplace("shooter", shooter);
  histories.emplace("target", target);

  const auto short_range = ResolveHitscan("shooter", histories, 1, {0.0, 0.0}, config, 5.0);
  CHECK_FALSE(short_range.hit);

  const auto long_range = ResolveHitscan("shooter", histories, 1, {0.0, 0.0}, config, 15.0);
  CHECK(long_range.hit);
  CHECK(long_range.target_id == "target");
}

TEST_CASE("ResolveHitscan selects the closest target") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 100.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;

  PoseHistory shooter(10);
  PoseHistory near_target(10);
  PoseHistory far_target(10);
  afps::sim::PlayerState shooter_state;
  shooter_state.x = 0.0;
  shooter_state.y = 0.0;
  shooter_state.z = 0.0;
  shooter.Push(2, shooter_state);

  afps::sim::PlayerState near_state;
  near_state.x = 0.0;
  near_state.y = -3.0;
  near_state.z = 0.0;
  near_target.Push(2, near_state);

  afps::sim::PlayerState far_state;
  far_state.x = 0.0;
  far_state.y = -6.0;
  far_state.z = 0.0;
  far_target.Push(2, far_state);

  std::unordered_map<std::string, PoseHistory> histories;
  histories.emplace("shooter", shooter);
  histories.emplace("near", near_target);
  histories.emplace("far", far_target);

  const auto hit = ResolveHitscan("shooter", histories, 2, {0.0, 0.0}, config, 50.0);
  CHECK(hit.hit);
  CHECK(hit.target_id == "near");
}

TEST_CASE("ResolveHitscan uses rewound target position for hit distance") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 100.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;
  config.player_radius = 0.5;

  PoseHistory shooter(5);
  PoseHistory target(5);
  afps::sim::PlayerState shooter_state;
  shooter_state.x = 0.0;
  shooter_state.y = 0.0;
  shooter_state.z = 0.0;
  shooter.Push(1, shooter_state);
  shooter.Push(2, shooter_state);

  afps::sim::PlayerState target_state;
  target_state.x = 0.0;
  target_state.y = -5.0;
  target_state.z = 0.0;
  target.Push(1, target_state);
  target_state.y = -9.0;
  target.Push(2, target_state);

  std::unordered_map<std::string, PoseHistory> histories;
  histories.emplace("shooter", shooter);
  histories.emplace("target", target);

  const auto near_hit = ResolveHitscan("shooter", histories, 1, {0.0, 0.0}, config, 50.0);
  CHECK(near_hit.hit);
  CHECK(near_hit.distance == doctest::Approx(4.5));
  CHECK(near_hit.position.y == doctest::Approx(-4.5));

  const auto far_hit = ResolveHitscan("shooter", histories, 2, {0.0, 0.0}, config, 50.0);
  CHECK(far_hit.hit);
  CHECK(far_hit.distance == doctest::Approx(8.5));
  CHECK(far_hit.position.y == doctest::Approx(-8.5));
}

TEST_CASE("ResolveHitscan selects target based on rewind tick") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 100.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;

  PoseHistory shooter(5);
  PoseHistory target_a(5);
  PoseHistory target_b(5);
  afps::sim::PlayerState shooter_state;
  shooter_state.x = 0.0;
  shooter_state.y = 0.0;
  shooter_state.z = 0.0;
  shooter.Push(1, shooter_state);
  shooter.Push(2, shooter_state);

  afps::sim::PlayerState a_state;
  a_state.x = 0.0;
  a_state.y = -5.0;
  a_state.z = 0.0;
  target_a.Push(1, a_state);
  a_state.x = 3.0;
  target_a.Push(2, a_state);

  afps::sim::PlayerState b_state;
  b_state.x = 3.0;
  b_state.y = -5.0;
  b_state.z = 0.0;
  target_b.Push(1, b_state);
  b_state.x = 0.0;
  target_b.Push(2, b_state);

  std::unordered_map<std::string, PoseHistory> histories;
  histories.emplace("shooter", shooter);
  histories.emplace("a", target_a);
  histories.emplace("b", target_b);

  const auto hit_tick1 = ResolveHitscan("shooter", histories, 1, {0.0, 0.0}, config, 50.0);
  CHECK(hit_tick1.hit);
  CHECK(hit_tick1.target_id == "a");

  const auto hit_tick2 = ResolveHitscan("shooter", histories, 2, {0.0, 0.0}, config, 50.0);
  CHECK(hit_tick2.hit);
  CHECK(hit_tick2.target_id == "b");
}

TEST_CASE("ResolveHitscan handles non-finite inputs safely") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 100.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;
  config.player_radius = 0.5;

  PoseHistory shooter(5);
  PoseHistory target(5);
  afps::sim::PlayerState shooter_state;
  shooter_state.x = 0.0;
  shooter_state.y = 0.0;
  shooter_state.z = 0.0;
  shooter.Push(1, shooter_state);

  afps::sim::PlayerState target_state;
  target_state.x = 0.0;
  target_state.y = -5.0;
  target_state.z = 0.0;
  target.Push(1, target_state);

  std::unordered_map<std::string, PoseHistory> histories;
  histories.emplace("shooter", shooter);
  histories.emplace("target", target);

  const double nan = std::numeric_limits<double>::quiet_NaN();
  const double inf = std::numeric_limits<double>::infinity();
  const std::vector<ViewAngles> angles = {
      {nan, 0.0}, {inf, 0.0}, {-inf, 0.0}, {0.0, nan}, {0.0, inf}, {nan, inf},
  };
  const std::vector<double> ranges = {50.0, nan, -1.0};

  for (const auto &view : angles) {
    for (const auto range : ranges) {
      const auto hit = ResolveHitscan("shooter", histories, 1, view, config, range);
      CHECK(hit.hit);
      CHECK(hit.target_id == "target");
      CHECK(std::isfinite(hit.distance));
      CHECK(hit.distance == doctest::Approx(4.5));
      CHECK(std::isfinite(hit.position.x));
      CHECK(std::isfinite(hit.position.y));
      CHECK(std::isfinite(hit.position.z));
    }
  }
}

TEST_CASE("ResolveHitscan handles random view inputs safely") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 100.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;
  config.player_radius = 0.5;

  PoseHistory shooter(5);
  PoseHistory target(5);
  afps::sim::PlayerState shooter_state;
  shooter_state.x = 0.0;
  shooter_state.y = 0.0;
  shooter_state.z = 0.0;
  shooter.Push(1, shooter_state);

  afps::sim::PlayerState target_state;
  target_state.x = 0.0;
  target_state.y = -5.0;
  target_state.z = 0.0;
  target.Push(1, target_state);

  std::unordered_map<std::string, PoseHistory> histories;
  histories.emplace("shooter", shooter);
  histories.emplace("target", target);

  std::mt19937 rng(1337);
  std::uniform_real_distribution<double> yaw_dist(-3.1415926535, 3.1415926535);
  std::uniform_real_distribution<double> pitch_dist(-1.5, 1.5);
  std::uniform_real_distribution<double> range_dist(-10.0, 60.0);

  for (int i = 0; i < 512; ++i) {
    const ViewAngles view{yaw_dist(rng), pitch_dist(rng)};
    const double range = range_dist(rng);
    const auto hit = ResolveHitscan("shooter", histories, 1, view, config, range);
    if (hit.hit) {
      CHECK(std::isfinite(hit.distance));
      CHECK(hit.distance >= 0.0);
      if (std::isfinite(range) && range > 0.0) {
        CHECK(hit.distance <= range + 1e-6);
      }
      CHECK(std::isfinite(hit.position.x));
      CHECK(std::isfinite(hit.position.y));
      CHECK(std::isfinite(hit.position.z));
    }
  }
}

TEST_CASE("ResolveHitscan hits angled target with yaw") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 100.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;

  PoseHistory shooter(5);
  PoseHistory target(5);
  afps::sim::PlayerState shooter_state;
  shooter_state.x = 0.0;
  shooter_state.y = 0.0;
  shooter_state.z = 0.0;
  shooter.Push(1, shooter_state);

  afps::sim::PlayerState target_state;
  target_state.x = 5.0;
  target_state.y = -5.0;
  target_state.z = 0.0;
  target.Push(1, target_state);

  std::unordered_map<std::string, PoseHistory> histories;
  histories.emplace("shooter", shooter);
  histories.emplace("target", target);

  const double yaw =
      std::atan2(target_state.x - shooter_state.x, -(target_state.y - shooter_state.y));
  const auto hit = ResolveHitscan("shooter", histories, 1, {yaw, 0.0}, config, 50.0);
  CHECK(hit.hit);
  CHECK(hit.target_id == "target");
}

TEST_CASE("ResolveHitscan rewinds shooter position") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 100.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;

  PoseHistory shooter(10);
  PoseHistory target(10);
  afps::sim::PlayerState shooter_state;
  shooter_state.x = 0.0;
  shooter_state.y = 0.0;
  shooter_state.z = 0.0;
  shooter.Push(5, shooter_state);
  shooter_state.x = 4.0;
  shooter.Push(6, shooter_state);

  afps::sim::PlayerState target_state;
  target_state.x = 0.0;
  target_state.y = -5.0;
  target_state.z = 0.0;
  target.Push(5, target_state);
  target.Push(6, target_state);

  std::unordered_map<std::string, PoseHistory> histories;
  histories.emplace("shooter", shooter);
  histories.emplace("target", target);

  const auto rewind_hit = ResolveHitscan("shooter", histories, 5, {0.0, 0.0}, config, 50.0);
  CHECK(rewind_hit.hit);
  CHECK(rewind_hit.target_id == "target");

  const auto moved_miss = ResolveHitscan("shooter", histories, 6, {0.0, 0.0}, config, 50.0);
  CHECK_FALSE(moved_miss.hit);
}

TEST_CASE("ResolveHitscan uses crouched shooter eye height") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 100.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;
  config.player_height = 1.0;
  config.crouch_height = 0.6;

  PoseHistory shooter(5);
  afps::sim::PlayerState shooter_state;
  shooter_state.crouched = true;
  shooter.Push(1, shooter_state);

  PoseHistory target(5);
  afps::sim::PlayerState target_state;
  target_state.x = 0.0;
  target_state.y = -5.0;
  target_state.z = 0.0;
  target.Push(1, target_state);

  std::unordered_map<std::string, PoseHistory> histories;
  histories.emplace("shooter", shooter);
  histories.emplace("target", target);

  const auto hit = ResolveHitscan("shooter", histories, 1, {0.0, 0.0}, config, 50.0);
  REQUIRE(hit.hit);
  CHECK(hit.target_id == "target");
  CHECK(hit.position.z == doctest::Approx(afps::sim::ResolveEyeHeight(config, true)));
}

TEST_CASE("ResolveHitscan misses above crouched target hit volume") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 100.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;
  config.player_height = 1.7;
  config.crouch_height = 0.8;

  PoseHistory shooter(5);
  afps::sim::PlayerState shooter_state;
  shooter.Push(1, shooter_state);

  PoseHistory crouched_target(5);
  afps::sim::PlayerState target_state;
  target_state.x = 0.0;
  target_state.y = -5.0;
  target_state.z = 0.0;
  target_state.crouched = true;
  crouched_target.Push(1, target_state);

  std::unordered_map<std::string, PoseHistory> crouched_histories;
  crouched_histories.emplace("shooter", shooter);
  crouched_histories.emplace("target", crouched_target);
  const auto crouched_miss =
      ResolveHitscan("shooter", crouched_histories, 1, {0.0, 0.0}, config, 50.0);
  CHECK_FALSE(crouched_miss.hit);

  PoseHistory standing_target(5);
  target_state.crouched = false;
  standing_target.Push(1, target_state);

  std::unordered_map<std::string, PoseHistory> standing_histories;
  standing_histories.emplace("shooter", shooter);
  standing_histories.emplace("target", standing_target);
  const auto standing_hit =
      ResolveHitscan("shooter", standing_histories, 1, {0.0, 0.0}, config, 50.0);
  REQUIRE(standing_hit.hit);
  CHECK(standing_hit.target_id == "target");
}

TEST_CASE("ResolveProjectileImpact hits player before world") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 50.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;

  std::unordered_map<std::string, afps::sim::PlayerState> players;
  afps::sim::PlayerState target;
  target.x = 0.0;
  target.y = -3.0;
  target.z = 0.0;
  players.emplace("target", target);

  ProjectileState projectile;
  projectile.position = {0.0, 0.0, 1.0};
  projectile.velocity = {0.0, -10.0, 0.0};
  projectile.radius = 0.0;

  const afps::combat::Vec3 delta{projectile.velocity.x * 0.5, projectile.velocity.y * 0.5,
                                 projectile.velocity.z * 0.5};
  const auto impact = ResolveProjectileImpact(projectile, delta, config, players, "owner");
  CHECK(impact.hit);
  CHECK(impact.target_id == "target");
  CHECK_FALSE(impact.hit_world);
}

TEST_CASE("ResolveProjectileImpact misses above crouched target hit volume") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 50.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;
  config.player_height = 1.7;
  config.crouch_height = 0.8;

  std::unordered_map<std::string, afps::sim::PlayerState> players;
  afps::sim::PlayerState target;
  target.x = 0.0;
  target.y = -3.0;
  target.z = 0.0;
  target.crouched = true;
  players.emplace("target", target);

  ProjectileState projectile;
  projectile.position = {0.0, 0.0, 1.4};
  projectile.velocity = {0.0, -10.0, 0.0};
  projectile.radius = 0.0;

  const afps::combat::Vec3 delta{projectile.velocity.x * 0.5, projectile.velocity.y * 0.5,
                                 projectile.velocity.z * 0.5};
  const auto crouched_miss = ResolveProjectileImpact(projectile, delta, config, players, "owner");
  CHECK_FALSE(crouched_miss.hit);

  players["target"].crouched = false;
  const auto standing_hit = ResolveProjectileImpact(projectile, delta, config, players, "owner");
  REQUIRE(standing_hit.hit);
  CHECK(standing_hit.target_id == "target");
  CHECK_FALSE(standing_hit.hit_world);
}

TEST_CASE("ResolveProjectileImpact hits arena boundary when no target") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 2.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;

  std::unordered_map<std::string, afps::sim::PlayerState> players;

  ProjectileState projectile;
  projectile.position = {0.0, 0.0, 1.0};
  projectile.velocity = {10.0, 0.0, 0.0};
  projectile.radius = 0.0;

  const afps::combat::Vec3 delta{projectile.velocity.x * 0.5, projectile.velocity.y * 0.5,
                                 projectile.velocity.z * 0.5};
  const auto impact = ResolveProjectileImpact(projectile, delta, config, players, "owner");
  CHECK(impact.hit);
  CHECK(impact.hit_world);
}

TEST_CASE("ResolveProjectileImpact uses mesh resolver instead of coarse building AABB") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 0.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;

  const auto registry = MakeProjectileCollisionMeshRegistry(false);
  const auto instances = MakeProjectileMeshInstances();
  const std::unordered_map<std::string, size_t> prefab_lookup{{kProjectilePrefabId, 0}};
  const std::unordered_map<int, uint32_t> collider_instance_lookup{{42, 77}};
  const auto world = MakeProjectileCoarseWorld();

  std::unordered_map<std::string, afps::sim::PlayerState> players;
  afps::sim::PlayerState target;
  target.x = 2.5;
  target.y = 0.0;
  target.z = 0.0;
  players.emplace("target", target);

  ProjectileState projectile;
  projectile.position = {-1.0, 0.0, 1.0};
  projectile.radius = 0.0;

  const afps::combat::Vec3 delta{4.0, 0.0, 0.0};
  const afps::combat::ProjectileWorldImpactResolver resolver =
      [&](const afps::combat::ProjectileState &state, const afps::combat::Vec3 &step,
          const afps::sim::SimConfig &step_config, const afps::sim::CollisionWorld *step_world) {
        return ResolveProjectileWorldHitWithMesh(state, step, step_config, step_world, instances,
                                                 registry, prefab_lookup, collider_instance_lookup);
      };

  const auto impact =
      ResolveProjectileImpact(projectile, delta, config, players, "owner", &world, resolver);
  CHECK(impact.hit);
  CHECK_FALSE(impact.hit_world);
  CHECK(impact.target_id == "target");
}

TEST_CASE("ResolveProjectileImpact reports detailed mesh world impact") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 0.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;

  const auto registry = MakeProjectileCollisionMeshRegistry(true);
  const auto instances = MakeProjectileMeshInstances();
  const std::unordered_map<std::string, size_t> prefab_lookup{{kProjectilePrefabId, 0}};
  const std::unordered_map<int, uint32_t> collider_instance_lookup{{42, 77}};
  const auto world = MakeProjectileCoarseWorld();
  const std::unordered_map<std::string, afps::sim::PlayerState> players;

  ProjectileState projectile;
  projectile.position = {-1.0, 0.0, 1.0};
  projectile.radius = 0.0;

  const afps::combat::Vec3 delta{4.0, 0.0, 0.0};
  const afps::combat::ProjectileWorldImpactResolver resolver =
      [&](const afps::combat::ProjectileState &state, const afps::combat::Vec3 &step,
          const afps::sim::SimConfig &step_config, const afps::sim::CollisionWorld *step_world) {
        return ResolveProjectileWorldHitWithMesh(state, step, step_config, step_world, instances,
                                                 registry, prefab_lookup, collider_instance_lookup);
      };

  const auto impact =
      ResolveProjectileImpact(projectile, delta, config, players, "owner", &world, resolver);
  REQUIRE(impact.hit);
  CHECK(impact.hit_world);
  CHECK(impact.t == doctest::Approx(0.5));
  CHECK(impact.position.x == doctest::Approx(1.0));
  CHECK(impact.position.y == doctest::Approx(0.0));
  CHECK(impact.position.z == doctest::Approx(1.0));
  CHECK(impact.normal.x == doctest::Approx(-1.0));
  CHECK(impact.surface_type == static_cast<uint8_t>(SurfaceType::Metal));
}

TEST_CASE("ResolveProjectileImpact rejects non-finite deltas") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 50.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;

  std::unordered_map<std::string, afps::sim::PlayerState> players;
  ProjectileState projectile;
  projectile.position = {0.0, 0.0, 1.0};
  projectile.velocity = {0.0, -10.0, 0.0};
  projectile.radius = 0.0;

  const afps::combat::Vec3 delta_nan{std::numeric_limits<double>::quiet_NaN(), 0.0, 0.0};
  const auto miss_nan = ResolveProjectileImpact(projectile, delta_nan, config, players, "owner");
  CHECK_FALSE(miss_nan.hit);

  const afps::combat::Vec3 delta_inf{std::numeric_limits<double>::infinity(), 0.0, 0.0};
  const auto miss_inf = ResolveProjectileImpact(projectile, delta_inf, config, players, "owner");
  CHECK_FALSE(miss_inf.hit);
}

TEST_CASE("ResolveProjectileImpact handles random deltas safely") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 50.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;

  std::unordered_map<std::string, afps::sim::PlayerState> players;
  afps::sim::PlayerState target;
  target.x = 0.0;
  target.y = -3.0;
  target.z = 0.0;
  players.emplace("target", target);

  ProjectileState projectile;
  projectile.position = {0.0, 0.0, 1.0};
  projectile.velocity = {0.0, -10.0, 0.0};
  projectile.radius = 0.0;

  std::mt19937 rng(2024);
  std::uniform_real_distribution<double> delta_dist(-5.0, 5.0);
  std::uniform_real_distribution<double> z_dist(-2.0, 2.0);

  for (int i = 0; i < 512; ++i) {
    const afps::combat::Vec3 delta{delta_dist(rng), delta_dist(rng), z_dist(rng)};
    const auto impact = ResolveProjectileImpact(projectile, delta, config, players, "owner");
    if (impact.hit) {
      CHECK(std::isfinite(impact.t));
      CHECK(impact.t >= 0.0);
      CHECK(impact.t <= 1.0);
      CHECK(std::isfinite(impact.position.x));
      CHECK(std::isfinite(impact.position.y));
      CHECK(std::isfinite(impact.position.z));
    }
  }
}

TEST_CASE("ComputeExplosionDamage applies falloff") {
  std::unordered_map<std::string, afps::sim::PlayerState> players;
  afps::sim::PlayerState a;
  a.x = 0.0;
  a.y = 0.0;
  a.z = 0.0;
  players.emplace("a", a);
  afps::sim::PlayerState b;
  b.x = 2.0;
  b.y = 0.0;
  b.z = 0.0;
  players.emplace("b", b);

  const double radius = 4.0;
  const double max_damage = 100.0;
  const afps::combat::Vec3 center{0.0, 0.0, afps::combat::kPlayerHeight * 0.5};
  const auto hits = ComputeExplosionDamage(center, radius, max_damage, players, "");
  CHECK(hits.size() == 2);

  double damage_a = 0.0;
  double damage_b = 0.0;
  for (const auto &hit : hits) {
    if (hit.target_id == "a") {
      damage_a = hit.damage;
    }
    if (hit.target_id == "b") {
      damage_b = hit.damage;
    }
  }
  CHECK(damage_a == doctest::Approx(max_damage));
  CHECK(damage_b == doctest::Approx(max_damage * 0.5));
}

TEST_CASE("ComputeExplosionDamage is blocked by walls but not by low cover") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 20.0;
  std::unordered_map<std::string, afps::sim::PlayerState> players;
  players["behind"].x = 2.0;
  players["same_side"].x = -2.0;

  const auto targets_with_wall = [&](double wall_height) {
    afps::sim::CollisionWorld world;
    afps::sim::AabbCollider wall;
    wall.id = 1;
    wall.min_x = 0.0;
    wall.max_x = 0.5;
    wall.min_y = -5.0;
    wall.max_y = 5.0;
    wall.min_z = 0.0;
    wall.max_z = wall_height;
    afps::sim::AddAabbCollider(world, wall);
    const auto blocked = [&](const afps::combat::Vec3 &from, const afps::combat::Vec3 &to) {
      const double dx = to.x - from.x;
      const double dy = to.y - from.y;
      const double dz = to.z - from.z;
      const double len = std::sqrt(dx * dx + dy * dy + dz * dz);
      const auto hit = afps::sim::RaycastWorld({from.x, from.y, from.z},
                                               {dx / len, dy / len, dz / len}, config, &world);
      return hit.hit && hit.t + 1e-4 < len;
    };
    // A rocket that hit the wall's near face.
    afps::combat::ProjectileImpact impact;
    impact.hit = true;
    impact.hit_world = true;
    impact.position = {0.0, 0.0, 0.8};
    impact.normal = {-1.0, 0.0, 0.0};
    std::vector<std::string> ids;
    for (const auto &hit : ComputeExplosionDamage(afps::combat::ExplosionOrigin(impact), 6.0, 100.0,
                                                  config, players, "", blocked)) {
      ids.push_back(hit.target_id);
    }
    std::sort(ids.begin(), ids.end());
    return ids;
  };

  CHECK(targets_with_wall(4.0) == std::vector<std::string>{"same_side"});
  // Hitting just below the top of a low wall leaves the eyes behind it exposed.
  CHECK(targets_with_wall(0.81) == std::vector<std::string>{"behind", "same_side"});
}

TEST_CASE("ComputeExplosionDamage uses crouched player center height with config") {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.player_height = 1.7;
  config.crouch_height = 0.8;

  std::unordered_map<std::string, afps::sim::PlayerState> players;
  afps::sim::PlayerState target;
  target.x = 0.0;
  target.y = 0.0;
  target.z = 0.0;
  target.crouched = true;
  players.emplace("target", target);

  const afps::combat::Vec3 standing_center{0.0, 0.0, afps::combat::kPlayerHeight * 0.5};
  const auto crouched_hits =
      ComputeExplosionDamage(standing_center, 0.3, 100.0, config, players, "");
  CHECK(crouched_hits.empty());

  players["target"].crouched = false;
  const auto standing_hits =
      ComputeExplosionDamage(standing_center, 0.3, 100.0, config, players, "");
  REQUIRE(standing_hits.size() == 1);
  CHECK(standing_hits[0].target_id == "target");
  CHECK(standing_hits[0].damage == doctest::Approx(100.0));
}

TEST_CASE("ComputeExplosionDamage rejects invalid radius or damage") {
  std::unordered_map<std::string, afps::sim::PlayerState> players;
  afps::sim::PlayerState a;
  a.x = 0.0;
  a.y = 0.0;
  a.z = 0.0;
  players.emplace("a", a);

  const afps::combat::Vec3 center{0.0, 0.0, afps::combat::kPlayerHeight * 0.5};
  const auto empty_radius = ComputeExplosionDamage(center, -1.0, 100.0, players, "");
  CHECK(empty_radius.empty());

  const auto empty_damage = ComputeExplosionDamage(center, 4.0, -5.0, players, "");
  CHECK(empty_damage.empty());

  const auto empty_nan =
      ComputeExplosionDamage(center, std::numeric_limits<double>::quiet_NaN(), 100.0, players, "");
  CHECK(empty_nan.empty());
}

TEST_CASE("ComputeExplosionDamage handles random inputs safely") {
  std::unordered_map<std::string, afps::sim::PlayerState> players;
  afps::sim::PlayerState a;
  a.x = 0.0;
  a.y = 0.0;
  a.z = 0.0;
  players.emplace("a", a);
  afps::sim::PlayerState b;
  b.x = 3.0;
  b.y = -2.0;
  b.z = 0.0;
  players.emplace("b", b);

  std::mt19937 rng(99);
  std::uniform_real_distribution<double> center_dist(-2.0, 2.0);
  std::uniform_real_distribution<double> radius_dist(0.1, 10.0);
  std::uniform_real_distribution<double> damage_dist(1.0, 200.0);

  for (int i = 0; i < 512; ++i) {
    const afps::combat::Vec3 center{center_dist(rng), center_dist(rng),
                                    afps::combat::kPlayerHeight * 0.5};
    const double radius = radius_dist(rng);
    const double max_damage = damage_dist(rng);
    const auto hits = ComputeExplosionDamage(center, radius, max_damage, players, "");
    for (const auto &hit : hits) {
      CHECK(std::isfinite(hit.damage));
      CHECK(hit.damage > 0.0);
      CHECK(hit.damage <= max_damage + 1e-6);
      CHECK(std::isfinite(hit.distance));
      CHECK(hit.distance >= 0.0);
      CHECK(hit.distance <= radius + 1e-6);
    }
  }
}

TEST_CASE("ResolveHitscan hits a player through the top of the hit volume") {
  const afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  const double pi = std::acos(-1.0);

  afps::sim::PlayerState shooter_state;
  shooter_state.z = 3.0;
  afps::sim::PlayerState target_state;
  target_state.x = 0.7;
  std::unordered_map<std::string, PoseHistory> histories;
  histories.emplace("shooter", PoseHistory(4));
  histories.emplace("target", PoseHistory(4));
  histories["shooter"].Push(1, shooter_state);
  histories["target"].Push(1, target_state);

  // Aim at the centre of the target's head from almost directly above.
  const double drop = shooter_state.z + afps::sim::ResolveEyeHeight(config) - config.player_height;
  const double pitch = std::atan2(drop, target_state.x);
  const auto hit = ResolveHitscan("shooter", histories, 1, {pi / 2.0, pitch}, config, 60.0);
  REQUIRE(hit.hit);
  CHECK(hit.position.z == doctest::Approx(config.player_height));
  CHECK(hit.position.x == doctest::Approx(target_state.x));
}

TEST_CASE("ResolveProjectileImpact hits a player the projectile starts inside") {
  const afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  std::unordered_map<std::string, afps::sim::PlayerState> players;
  players.emplace("target", afps::sim::PlayerState{});

  ProjectileState projectile;
  projectile.position = {0.0, 0.0, 1.0};
  projectile.radius = 0.15;
  const auto impact =
      ResolveProjectileImpact(projectile, {0.1, 0.0, 0.0}, config, players, "owner");
  REQUIRE(impact.hit);
  CHECK(impact.target_id == "target");
  CHECK(impact.t == doctest::Approx(0.0));
}

TEST_CASE("Dead players do not block hitscan") {
  const afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  std::unordered_map<std::string, PoseHistory> histories;
  for (const char *id : {"shooter", "corpse", "target"}) {
    histories.emplace(id, PoseHistory(4));
  }
  auto corpse_combat = CreateCombatState();
  const auto alive = CreateCombatState();
  afps::sim::PlayerState corpse_state;
  corpse_state.y = -3.0;
  afps::sim::PlayerState target_state;
  target_state.y = -6.0;
  auto record = [&](int tick) {
    afps::combat::RecordPose(histories["shooter"], alive, tick, {});
    afps::combat::RecordPose(histories["corpse"], corpse_combat, tick, corpse_state);
    afps::combat::RecordPose(histories["target"], alive, tick, target_state);
  };

  record(1);
  CHECK(ResolveHitscan("shooter", histories, 1, {0.0, 0.0}, config, 50.0).target_id == "corpse");

  REQUIRE(ApplyDamage(corpse_combat, nullptr, 1000.0));
  record(2);
  CHECK(ResolveHitscan("shooter", histories, 2, {0.0, 0.0}, config, 50.0).target_id == "target");

  // After a respawn, rewinding must not find the pose from the previous life.
  corpse_combat = CreateCombatState();
  corpse_state.y = 20.0;
  record(3);
  CHECK(ResolveHitscan("shooter", histories, 1, {0.0, 0.0}, config, 50.0).target_id == "target");
}

TEST_CASE("Fire cooldown accepts shots sent at the weapon's rate") {
  // Same truncation to nanoseconds as TickAccumulator at 60 Hz.
  const double dt = 0.016666666;
  for (const double weapon_cooldown : {0.08, 0.085, 0.1, 0.125, 0.2, 0.35, 0.9, 1.25}) {
    CAPTURE(weapon_cooldown);
    double cooldown = 0.0;
    int sent = 0;
    int accepted = 0;
    double next_shot = 0.0;
    for (int tick = 1; tick <= 60 * 60; ++tick) {
      cooldown = std::max(0.0, cooldown - dt);
      while (next_shot <= tick * dt) {
        ++sent;
        if (afps::combat::IsFireCooldownReady(cooldown, dt)) {
          ++accepted;
          afps::combat::StartFireCooldown(cooldown, weapon_cooldown);
        }
        next_shot += weapon_cooldown;
      }
    }
    CHECK(accepted == sent);
  }
}

TEST_CASE("Fire cooldown keeps spammed requests at the weapon's rate") {
  const double dt = 0.016666666;
  const double weapon_cooldown = 0.085;
  double cooldown = 0.0;
  int accepted = 0;
  const int ticks = 60 * 60;
  for (int tick = 0; tick < ticks; ++tick) {
    cooldown = std::max(0.0, cooldown - dt);
    for (int request = 0; request < 3; ++request) {
      if (afps::combat::IsFireCooldownReady(cooldown, dt)) {
        ++accepted;
        afps::combat::StartFireCooldown(cooldown, weapon_cooldown);
      }
    }
  }
  CHECK(accepted <= static_cast<int>(ticks * dt / weapon_cooldown) + 2);
}

TEST_CASE("CanStartReload needs a used magazine and no reload in progress") {
  CHECK(afps::combat::CanStartReload(29, 30, 0.0, 0.95));
  CHECK(afps::combat::CanStartReload(0, 30, 0.0, 0.95));
  CHECK_FALSE(afps::combat::CanStartReload(30, 30, 0.0, 0.95));
  CHECK_FALSE(afps::combat::CanStartReload(10, 30, 0.4, 0.95));
  CHECK_FALSE(afps::combat::CanStartReload(10, 30, 0.0, 0.0));
  // The extended magazine leaves room above a normal full one.
  CHECK(afps::combat::CanStartReload(30, 38, 0.0, 0.95));
}

TEST_CASE("ApplyAmmoPickup ends a reload when it fills the magazine") {
  int ammo = 0;
  double reload_timer = 0.8;
  afps::combat::ApplyAmmoPickup(ammo, reload_timer, 5, 30);
  CHECK(ammo == 5);
  CHECK(reload_timer == doctest::Approx(0.8));

  afps::combat::ApplyAmmoPickup(ammo, reload_timer, 0, 30);
  CHECK(ammo == 30);
  CHECK(reload_timer == 0.0);
}

TEST_CASE("SnapshotAckHistory maps an ack to the newest fully received tick") {
  afps::combat::SnapshotAckHistory acks;
  CHECK_FALSE(acks.TickForAck(5).has_value());

  // Two players per snapshot tick, with other messages using sequence numbers in between.
  acks.Record(10, 100);
  acks.Record(11, 100);
  acks.Record(15, 103);
  acks.Record(16, 103);

  CHECK_FALSE(acks.TickForAck(0).has_value());
  CHECK_FALSE(acks.TickForAck(9).has_value());
  CHECK(acks.TickForAck(11) == 100);
  CHECK(acks.TickForAck(15) == 100);
  CHECK(acks.TickForAck(16) == 103);
  CHECK(acks.TickForAck(40) == 103);
}

TEST_CASE("ResolveRewindTick follows the ack and clamps to 250 ms") {
  using afps::combat::ResolveRewindTick;
  afps::combat::SnapshotAckHistory acks;
  acks.Record(10, 100);
  acks.Record(20, 130);

  CHECK(ResolveRewindTick(&acks, 20, 136, 60) == 130);
  CHECK(ResolveRewindTick(&acks, 10, 136, 60) == 121);
  CHECK(ResolveRewindTick(&acks, 0, 136, 60) == 136);
  CHECK(ResolveRewindTick(&acks, 5, 136, 60) == 136);
  CHECK(ResolveRewindTick(nullptr, 20, 136, 60) == 136);
}

TEST_CASE("ResolveHitscan rewinds targets while the shooter stays at the current tick") {
  const afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  std::unordered_map<std::string, PoseHistory> histories;
  histories.emplace("shooter", PoseHistory(20));
  histories.emplace("target", PoseHistory(20));
  // Both strafe at sprint speed; the client last saw the target at tick 1 and fires at tick 7.
  for (int tick = 1; tick <= 7; ++tick) {
    afps::sim::PlayerState shooter_state;
    shooter_state.x = -7.5 * (tick - 7) / 60.0;
    histories["shooter"].Push(tick, shooter_state);
    afps::sim::PlayerState target_state;
    target_state.x = 7.5 * (tick - 1) / 60.0;
    target_state.y = -5.0;
    histories["target"].Push(tick, target_state);
  }

  // Aim straight at where the target was drawn, from the shooter's current position.
  CHECK_FALSE(ResolveHitscan("shooter", histories, 7, {0.0, 0.0}, config, 50.0).hit);
  CHECK_FALSE(ResolveHitscan("shooter", histories, 1, {0.0, 0.0}, config, 50.0).hit);
  const auto hit = ResolveHitscan("shooter", histories, 1, {0.0, 0.0}, config, 50.0, nullptr, 7);
  REQUIRE(hit.hit);
  CHECK(hit.position.x == doctest::Approx(0.0));
}

TEST_CASE("ResolveRewindTick follows the drawn tick only as far as the ack supports it") {
  using afps::combat::ResolveRewindTick;
  afps::combat::SnapshotAckHistory acks;
  acks.Record(10, 100);

  // Interpolating between snapshots, and briefly extrapolating past the newest one.
  CHECK(ResolveRewindTick(&acks, 10, 106, 60, 96.25) == doctest::Approx(96.25));
  CHECK(ResolveRewindTick(&acks, 10, 106, 60, 103.5) == doctest::Approx(103.5));
  // A claim outside what the client can be drawing is pulled back to the limits.
  CHECK(ResolveRewindTick(&acks, 10, 101, 60, 20.0) == doctest::Approx(91.0));
  CHECK(ResolveRewindTick(&acks, 10, 112, 60, 500.0) == doctest::Approx(106.0));
  CHECK(ResolveRewindTick(&acks, 10, 103, 60, 500.0) == doctest::Approx(103.0));
  // Never more than 250 ms in total.
  CHECK(ResolveRewindTick(&acks, 10, 112, 60, 91.0) == doctest::Approx(97.0));
  // Without a usable claim or ack nothing changes.
  CHECK(ResolveRewindTick(&acks, 10, 106, 60, -1.0) == doctest::Approx(100.0));
  CHECK(ResolveRewindTick(&acks, 10, 106, 60, std::nan("")) == doctest::Approx(100.0));
  CHECK(ResolveRewindTick(&acks, 0, 106, 60, 96.0) == doctest::Approx(106.0));
}

TEST_CASE("ResolveHitscan hits targets where they are drawn between ticks") {
  const afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  std::unordered_map<std::string, PoseHistory> histories;
  histories.emplace("shooter", PoseHistory(20));
  histories.emplace("target", PoseHistory(20));
  for (int tick = 1; tick <= 3; ++tick) {
    histories["shooter"].Push(tick, {});
    afps::sim::PlayerState target;
    target.x = 1.2 * (tick - 2);
    target.y = -10.0;
    histories["target"].Push(tick, target);
  }
  // Straight ahead passes the target at tick 2 only; halfway to tick 3 it is 0.6 m to the side.
  CHECK(ResolveHitscan("shooter", histories, 2.0, {0.0, 0.0}, config, 50.0).hit);
  CHECK(ResolveHitscan("shooter", histories, 2.4, {0.0, 0.0}, config, 50.0).hit);
  CHECK_FALSE(ResolveHitscan("shooter", histories, 2.5, {0.0, 0.0}, config, 50.0).hit);
  CHECK_FALSE(ResolveHitscan("shooter", histories, 0.9, {0.0, 0.0}, config, 50.0).hit);
}

TEST_CASE("ResolveShooterTick fires from the shooter's own recent path") {
  using afps::combat::ResolveShooterTick;
  const afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  const double eye = afps::sim::ResolveEyeHeight(config, false);
  PoseHistory history(20);
  for (int tick = 1; tick <= 10; ++tick) {
    afps::sim::PlayerState state;
    state.x = 0.1 * tick;
    history.Push(tick, state);
  }
  CHECK(ResolveShooterTick(history, {0.95, 0.0, eye}, 10, config) == doctest::Approx(9.5));
  CHECK(ResolveShooterTick(history, {0.8, 0.3, eye}, 10, config) == doctest::Approx(8.0));
  // Claims off the path, ahead of it or far behind it never leave the last few ticks of it.
  CHECK(ResolveShooterTick(history, {50.0, 0.0, eye}, 10, config) == doctest::Approx(10.0));
  CHECK(ResolveShooterTick(history, {-50.0, 0.0, eye}, 10, config) == doctest::Approx(7.0));
  CHECK(ResolveShooterTick(history, {std::nan(""), 0.0, eye}, 10, config) == doctest::Approx(10.0));

  PoseHistory still(20);
  still.Push(10, {});
  CHECK(ResolveShooterTick(still, {0.0, 0.0, eye}, 10, config) == doctest::Approx(10.0));
}

TEST_CASE("ResolveHitscan ignores an overlapping target behind the shooter") {
  const auto config = afps::sim::kDefaultSimConfig;
  std::unordered_map<std::string, afps::combat::PoseHistory> histories;
  histories["shooter"] = afps::combat::PoseHistory(4);
  histories["target"] = afps::combat::PoseHistory(4);
  afps::sim::PlayerState shooter;
  histories["shooter"].Push(1, shooter);
  afps::sim::PlayerState target;
  target.y = 0.45;
  histories["target"].Push(1, target);

  constexpr double kPi = 3.14159265358979323846;
  // Yaw 0 faces -y, away from the target.
  CHECK_FALSE(ResolveHitscan("shooter", histories, 1, {0.0, 0.0}, config, 50.0).hit);
  CHECK_FALSE(ResolveHitscan("shooter", histories, 1, {0.0, 1.0}, config, 50.0).hit);
  CHECK(ResolveHitscan("shooter", histories, 1, {kPi, 0.0}, config, 50.0).target_id == "target");
  CHECK(ResolveHitscan("shooter", histories, 1, {kPi, 1.0}, config, 50.0).target_id == "target");
}

TEST_CASE("Weapon switch lockout separates shots from different slots only") {
  afps::combat::WeaponSwitchLockout lockout;
  CHECK(afps::combat::CanFireFromSlot(lockout, 5));
  afps::combat::StartSwitchLockout(lockout, 5);
  CHECK(afps::combat::CanFireFromSlot(lockout, 5));
  CHECK_FALSE(afps::combat::CanFireFromSlot(lockout, 2));

  const double dt = 1.0 / 60.0;
  for (int tick = 1; tick <= 6; ++tick) {
    CHECK_FALSE(afps::combat::CanFireFromSlot(lockout, 2));
    afps::combat::UpdateSwitchLockout(lockout, dt);
  }
  CHECK(afps::combat::CanFireFromSlot(lockout, 2));
}

TEST_CASE("Loadout changes fill the magazine only before the first shot") {
  using afps::combat::MagazineAfterLoadoutChange;
  CHECK(MagazineAfterLoadoutChange(30, 38, false) == 38);
  CHECK(MagazineAfterLoadoutChange(38, 30, false) == 30);
  CHECK(MagazineAfterLoadoutChange(30, 38, true) == 30);
  CHECK(MagazineAfterLoadoutChange(35, 30, true) == 30);
  CHECK(MagazineAfterLoadoutChange(4, 38, true) == 4);
}

TEST_CASE("DealDamage reports the health removed") {
  auto target = afps::combat::CreateCombatState();
  auto dealt = afps::combat::DealDamage(target, nullptr, 40.0, true, 0.25);
  CHECK(dealt.applied == doctest::Approx(10.0));
  CHECK_FALSE(dealt.killed);
  dealt = afps::combat::DealDamage(target, nullptr, 120.0, false, 0.25);
  CHECK(dealt.applied == doctest::Approx(90.0));
  CHECK(dealt.killed);
}
