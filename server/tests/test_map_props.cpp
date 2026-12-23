#include "doctest.h"

#include "map_props.h"
#include "map_world.h"
#include "world_collision_mesh.h"
#include "world_hit.h"

#include <cmath>
#include <filesystem>
#include <string>
#include <unordered_map>

namespace {
const afps::world::CollisionMeshRegistry &ShippedRegistry() {
  static const afps::world::CollisionMeshRegistry registry = [] {
    const auto root = std::filesystem::path(__FILE__).parent_path().parent_path().parent_path();
    afps::world::CollisionMeshRegistry loaded;
    std::string error;
    REQUIRE_MESSAGE(afps::world::LoadCollisionMeshRegistry(
                        (root / "shared/data/collision_meshes_v1.json").string(), loaded, error),
                    error);
    return loaded;
  }();
  return registry;
}
} // namespace

TEST_CASE("Every solid prop has a mesh that stops shots") {
  const auto &registry = ShippedRegistry();
  const auto files = afps::world::ListSolidPropFiles();
  REQUIRE(files.size() >= 19);
  CHECK(afps::world::FindMissingCollisionMeshPrefabs(registry, files).empty());
  for (const auto &prefab : registry.prefabs) {
    CHECK(prefab.has_explicit_triangles);
  }
}

TEST_CASE("Shots stop at the cover that players see and bump into") {
  const auto &registry = ShippedRegistry();
  std::unordered_map<std::string, size_t> lookup;
  for (size_t i = 0; i < registry.prefabs.size(); ++i) {
    lookup[registry.prefabs[i].id] = i;
  }
  const auto map = afps::world::GenerateMapWorld(afps::sim::kDefaultSimConfig, 7u, 60);
  int checked = 0;
  for (const auto &instance : map.static_mesh_instances) {
    const auto *profile = afps::world::FindPropProfile(instance.prefab_id);
    if (!profile || instance.first_collider_id <= 0) {
      continue;
    }
    CAPTURE(instance.prefab_id);
    CAPTURE(instance.center_x);
    CAPTURE(instance.center_y);
    const auto &box =
        map.collision_world.colliders.at(static_cast<size_t>(instance.first_collider_id - 1));
    REQUIRE(box.id == instance.first_collider_id);
    // Straight at the thin side of the lowest box, aimed off centre to miss gaps between planks.
    const bool thin_x = box.max_x - box.min_x < box.max_y - box.min_y;
    const double z = box.min_z + (box.max_z - box.min_z) * 0.3;
    const double x = (box.min_x + box.max_x) / 2.0;
    const double y = (box.min_y + box.max_y) / 2.0;
    const afps::combat::Vec3 origin{thin_x ? box.min_x - 0.5 : x, thin_x ? y : box.min_y - 0.5, z};
    const afps::combat::Vec3 direction{thin_x ? 1.0 : 0.0, thin_x ? 0.0 : 1.0, 0.0};
    const auto hit = afps::server::ResolveWorldRaycast(
        origin, direction, afps::sim::kDefaultSimConfig, &map.collision_world,
        map.static_mesh_instances, registry, lookup, true, 3.0,
        afps::server::WorldHitBackendMode::MeshOnly);
    REQUIRE(hit.hit);
    CHECK(hit.instance_id == instance.instance_id);
    CHECK(std::abs(hit.distance - 0.5) < 0.2);
    ++checked;
  }
  CHECK(checked > 40);
}

TEST_CASE("Prop colliders follow placement, quarter turns and scale") {
  afps::sim::CollisionWorld world;
  int next_id = 5;
  // Two side fences at x = -0.6 and 0.6, off centre along y.
  afps::world::AppendPropColliders(world, {"fence-low.glb", 10.0, 20.0, 1.0, 1, 2.0}, next_id);
  REQUIRE(world.colliders.size() == 2);
  CHECK(next_id == 7);
  const auto &first = world.colliders[0];
  CHECK(first.id == 5);
  CHECK(first.min_x == doctest::Approx(10.0 - 0.4375 * 2.0));
  CHECK(first.max_x == doctest::Approx(10.0 + 0.4 * 2.0));
  CHECK(first.min_y == doctest::Approx(20.0 + 0.58 * 2.0));
  CHECK(first.max_y == doctest::Approx(20.0 + 0.62 * 2.0));
  CHECK(first.min_z == doctest::Approx(1.0));
  CHECK(first.max_z == doctest::Approx(1.32));

  CHECK(afps::world::FindPropProfile("roads/road-straight.glb") == nullptr);
  afps::world::AppendPropColliders(world, {"roads/construction-cone.glb"}, next_id);
  CHECK(world.colliders.size() == 2);
}
