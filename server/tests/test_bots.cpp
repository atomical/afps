#include "doctest.h"

#include "bots.h"
#include "map_world.h"

#include <cmath>
#include <map>
#include <set>
#include <string>
#include <vector>

namespace {
using afps::bots::Bots;
using afps::bots::Config;
using afps::bots::Difficulty;
using afps::bots::NavGrid;
using afps::bots::PathPlanner;
using afps::bots::Point;
using afps::bots::Scene;
using afps::bots::Score;

constexpr int kTickRate = 60;
const auto &kSim = afps::sim::kDefaultSimConfig;

void AddBox(afps::sim::CollisionWorld &world, double min_x, double max_x, double min_y,
            double max_y, double max_z = 3.0) {
  const int id = static_cast<int>(world.colliders.size()) + 1;
  afps::sim::AddAabbCollider(world, {id, min_x, min_y, 0.0, max_x, max_y, max_z, 0, 0});
}

Score NoScore(const std::string &) {
  return {};
}

// A few bots and motionless dummies in a world of boxes. Nobody gets hurt unless a test says so.
struct Arena {
  Arena(const afps::sim::CollisionWorld &boxes, int count, uint32_t seed,
        Difficulty difficulty = Difficulty::Normal)
      : world(boxes), area(world, kSim), weapons(afps::weapons::BuildDefaultWeaponConfig()),
        bots(MakeConfig(count, seed, difficulty), world, kSim, area, weapons, kTickRate) {
    bots.Fill(0, 0, NoScore);
    for (const auto &bot : bots.bots()) {
      scene.fighters.push_back({bot.id, {}, true, 100.0});
    }
    scene.gun = [this](const std::string &, int) { return gun; };
    gun = {30, 30, true, false};
  }
  static Config MakeConfig(int count, uint32_t seed, Difficulty difficulty) {
    Config config;
    config.fill = count;
    config.seed = seed;
    config.difficulty = difficulty;
    config.play_alone = true;
    return config;
  }

  void AddDummy(double x, double y) {
    afps::bots::Fighter dummy{"dummy", {}, true, 100.0};
    dummy.state.x = x;
    dummy.state.y = y;
    scene.fighters.push_back(dummy);
  }
  afps::bots::Fighter &fighter(size_t index) { return scene.fighters[index]; }

  std::vector<afps::bots::Command> Step(bool move = true) {
    scene.tick += 1;
    auto commands = bots.Think(scene);
    scene.gunshots.clear();
    for (const auto &command : commands) {
      last[command.id] = command.input;
      for (auto &fighter : scene.fighters) {
        if (fighter.id == command.id && move && fighter.alive) {
          const auto &input = command.input;
          afps::sim::StepPlayer(fighter.state,
                                afps::sim::MakeInput(input.move_x, input.move_y, input.sprint,
                                                     input.jump, input.dash, false, false, false,
                                                     input.view_yaw, input.view_pitch,
                                                     input.crouch),
                                kSim, 1.0 / kTickRate, &world);
        }
      }
    }
    return commands;
  }
  // Ticks until the first shot, or -1.
  int TicksToFire(int limit, bool move = false) {
    for (int i = 1; i <= limit; ++i) {
      for (const auto &command : Step(move)) {
        if (command.fire) {
          return i;
        }
      }
    }
    return -1;
  }

  afps::sim::CollisionWorld world;
  afps::spawn::WalkableArea area;
  afps::weapons::WeaponConfig weapons;
  Bots bots;
  Scene scene;
  afps::bots::Gun gun;
  std::map<std::string, InputCmd> last;
};

} // namespace

TEST_CASE("PathPlanner walks around walls, a few steps per tick") {
  afps::sim::CollisionWorld world;
  AddBox(world, -26.0, 26.0, -0.2, 0.2);
  const afps::spawn::WalkableArea area(world, kSim);
  const NavGrid grid(world, kSim, area);
  PathPlanner planner(grid);
  planner.Request(1, {0.0, 5.0}, {0.0, -5.0});
  planner.Request(2, {0.0, 5.0}, {3.0, 5.0});
  planner.Step(100);
  CHECK(planner.IsPending(1));
  CHECK_FALSE(planner.Take(1));
  planner.Step(100000);
  const auto path = planner.Take(1);
  REQUIRE(path);
  REQUIRE(path->size() >= 3);
  CHECK(std::hypot(path->back().x, path->back().y + 5.0) < 0.5);
  double length = 0.0;
  for (size_t i = 1; i < path->size(); ++i) {
    const auto &a = (*path)[i - 1];
    const auto &b = (*path)[i];
    length += std::hypot(b.x - a.x, b.y - a.y);
    CHECK_FALSE(afps::spawn::IsLineBlocked(world, {a.x, a.y, 1.0}, {b.x, b.y, 1.0}));
  }
  CHECK(length > 52.0);
  CHECK(length < 62.0);
  CHECK_FALSE(planner.IsPending(1));
  REQUIRE(planner.Take(2));

  planner.Request(3, {0.0, 5.0}, {1000.0, 0.0});
  planner.Step(10);
  const auto nowhere = planner.Take(3);
  REQUIRE(nowhere);
  CHECK(nowhere->empty());
}

