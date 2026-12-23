#include "doctest.h"

#include "spawn_points.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <set>
#include <utility>

namespace {
using afps::spawn::ChooseSpawn;
using afps::spawn::Point;
using afps::spawn::Situation;
using afps::spawn::WalkableArea;

const auto &kConfig = afps::sim::kDefaultSimConfig;

void AddBox(afps::sim::CollisionWorld &world, double min_x, double max_x, double min_y,
            double max_y, double max_z = 3.0) {
  const int id = static_cast<int>(world.colliders.size()) + 1;
  afps::sim::AddAabbCollider(world, {id, min_x, min_y, 0.0, max_x, max_y, max_z, 0, 0});
}

// A wall right across the middle, with a way round at both ends.
afps::sim::CollisionWorld WalledWorld() {
  afps::sim::CollisionWorld world;
  AddBox(world, -26.0, 26.0, -0.2, 0.2);
  return world;
}

afps::sim::PlayerState PlayerAt(double x, double y) {
  afps::sim::PlayerState state;
  state.x = x;
  state.y = y;
  return state;
}
} // namespace

TEST_CASE("IsWalkable rejects solid things, the arena edge and too little room") {
  const auto world = WalledWorld();
  CHECK(afps::spawn::IsWalkable(world, kConfig, 0.0, 5.0));
  CHECK_FALSE(afps::spawn::IsWalkable(world, kConfig, 0.0, 0.0));
  CHECK_FALSE(afps::spawn::IsWalkable(world, kConfig, 0.0, 0.6));
  CHECK(afps::spawn::IsWalkable(world, kConfig, 0.0, 0.8));
  CHECK_FALSE(afps::spawn::IsWalkable(world, kConfig, 0.0, 0.8, 0.5));
  CHECK_FALSE(afps::spawn::IsWalkable(world, kConfig, 29.8, 5.0));

  // Something overhead does not get in the way.
  afps::sim::CollisionWorld bridge;
  afps::sim::AddAabbCollider(bridge, {1, -5.0, -5.0, 2.9, 5.0, 5.0, 3.2, 0, 0});
  CHECK(afps::spawn::IsWalkable(bridge, kConfig, 0.0, 0.0));
}

TEST_CASE("WalkableArea leaves out sealed pockets") {
  afps::sim::CollisionWorld world;
  AddBox(world, -3.2, -3.0, -3.0, 3.0);
  AddBox(world, 3.0, 3.2, -3.0, 3.0);
  AddBox(world, -3.2, 3.2, -3.2, -3.0);
  AddBox(world, -3.2, 3.2, 3.0, 3.2);
  const WalkableArea sealed(world, kConfig);
  CHECK(afps::spawn::IsWalkable(world, kConfig, 0.0, 0.0));
  CHECK_FALSE(sealed.IsReachable(0.0, 0.0));
  CHECK(sealed.IsReachable(10.0, 10.0));
  CHECK(sealed.isolated_count() > 0);
  CHECK_FALSE(sealed.IsReachable(1000.0, 0.0));
  CHECK_FALSE(sealed.IsReachable(std::numeric_limits<double>::quiet_NaN(), 0.0));

  world.colliders.pop_back();
  CHECK(WalkableArea(world, kConfig).IsReachable(0.0, 0.0));
}

TEST_CASE("ChooseSpawn stays out of sight and away from enemies") {
  const auto world = WalledWorld();
  const WalkableArea area(world, kConfig);
  Situation situation;
  situation.enemies = {PlayerAt(-4.0, 6.0), PlayerAt(3.0, 12.0)};
  std::mt19937 rng(3);
  for (int i = 0; i < 200; ++i) {
    const Point spot = ChooseSpawn(area, world, kConfig, situation, rng);
    CHECK(afps::spawn::IsWalkable(world, kConfig, spot.x, spot.y));
    for (const auto &enemy : situation.enemies) {
      CHECK_FALSE(afps::spawn::IsVisibleTo(world, kConfig, enemy, spot));
      CHECK(std::hypot(enemy.x - spot.x, enemy.y - spot.y) > 10.0);
    }
  }
}

