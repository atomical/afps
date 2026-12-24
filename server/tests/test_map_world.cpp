#include "doctest.h"

#include "map_world.h"
#include "spawn_points.h"

#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <random>

TEST_CASE("GenerateMapWorld is deterministic for seed") {
  const auto config = afps::sim::kDefaultSimConfig;
  const auto a = afps::world::GenerateMapWorld(config, 1234u, 60);
  const auto b = afps::world::GenerateMapWorld(config, 1234u, 60);

  REQUIRE(a.collision_world.colliders.size() == b.collision_world.colliders.size());
  REQUIRE(a.pickups.size() == b.pickups.size());
  REQUIRE(a.building_prefab_ids == b.building_prefab_ids);
  REQUIRE(a.static_mesh_instances.size() == b.static_mesh_instances.size());

  for (size_t i = 0; i < a.collision_world.colliders.size(); ++i) {
    const auto &ca = a.collision_world.colliders[i];
    const auto &cb = b.collision_world.colliders[i];
    CHECK(ca.id == cb.id);
    CHECK(ca.min_x == doctest::Approx(cb.min_x));
    CHECK(ca.max_x == doctest::Approx(cb.max_x));
    CHECK(ca.min_y == doctest::Approx(cb.min_y));
    CHECK(ca.max_y == doctest::Approx(cb.max_y));
    CHECK(ca.min_z == doctest::Approx(cb.min_z));
    CHECK(ca.max_z == doctest::Approx(cb.max_z));
    CHECK(ca.surface_type == cb.surface_type);
  }

  for (size_t i = 0; i < a.pickups.size(); ++i) {
    const auto &pa = a.pickups[i];
    const auto &pb = b.pickups[i];
    CHECK(pa.id == pb.id);
    CHECK(pa.kind == pb.kind);
    CHECK(pa.position.x == doctest::Approx(pb.position.x));
    CHECK(pa.position.y == doctest::Approx(pb.position.y));
    CHECK(pa.position.z == doctest::Approx(pb.position.z));
    CHECK(pa.radius == doctest::Approx(pb.radius));
    CHECK(pa.respawn_ticks == pb.respawn_ticks);
  }

  for (size_t i = 0; i < a.static_mesh_instances.size(); ++i) {
    const auto &ia = a.static_mesh_instances[i];
    const auto &ib = b.static_mesh_instances[i];
    CHECK(ia.instance_id == ib.instance_id);
    CHECK(ia.prefab_id == ib.prefab_id);
    CHECK(ia.center_x == doctest::Approx(ib.center_x));
    CHECK(ia.center_y == doctest::Approx(ib.center_y));
    CHECK(ia.base_z == doctest::Approx(ib.base_z));
    CHECK(ia.yaw_quarter_turns == ib.yaw_quarter_turns);
    CHECK(ia.scale == doctest::Approx(ib.scale));
    CHECK(ia.first_collider_id == ib.first_collider_id);
    CHECK(ia.last_collider_id == ib.last_collider_id);
    // Cones and the like stop shots but not players.
    if (ia.first_collider_id != 0) {
      CHECK(ia.first_collider_id > 0);
      CHECK(ia.last_collider_id >= ia.first_collider_id);
    }
  }
}

TEST_CASE("GenerateMapWorld varies with seed and includes pickups") {
  const auto config = afps::sim::kDefaultSimConfig;
  const auto a = afps::world::GenerateMapWorld(config, 111u, 60);
  const auto b = afps::world::GenerateMapWorld(config, 222u, 60);

  CHECK(a.collision_world.colliders.size() > 0);
  CHECK(b.collision_world.colliders.size() > 0);
  CHECK(a.pickups.size() >= 6);
  CHECK(b.pickups.size() >= 6);
  CHECK_FALSE(a.building_prefab_ids.empty());
  CHECK_FALSE(b.building_prefab_ids.empty());
  CHECK_FALSE(a.static_mesh_instances.empty());
  CHECK_FALSE(b.static_mesh_instances.empty());

  const auto different = a.collision_world.colliders.size() != b.collision_world.colliders.size() ||
                         (!a.collision_world.colliders.empty() && !b.collision_world.colliders.empty() &&
                          (a.collision_world.colliders.front().min_x != b.collision_world.colliders.front().min_x ||
                           a.collision_world.colliders.front().min_y != b.collision_world.colliders.front().min_y));
  CHECK(different);

  const auto health_count = std::count_if(a.pickups.begin(), a.pickups.end(), [](const afps::world::PickupSpawn &pickup) {
    return pickup.kind == afps::world::PickupKind::Health;
  });
  const auto weapon_count = std::count_if(a.pickups.begin(), a.pickups.end(), [](const afps::world::PickupSpawn &pickup) {
    return pickup.kind == afps::world::PickupKind::Weapon;
  });
  CHECK(health_count >= 4);
  CHECK(weapon_count >= 2);
  for (const auto &pickup : a.pickups) {
    CHECK(pickup.respawn_ticks > 0);
  }

  for (const auto &collider : a.collision_world.colliders) {
    const double width = collider.max_x - collider.min_x;
    const double depth = collider.max_y - collider.min_y;
    // Everything stays inside its 6 m cell.
    CHECK(width < 6.0);
    CHECK(depth < 6.0);
  }
}

TEST_CASE("GenerateMapWorld never stacks two pickups on the same spot") {
  const auto config = afps::sim::kDefaultSimConfig;
  for (uint32_t seed = 0; seed < 40; ++seed) {
    const auto map = afps::world::GenerateMapWorld(config, seed, 60);
    for (size_t i = 0; i < map.pickups.size(); ++i) {
      for (size_t j = i + 1; j < map.pickups.size(); ++j) {
        const double dx = map.pickups[i].position.x - map.pickups[j].position.x;
        const double dy = map.pickups[i].position.y - map.pickups[j].position.y;
        CHECK(dx * dx + dy * dy > 1.0);
      }
    }
    REQUIRE(map.pickups.size() == 6);
    CHECK(map.pickups[4].kind == afps::world::PickupKind::Weapon);
    CHECK(map.pickups[5].kind == afps::world::PickupKind::Weapon);
  }
}