TEST_CASE("Every part of the generated maps can be walked to") {
  for (uint32_t seed = 0; seed < 12; ++seed) {
    const auto world = afps::world::GenerateMapWorld(kSim, seed, kTickRate).collision_world;
    const afps::spawn::WalkableArea area(world, kSim);
    const NavGrid grid(world, kSim, area);
    PathPlanner planner(grid);
    std::mt19937 rng(seed + 1);
    for (int i = 0; i < 25; ++i) {
      const Point from = grid.PointAt(grid.RandomCell(rng));
      const Point to = grid.PointAt(grid.RandomCell(rng));
      planner.Request(i, from, to);
      planner.Step(1000000);
      const auto path = planner.Take(i);
      REQUIRE(path);
      REQUIRE_FALSE(path->empty());
      CHECK(std::hypot(path->back().x - to.x, path->back().y - to.y) < 1e-9);
    }
  }
}

TEST_CASE("Bots act on an enemy only after their reaction time, and harder bots sooner") {
  double average[3] = {};
  const Difficulty difficulties[] = {Difficulty::Easy, Difficulty::Normal, Difficulty::Hard};
  for (int d = 0; d < 3; ++d) {
    const double fastest = afps::bots::SkillFor(difficulties[d]).reaction_min * kTickRate;
    for (uint32_t seed = 1; seed <= 40; ++seed) {
      // Far enough to the side that turning towards it shows.
      Arena arena({}, 1, seed, difficulties[d]);
      arena.fighter(0).state.y = 10.0;
      arena.AddDummy(5.0, 2.0);
      const double wanted = std::atan2(5.0, 8.0);
      int in_view_since = 0;
      int last_in_view = -1000;
      double view = 0.0;
      int noticed = -1;
      int fired = -1;
      for (int i = 1; i <= 1200 && fired < 0; ++i) {
        if (std::abs(afps::sim::WrapAngle(view - wanted)) <= afps::bots::kHalfFieldOfView) {
          in_view_since = i - last_in_view > kTickRate / 4 ? i : in_view_since;
          last_in_view = i;
        }
        const auto commands = arena.Step(false);
        REQUIRE(commands.size() == 1);
        view = commands[0].input.view_yaw;
        if (noticed < 0 && !arena.bots.TargetOf(commands[0].id).empty()) {
          noticed = i - in_view_since;
        }
        if (commands[0].fire) {
          fired = i;
          CHECK(std::abs(afps::sim::WrapAngle(commands[0].input.view_yaw - wanted)) < 0.6);
        }
      }
      REQUIRE(fired > 0);
      CHECK(noticed >= fastest);
      CHECK(fired - in_view_since > fastest);
      average[d] += noticed / 40.0;
    }
  }
  CHECK(average[0] > average[1] * 1.2);
  CHECK(average[1] > average[2] * 1.2);
}

TEST_CASE("Bots do not know about enemies they cannot see or hear") {
  for (uint32_t seed = 1; seed <= 20; ++seed) {
    afps::sim::CollisionWorld world;
    AddBox(world, -28.0, 28.0, -0.5, 0.5);
    AddBox(world, -29.5, -28.0, -0.5, 0.5);
    AddBox(world, 28.0, 29.5, -0.5, 0.5);
    Arena arena(world, 1, seed, Difficulty::Hard);
    arena.fighter(0).state.y = 8.0;
    arena.AddDummy(0.0, -4.0);
    for (int i = 0; i < 20 * kTickRate; ++i) {
      for (const auto &command : arena.Step()) {
        REQUIRE_FALSE(command.fire);
        REQUIRE(arena.bots.TargetOf(command.id).empty());
      }
    }
  }
}

