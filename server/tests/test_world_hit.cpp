#include "doctest.h"

#include "world_hit.h"

#include <cmath>
#include <string>
#include <unordered_map>
#include <vector>

namespace {
constexpr const char *kPrefabId = "building-type-test.glb";

afps::world::CollisionMeshRegistry MakeCollisionMeshRegistry(bool with_triangle) {
  afps::world::CollisionMeshRegistry registry;
  registry.version = 1;

  afps::world::CollisionMeshPrefab prefab;
  prefab.id = kPrefabId;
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

std::vector<afps::world::StaticMeshInstance> MakeInstances() {
  afps::world::StaticMeshInstance instance;
  instance.instance_id = 77;
  instance.prefab_id = kPrefabId;
  instance.center_x = 0.0;
  instance.center_y = 0.0;
  instance.base_z = 0.0;
  instance.yaw_quarter_turns = 0;
  instance.scale = 1.0;
  instance.first_collider_id = 42;
  instance.last_collider_id = 42;
  return {instance};
}

std::unordered_map<std::string, size_t> MakePrefabLookup() {
  return {{kPrefabId, 0}};
}

afps::sim::CollisionWorld MakeCoarseWorldCollider() {
  afps::sim::CollisionWorld world;
  afps::sim::AddAabbCollider(world, {42, 0.0, -1.0, 0.0, 3.0, 1.0, 2.0, 1, 0});
  return world;
}

afps::sim::SimConfig MakeWorldHitConfig() {
  afps::sim::SimConfig config = afps::sim::kDefaultSimConfig;
  config.arena_half_size = 0.0;
  config.obstacle_min_x = 0.0;
  config.obstacle_max_x = 0.0;
  config.obstacle_min_y = 0.0;
  config.obstacle_max_y = 0.0;
  return config;
}
} // namespace

TEST_CASE("mesh_only world raycast rejects building AABB when mesh misses") {
  const auto registry = MakeCollisionMeshRegistry(false);
  const auto instances = MakeInstances();
  const auto prefab_lookup = MakePrefabLookup();
  const auto world = MakeCoarseWorldCollider();
  const auto config = MakeWorldHitConfig();

  const afps::combat::Vec3 origin{-1.0, 0.0, 1.0};
  const afps::combat::Vec3 dir{1.0, 0.0, 0.0};
  const auto hit = afps::server::ResolveWorldRaycast(origin, dir, config, &world, instances,
                                                     registry, prefab_lookup, true, 5.0,
                                                     afps::server::WorldHitBackendMode::MeshOnly);
  CHECK_FALSE(hit.hit);
}

TEST_CASE("mesh_only world raycast returns detailed mesh hit") {
  const auto registry = MakeCollisionMeshRegistry(true);
  const auto instances = MakeInstances();
  const auto prefab_lookup = MakePrefabLookup();
  const auto world = MakeCoarseWorldCollider();
  const auto config = MakeWorldHitConfig();

  const afps::combat::Vec3 origin{-1.0, 0.0, 1.0};
  const afps::combat::Vec3 dir{1.0, 0.0, 0.0};
  const auto hit = afps::server::ResolveWorldRaycast(origin, dir, config, &world, instances,
                                                     registry, prefab_lookup, true, 5.0,
                                                     afps::server::WorldHitBackendMode::MeshOnly);
  REQUIRE(hit.hit);
  CHECK(hit.backend == afps::server::WorldHitResult::Backend::MeshBvh);
  CHECK(hit.distance == doctest::Approx(2.0));
  CHECK(hit.position.x == doctest::Approx(1.0));
  CHECK(hit.position.y == doctest::Approx(0.0));
  CHECK(hit.position.z == doctest::Approx(1.0));
  CHECK(hit.normal.x == doctest::Approx(-1.0));
  CHECK(hit.surface == SurfaceType::Metal);
  CHECK(hit.collider_id == 42);
  CHECK(hit.instance_id == 77);
  CHECK(hit.face_id == 0);
  CHECK(hit.prefab_id == kPrefabId);
}

TEST_CASE("mesh raycast hits geometry when the ray starts inside the building bounds") {
  const auto registry = MakeCollisionMeshRegistry(true);
  const auto instances = MakeInstances();
  const auto prefab_lookup = MakePrefabLookup();

  // The wall is at x = 1 and the bounds end at x = 3, so the exit is well past max_range.
  const auto hit = afps::server::ResolveDetailedWorldRaycast({0.8, 0.0, 1.0}, {1.0, 0.0, 0.0}, 0.37,
                                                             instances, registry, prefab_lookup);
  REQUIRE(hit.hit);
  CHECK(hit.distance == doctest::Approx(0.2));

  // Step a projectile-sized trace across the whole building.
  double x = -1.0;
  bool stopped = false;
  for (int i = 0; i < 20 && !stopped; ++i) {
    const auto step = afps::server::ResolveDetailedWorldRaycast(
        {x, 0.0, 1.0}, {1.0, 0.0, 0.0}, 0.37, instances, registry, prefab_lookup);
    stopped = step.hit;
    x += step.hit ? step.distance : 0.37;
  }
  CHECK(stopped);
  CHECK(x == doctest::Approx(1.0));
}

TEST_CASE("mesh_only world raycast finds the floor behind a missed building AABB") {
  const auto registry = MakeCollisionMeshRegistry(false);
  const auto instances = MakeInstances();
  const auto prefab_lookup = MakePrefabLookup();
  const auto world = MakeCoarseWorldCollider();
  auto config = MakeWorldHitConfig();
  config.arena_half_size = 30.0;

  const double inv = 1.0 / std::sqrt(2.0);
  const auto hit = afps::server::ResolveWorldRaycast(
      {-1.0, 0.0, 1.5}, {inv, 0.0, -inv}, config, &world, instances, registry, prefab_lookup, true,
      10.0, afps::server::WorldHitBackendMode::MeshOnly);
  REQUIRE(hit.hit);
  CHECK(hit.collider_id == -1);
  CHECK(hit.position.x == doctest::Approx(0.5));
  CHECK(hit.position.z == doctest::Approx(0.0));
  CHECK(hit.normal.z == doctest::Approx(1.0));
}

TEST_CASE("hybrid world raycast keeps a boundary in front of a mesh hit") {
  const auto registry = MakeCollisionMeshRegistry(true);
  auto instances = MakeInstances();
  instances[0].center_x = 6.0; // Mesh wall at x = 7, beyond the arena side at x = 5.
  const auto prefab_lookup = MakePrefabLookup();
  const auto world = MakeCoarseWorldCollider(); // Coarse box at x = 0..3 with no mesh behind it.
  auto config = MakeWorldHitConfig();
  config.arena_half_size = 5.0;

  const auto hit = afps::server::ResolveWorldRaycast(
      {-1.0, 0.0, 1.0}, {1.0, 0.0, 0.0}, config, &world, instances, registry, prefab_lookup, true,
      20.0, afps::server::WorldHitBackendMode::Hybrid);
  REQUIRE(hit.hit);
  CHECK(hit.collider_id == -1);
  CHECK(hit.distance == doctest::Approx(6.0));
}

TEST_CASE("hybrid world raycast still falls back to the building AABB when the mesh misses") {
  const auto registry = MakeCollisionMeshRegistry(false);
  const auto instances = MakeInstances();
  const auto prefab_lookup = MakePrefabLookup();
  const auto world = MakeCoarseWorldCollider();
  const auto config = MakeWorldHitConfig();

  const auto hit = afps::server::ResolveWorldRaycast(
      {-1.0, 0.0, 1.0}, {1.0, 0.0, 0.0}, config, &world, instances, registry, prefab_lookup, true,
      5.0, afps::server::WorldHitBackendMode::Hybrid);
  REQUIRE(hit.hit);
  CHECK(hit.collider_id == 42);
}