TEST_CASE("Default maps can be walked everywhere, up to every pickup") {
  const auto config = afps::sim::kDefaultSimConfig;
  for (uint32_t seed = 0; seed < 60; ++seed) {
    CAPTURE(seed);
    const auto map = afps::world::GenerateMapWorld(config, seed, 60);
    const afps::spawn::WalkableArea area(map.collision_world, config);
    CHECK(area.isolated_count() == 0);
    CHECK(area.spawn_points().size() > 3000);
    for (const auto &pickup : map.pickups) {
      CHECK(afps::spawn::IsWalkable(map.collision_world, config, pickup.position.x,
                                    pickup.position.y));
      CHECK(area.IsReachable(pickup.position.x, pickup.position.y));
    }
  }
}

TEST_CASE("Default maps break up lines of sight") {
  const auto config = afps::sim::kDefaultSimConfig;
  std::mt19937 rng(1);
  int visible = 0;
  int total = 0;
  for (uint32_t seed = 0; seed < 20; ++seed) {
    const auto map = afps::world::GenerateMapWorld(config, seed, 60);
    const afps::spawn::WalkableArea area(map.collision_world, config);
    const auto &points = area.points();
    for (int i = 0; i < 200; ++i, ++total) {
      afps::sim::PlayerState viewer;
      const auto &from = points[rng() % points.size()];
      viewer.x = from.x;
      viewer.y = from.y;
      visible += afps::spawn::IsVisibleTo(map.collision_world, config, viewer,
                                          points[rng() % points.size()]);
    }
  }
  CHECK(visible < total * 0.35);
  CHECK(visible > total * 0.12); // still open enough to fight in
}

TEST_CASE("Players moving wildly never end up inside or beyond cover") {
  const auto config = afps::sim::kDefaultSimConfig;
  std::mt19937 rng(7);
  for (uint32_t seed = 0; seed < 12; ++seed) {
    const auto map = afps::world::GenerateMapWorld(config, seed, 60);
    const auto &world = map.collision_world;
    const afps::spawn::WalkableArea area(world, config);
    const auto start = afps::spawn::ChooseSpawn(area, world, config, {}, rng);
    afps::sim::PlayerState state;
    state.x = start.x;
    state.y = start.y;
    afps::sim::SimInput input{};
    int embedded = 0;
    int passed_through = 0;
    for (int tick = 0; tick < 1500; ++tick) {
      if (tick % 20 == 0) {
        const double angle = static_cast<double>(rng() % 360) / 57.3;
        input.move_x = std::cos(angle);
        input.move_y = std::sin(angle);
        input.view_yaw = angle;
        input.view_pitch = -static_cast<double>(rng() % 100) / 120.0;
        input.sprint = rng() % 2 == 0;
        input.crouch = rng() % 5 == 0;
        input.grapple = rng() % 3 == 0;
      }
      input.jump = rng() % 20 == 0;
      input.dash = rng() % 25 == 0;
      const auto before = state;
      afps::sim::StepPlayer(state, input, config, 1.0 / 60.0, &world);
      const double height = afps::sim::ResolveCollisionPlayerHeight(config, &state) - 1e-6;
      embedded += !afps::sim::CanOccupyHeight(state, config, &world, height);
      for (const auto &box : world.colliders) {
        if (box.min_z >= std::min(before.z, state.z) || box.max_z <= std::max(before.z, state.z)) {
          continue;
        }
        afps::sim::CollisionWorld one;
        one.colliders = {box};
        const double z = std::max(before.z, state.z);
        passed_through +=
            afps::spawn::IsLineBlocked(one, {before.x, before.y, z}, {state.x, state.y, z});
      }
    }
    CAPTURE(seed);
    CHECK(embedded == 0);
    CHECK(passed_through == 0);
  }
}

TEST_CASE("GenerateMapWorld static mode loads colliders from manifest") {
  const auto config = afps::sim::kDefaultSimConfig;
  const std::filesystem::path test_file = __FILE__;
  const std::filesystem::path root = test_file.parent_path().parent_path().parent_path();
  const std::filesystem::path manifest =
      root / "client/public/assets/environments/cc0/kenney_city_kit_suburban_20/map.json";
  afps::world::MapWorldOptions options;
  options.mode = afps::world::MapWorldMode::Static;
  options.static_manifest_path = manifest.string();

  const auto generated = afps::world::GenerateMapWorld(config, 0u, 60, options);
  CHECK(generated.collision_world.colliders.size() > 0);
  CHECK(generated.pickups.size() >= 6);
  CHECK_FALSE(generated.building_prefab_ids.empty());
  CHECK_FALSE(generated.static_mesh_instances.empty());
}

TEST_CASE("GenerateMapWorld static mode keeps an empty map empty") {
  const auto path = std::filesystem::temp_directory_path() / "afps_empty_map_test.json";
  std::ofstream(path) << R"({"version":1,"placements":[]})";
  afps::world::MapWorldOptions options;
  options.mode = afps::world::MapWorldMode::Static;
  options.static_manifest_path = path.string();

  const auto generated = afps::world::GenerateMapWorld(afps::sim::kDefaultSimConfig, 7u, 60, options);
  std::filesystem::remove(path);
  CHECK(generated.collision_world.colliders.empty());
  CHECK(generated.static_mesh_instances.empty());
  CHECK(generated.pickups.size() == 6);
}