TEST_CASE("Bots do not see what is behind them") {
  Arena arena({}, 1, 3);
  arena.fighter(0).state.y = 10.0; // starts out facing the middle, which is yaw 0
  arena.AddDummy(0.0, 20.0);
  // Shorter than it takes to look around.
  for (int i = 0; i < kTickRate; ++i) {
    const auto commands = arena.Step(false);
    if (std::abs(commands[0].input.view_yaw) > 1.5) {
      break;
    }
    CHECK(arena.bots.TargetOf(commands[0].id).empty());
  }
}

TEST_CASE("Bots stop shooting at someone who has gone behind a wall") {
  for (uint32_t seed = 1; seed <= 20; ++seed) {
    afps::sim::CollisionWorld world;
    AddBox(world, 5.0, 16.0, -3.0, -2.0);
    Arena arena(world, 1, seed, Difficulty::Hard);
    arena.fighter(0).state.y = 10.0;
    arena.AddDummy(0.0, 0.0);
    REQUIRE(arena.TicksToFire(1200) > 0);
    arena.fighter(1).state.x = 13.0;
    arena.fighter(1).state.y = -8.0;
    // They look at their target every three ticks.
    for (int i = 0; i < 4 * kTickRate; ++i) {
      const auto commands = arena.Step(false);
      if (i >= 3) {
        CHECK_FALSE(commands[0].fire);
      }
    }
  }
}

TEST_CASE("Bots turn towards nearby gunfire but do not shoot at a noise") {
  const int fastest =
      static_cast<int>(afps::bots::SkillFor(Difficulty::Normal).reaction_min * kTickRate);
  int turned = 0;
  for (const double shot_y : {22.0, -28.0}) {
    int faced = 0;
    for (uint32_t seed = 1; seed <= 30; ++seed) {
      // Behind the bot's back and out of sight: 12 m away, or 38 m, which is too far to hear.
      afps::sim::CollisionWorld world;
      AddBox(world, -8.0, 8.0, 14.0, 15.0);
      AddBox(world, -8.0, 8.0, -15.0, -14.0);
      Arena arena(world, 1, seed);
      arena.fighter(0).state.y = 10.0;
      arena.fighter(0).state.x = 0.0;
      arena.AddDummy(0.0, shot_y);
      arena.Step(false);
      if (shot_y > 0.0) {
        arena.scene.gunshots.push_back({"dummy", {0.0, shot_y}, false});
      } else {
        arena.scene.gunshots.push_back({"dummy", {0.0, 48.0}, false});
      }
      for (int i = 0; i < 2 * kTickRate; ++i) {
        const auto commands = arena.Step(false);
        CHECK_FALSE(commands[0].fire);
        if (std::abs(commands[0].input.view_yaw) > 2.6) {
          CHECK(i >= fastest);
          faced += 1;
          break;
        }
      }
    }
    if (shot_y > 0.0) {
      turned = faced;
    } else {
      CHECK(faced * 2 < turned);
    }
  }
  CHECK(turned > 15);
}

TEST_CASE("Hurt bots look for cover") {
  int hidden[2] = {};
  for (const int hurt : {0, 1}) {
    for (uint32_t seed = 1; seed <= 40; ++seed) {
      afps::sim::CollisionWorld world;
      AddBox(world, 3.0, 6.0, 8.0, 9.0);
      AddBox(world, -6.0, -3.0, 8.0, 9.0);
      Arena arena(world, 1, seed);
      arena.fighter(0).state.y = 9.0;
      arena.AddDummy(0.0, -2.0);
      arena.fighter(0).health = hurt ? 25.0 : 100.0;
      for (int i = 0; i < 5 * kTickRate; ++i) {
        arena.Step();
        if (!afps::bots::FindVisiblePart(arena.world, kSim, arena.fighter(1).state,
                                         arena.fighter(0).state)) {
          hidden[hurt] += 1;
        }
      }
    }
  }
  MESSAGE("ticks out of sight: hurt ", hidden[1], ", healthy ", hidden[0]);
  CHECK(hidden[1] > hidden[0] * 2);
}

TEST_CASE("Bots reload a half empty magazine once things are quiet") {
  Arena arena({}, 1, 5);
  arena.gun.ammo = 10;
  int presses = 0;
  for (int i = 0; i < 3 * kTickRate && presses == 0; ++i) {
    presses += arena.Step()[0].input.reload ? 1 : 0;
  }
  CHECK(presses == 1);
  CHECK_FALSE(arena.Step()[0].input.reload); // a press, not a held key
  arena.gun = {30, 30, true, false};
  for (int i = 0; i < 3 * kTickRate; ++i) {
    CHECK_FALSE(arena.Step()[0].input.reload);
  }
}