TEST_CASE("A crouching player only sees over what is lower than their eyes") {
  afps::sim::CollisionWorld world;
  AddBox(world, -5.0, 5.0, -0.2, 0.2, 1.65);
  auto enemy = PlayerAt(0.0, 1.0);
  CHECK_FALSE(afps::spawn::IsVisibleTo(world, kConfig, enemy, {0.0, -1.0}));
  enemy.z = 2.0;
  CHECK(afps::spawn::IsVisibleTo(world, kConfig, enemy, {0.0, -3.0}));
}

TEST_CASE("ChooseSpawn avoids recent deaths until they are forgotten") {
  const afps::sim::CollisionWorld world;
  Situation situation;
  const Point here{5.0, 5.0};
  const double calm = afps::spawn::ScoreSpawn(world, kConfig, situation, here);
  situation.deaths = {{{6.0, 5.0}, 0.5}};
  const double fresh = afps::spawn::ScoreSpawn(world, kConfig, situation, here);
  CHECK(fresh < calm - 10.0);
  CHECK(afps::spawn::ScoreSpawn(world, kConfig, situation, {25.0, 5.0}) == calm);
  situation.deaths[0].age_seconds = afps::spawn::kDeathMemorySeconds / 2.0;
  const double older = afps::spawn::ScoreSpawn(world, kConfig, situation, here);
  CHECK(older > fresh);
  CHECK(older < calm);
  situation.deaths[0].age_seconds = afps::spawn::kDeathMemorySeconds + 1.0;
  CHECK(afps::spawn::ScoreSpawn(world, kConfig, situation, here) == calm);

  const WalkableArea area(world, kConfig);
  situation.deaths[0].age_seconds = 0.0;
  std::mt19937 rng(4);
  for (int i = 0; i < 200; ++i) {
    const Point spot = ChooseSpawn(area, world, kConfig, situation, rng);
    CHECK(std::hypot(spot.x - 6.0, spot.y - 5.0) > 6.0);
  }
}

TEST_CASE("ChooseSpawn repeats with the same rng and varies otherwise") {
  const auto world = WalledWorld();
  const WalkableArea area(world, kConfig);
  Situation situation;
  situation.enemies = {PlayerAt(0.0, 10.0)};
  std::mt19937 first(11);
  std::mt19937 second(11);
  std::set<std::pair<double, double>> spots;
  for (int i = 0; i < 100; ++i) {
    const Point a = ChooseSpawn(area, world, kConfig, situation, first);
    const Point b = ChooseSpawn(area, world, kConfig, situation, second);
    CHECK(a.x == b.x);
    CHECK(a.y == b.y);
    spots.insert({a.x, a.y});
  }
  CHECK(spots.size() > 60);
}

TEST_CASE("ChooseSpawn finds somewhere on the first join and in hopeless situations") {
  const afps::sim::CollisionWorld open;
  const WalkableArea area(open, kConfig);
  std::mt19937 rng(5);
  double reach = 0.0;
  for (int i = 0; i < 100; ++i) {
    const Point spot = ChooseSpawn(area, open, kConfig, {}, rng);
    CHECK(afps::spawn::IsWalkable(open, kConfig, spot.x, spot.y));
    reach = std::max(reach, std::hypot(spot.x, spot.y));
  }
  CHECK(reach > 20.0);

  // Everyone can see everywhere.
  Situation crowd;
  for (int i = 0; i < 30; ++i) {
    crowd.enemies.push_back(PlayerAt(-27.0 + 1.8 * i, (i % 5) * 10.0 - 20.0));
  }
  crowd.enemies.push_back(PlayerAt(std::numeric_limits<double>::quiet_NaN(), 0.0));
  const Point spot = ChooseSpawn(area, open, kConfig, crowd, rng);
  CHECK(afps::spawn::IsWalkable(open, kConfig, spot.x, spot.y));

  // A map without any free space.
  afps::sim::CollisionWorld full;
  AddBox(full, -40.0, 40.0, -40.0, 40.0);
  const Point centre = ChooseSpawn(WalkableArea(full, kConfig), full, kConfig, {}, rng);
  CHECK(centre.x == 0.0);
  CHECK(centre.y == 0.0);
}