TEST_CASE("Bots hold their fire while weapons are off") {
  Arena arena({}, 1, 9);
  arena.fighter(0).state.y = 10.0;
  arena.AddDummy(0.0, 0.0);
  arena.scene.can_fire = false;
  CHECK(arena.TicksToFire(5 * kTickRate) == -1);
  arena.scene.can_fire = true;
  CHECK(arena.TicksToFire(5 * kTickRate) > 0);
}

TEST_CASE("The same seed makes the same bots") {
  const auto world = afps::world::GenerateMapWorld(kSim, 4, kTickRate).collision_world;
  const auto play = [&](uint32_t seed) {
    Arena arena(world, 6, seed);
    std::vector<double> trace;
    for (size_t i = 0; i < 6; ++i) {
      const auto &points = arena.area.spawn_points();
      const auto &point = points[i * 131 % points.size()];
      arena.fighter(i).state.x = point.x;
      arena.fighter(i).state.y = point.y;
    }
    for (int i = 0; i < 20 * kTickRate; ++i) {
      for (const auto &command : arena.Step()) {
        trace.insert(trace.end(), {command.input.move_x, command.input.move_y,
                                   command.input.view_yaw, command.input.view_pitch,
                                   command.fire ? 1.0 : 0.0});
      }
    }
    return trace;
  };
  const auto first = play(11);
  CHECK(first == play(11));
  CHECK(first != play(12));
}

TEST_CASE("Bots fill the seats people leave free") {
  const afps::sim::CollisionWorld world;
  const afps::spawn::WalkableArea area(world, kSim);
  const auto weapons = afps::weapons::BuildDefaultWeaponConfig();
  Config config;
  config.fill = 4;
  config.seed = 1;
  config.characters = {"punk", "king"};
  Bots bots(config, world, kSim, area, weapons, kTickRate);
  int tick = 0;
  const auto wait = [&](double seconds, int people, const auto &score) {
    for (const int end = tick + static_cast<int>(seconds * kTickRate); tick < end;) {
      bots.Fill(++tick, people, score);
    }
  };
  std::map<std::string, Score> scores;
  const auto score = [&](const std::string &id) { return scores[id]; };

  // Nobody there: nothing to simulate.
  wait(60.0, 0, score);
  CHECK(bots.bots().empty());

  // The first person has company at once.
  bots.Fill(++tick, 1, score);
  REQUIRE(bots.bots().size() == 3);
  std::set<std::string> names;
  std::set<std::string> ids;
  for (const auto &bot : bots.bots()) {
    names.insert(bot.name);
    ids.insert(bot.id);
    CHECK(bot.id.rfind(afps::bots::kIdPrefix, 0) == 0);
    CHECK(bot.name.find("(bot)") != std::string::npos);
    CHECK((bot.character == "punk" || bot.character == "king"));
    CHECK(bots.Find(bot.id) == &bot);
  }
  CHECK(names.size() == 3);
  CHECK(ids.size() == 3);
  CHECK(bots.Find("0123abcd") == nullptr);

  // The one doing worst makes room.
  const auto kept = bots.bots();
  scores[kept[0].id] = {3, 1};
  scores[kept[1].id] = {1, 4};
  scores[kept[2].id] = {1, 2};
  bots.Fill(++tick, 2, score);
  REQUIRE(bots.bots().size() == 2);
  CHECK(bots.Find(kept[1].id) == nullptr);

  // A seat is only filled again when its owner does not come back.
  wait(3.0, 1, score);
  CHECK(bots.bots().size() == 2);
  wait(3.0, 1, score);
  REQUIRE(bots.bots().size() == 3);
  CHECK(ids.count(bots.bots().back().id) == 0);

  bots.Fill(++tick, 4, score);
  CHECK(bots.bots().empty());
  bots.Fill(++tick, 9, score);
  CHECK(bots.bots().empty());

  // Everyone gone: they wait for a dropped player, then leave.
  bots.Fill(++tick, 1, score);
  CHECK(bots.bots().size() == 3);
  wait(10.0, 0, score);
  CHECK(bots.bots().size() == 3);
  wait(6.0, 0, score);
  CHECK(bots.bots().empty());
}

TEST_CASE("Bots can be turned off") {
  const afps::sim::CollisionWorld world;
  const afps::spawn::WalkableArea area(world, kSim);
  const auto weapons = afps::weapons::BuildDefaultWeaponConfig();
  Bots bots({}, world, kSim, area, weapons, kTickRate);
  for (int tick = 1; tick < 1000; ++tick) {
    bots.Fill(tick, 1, NoScore);
  }
  CHECK(bots.bots().empty());
  CHECK(bots.Think({}).empty());
}
