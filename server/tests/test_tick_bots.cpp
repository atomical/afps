// Bots inside the real tick loop, stepped by hand instead of by the clock.
#include "doctest.h"

#include "signaling.h"
#include "tick.h"

#include <algorithm>
#include <cmath>
#include <ctime>
#include <iostream>
#include <map>
#include <memory>
#include <set>
#include <sstream>
#include <string>
#include <vector>

struct TickLoopProbe {
  TickLoop &loop;

  void Step() const { loop.Step(); }
  int tick() const { return loop.server_tick_; }
  const auto &players() const { return loop.players_; }
  const auto &world() const { return loop.collision_world_; }
  const auto &config() const { return loop.sim_config_; }
  const auto &bots() const { return *loop.bots_; }
  const auto &pickups() const { return loop.pickups_; }
  const auto &weapon_config() const { return loop.weapon_config_; }
  auto &combat() const { return loop.combat_states_; }
  const auto &inputs() const { return loop.last_inputs_; }
  int shots(const std::string &id) const { return loop.weapon_states_.at(id).shot_seq; }
  const auto &weapon(const std::string &id) const { return loop.weapon_states_.at(id); }
  void SeedSpawns(uint32_t seed) const { loop.spawn_rng_.seed(seed); }
  size_t snapshots_sent() const { return loop.snapshot_count_; }
  size_t tracked_receivers() const {
    return loop.snapshot_acks_.size() + loop.match_state_sent_.size() +
           loop.pickup_sync_sent_.size();
  }
};

namespace {
constexpr int kTickRate = 60;

using afps::bots::Difficulty;

// The tick loop logs every spawn.
class Quiet {
public:
  Quiet() : saved_(std::cout.rdbuf(sink_.rdbuf())) {}
  ~Quiet() { std::cout.rdbuf(saved_); }

private:
  std::ostringstream sink_;
  std::streambuf *saved_;
};

struct BotGame {
  BotGame(int count, uint32_t seed, Difficulty difficulty = Difficulty::Normal,
          const afps::match::Config &match = {}) {
    Quiet quiet;
    afps::bots::Config bots;
    bots.fill = count;
    bots.seed = seed;
    bots.difficulty = difficulty;
    bots.play_alone = true;
    loop = std::make_unique<TickLoop>(store, kTickRate, kSnapshotKeyframeInterval, seed,
                                      afps::world::MapWorldOptions{}, match, bots);
    probe().SeedSpawns(seed);
  }
  TickLoopProbe probe() const { return {*loop}; }
  void Step() const {
    Quiet quiet;
    probe().Step();
  }

  SignalingStore store{SignalingConfig{}};
  std::unique_ptr<TickLoop> loop;
};

double Quantile(std::vector<double> values, double share) {
  if (values.empty()) {
    return 0.0;
  }
  std::sort(values.begin(), values.end());
  return values[static_cast<size_t>(share * static_cast<double>(values.size() - 1))];
}

// Of this thread only: wall time says more about the other programs on the machine.
double CpuMicroseconds() {
  timespec now{};
  clock_gettime(CLOCK_THREAD_CPUTIME_ID, &now);
  return static_cast<double>(now.tv_sec) * 1e6 + static_cast<double>(now.tv_nsec) / 1e3;
}

struct FightReport {
  int shots = 0;
  int hits = 0;
  int kills = 0;
  std::vector<double> reaction; // from coming into view to having a target, in seconds
  std::vector<double> kill_time; // from the killer's first shot at the victim to the death
  std::vector<double> first_shot; // from coming into view to the first shot
  int blind_shots = 0; // fired although the target had been out of sight for a while
  double longest_pause = 0.0; // most seconds anyone spent within a metre while not fighting
};

// Watches a game from the outside and works out what the bots did from where everybody was.
FightReport Watch(const BotGame &game, int seconds) {
  const auto probe = game.probe();
  FightReport report;
  struct Watched {
    int shots = 0;
    double health = 100.0;
    bool alive = false;
    std::map<std::string, int> in_view_since; // current stretch in view
    std::map<std::string, int> last_in_view;
    std::set<std::string> reacted;
    std::set<std::string> shot_at;
    std::map<std::string, int> first_shot_at;
    afps::spawn::Point resting;
    int resting_since = 0;
  };
  std::map<std::string, Watched> watched;
  for (int i = 0; i < seconds * kTickRate; ++i) {
    // What the bots are about to see.
    const auto players = probe.players();
    const auto combat = probe.combat();
    const auto inputs = probe.inputs();
    const int now = probe.tick();
    for (auto &[id, bot] : watched) {
      for (const auto &[other_id, other] : players) {
        if (other_id == id || !combat.at(id).alive) {
          continue;
        }
        const auto &self = players.at(id);
        const double yaw = std::atan2(other.x - self.x, self.y - other.y);
        const bool in_view =
            combat.at(other_id).alive &&
            std::abs(afps::sim::WrapAngle(yaw - inputs.at(id).view_yaw)) <=
                afps::bots::kHalfFieldOfView + 0.1 &&
            afps::bots::FindVisiblePart(probe.world(), probe.config(), self, other).has_value();
        if (in_view) {
          const auto last = bot.last_in_view.find(other_id);
          if (last == bot.last_in_view.end() || now - last->second > kTickRate / 4) {
            bot.in_view_since[other_id] = now;
            bot.reacted.erase(other_id);
            bot.shot_at.erase(other_id);
          }
          bot.last_in_view[other_id] = now;
        }
      }
    }
    game.Step();
    for (const auto &[id, state] : probe.players()) {
      auto &bot = watched[id];
      const auto &now_combat = probe.combat().at(id);
      const std::string target = probe.bots().TargetOf(id);
      const int shots = probe.shots(id);
      if (now_combat.alive && !bot.alive) {
        bot = {};
        bot.shots = shots;
        bot.resting = {state.x, state.y};
        bot.resting_since = now;
      } else if (!target.empty() && bot.last_in_view.count(target) > 0) {
        if (bot.reacted.insert(target).second) {
          report.reaction.push_back(static_cast<double>(now - bot.in_view_since[target]) /
                                    kTickRate);
        }
        if (shots > bot.shots) {
          bot.first_shot_at.emplace(target, now);
          if (bot.shot_at.insert(target).second) {
            report.first_shot.push_back(static_cast<double>(now - bot.in_view_since[target]) /
                                        kTickRate);
          }
          report.blind_shots += now - bot.last_in_view[target] > 4 ? 1 : 0;
        }
      } else if (shots > bot.shots) {
        report.blind_shots += 1;
      }
      report.shots += shots - bot.shots;
      report.hits += now_combat.health < bot.health - 1e-6 ? 1 : 0;
      if (!now_combat.alive && bot.alive) {
        report.kills += 1;
        double shortest = -1.0;
        for (auto &[other_id, other] : watched) {
          const auto first = other.first_shot_at.find(id);
          if (first != other.first_shot_at.end()) {
            const double time = static_cast<double>(now - first->second) / kTickRate;
            if (probe.bots().TargetOf(other_id) == id && (shortest < 0.0 || time < shortest)) {
              shortest = time;
            }
            other.first_shot_at.erase(first);
          }
        }
        if (shortest >= 0.0) {
          report.kill_time.push_back(shortest);
        }
      }
      if (std::hypot(state.x - bot.resting.x, state.y - bot.resting.y) > 1.0 ||
          !target.empty() || !now_combat.alive) {
        bot.resting = {state.x, state.y};
        bot.resting_since = now;
      }
      report.longest_pause = std::max(
          report.longest_pause, static_cast<double>(now - bot.resting_since) / kTickRate);
      bot.shots = shots;
      bot.health = now_combat.health;
      bot.alive = now_combat.alive;
    }
  }
  return report;
}
} // namespace

// Not a test: prints the numbers in docs/BOTS.md. Run with
// afps_server_tests --no-skip -tc="Bot report*".
TEST_CASE("Bot report: accuracy, speed and reactions by difficulty" * doctest::skip()) {
  for (const auto &[name, difficulty] : {std::pair{"easy", Difficulty::Easy},
                                         std::pair{"normal", Difficulty::Normal},
                                         std::pair{"hard", Difficulty::Hard}}) {
    FightReport total;
    for (uint32_t seed = 1; seed <= 20; ++seed) {
      const auto report = Watch(BotGame(4, seed, difficulty), 180);
      total.shots += report.shots;
      total.hits += report.hits;
      total.kills += report.kills;
      total.blind_shots += report.blind_shots;
      total.longest_pause = std::max(total.longest_pause, report.longest_pause);
      const auto append = [](auto &to, const auto &from) {
        to.insert(to.end(), from.begin(), from.end());
      };
      append(total.reaction, report.reaction);
      append(total.kill_time, report.kill_time);
      append(total.first_shot, report.first_shot);
    }
    const auto spread = [](const std::vector<double> &values) {
      std::ostringstream out;
      out.precision(2);
      out << std::fixed << Quantile(values, 0.1) << "/" << Quantile(values, 0.5) << "/"
          << Quantile(values, 0.9);
      return out.str();
    };
    std::cout << name << ": kills " << total.kills << ", shots " << total.shots << ", hit rate "
              << 100.0 * total.hits / std::max(1, total.shots) << "%, reaction "
              << spread(total.reaction) << " (min " << Quantile(total.reaction, 0.0)
              << "), first shot " << spread(total.first_shot) << ", time to kill "
              << spread(total.kill_time) << ", blind shots " << total.blind_shots
              << ", longest pause " << total.longest_pause << "\n";
  }
}

TEST_CASE("Bot report: tick time by number of bots" * doctest::skip()) {
  const std::vector<int> counts = {0, 3, 7, 15};
  std::vector<std::unique_ptr<BotGame>> games;
  std::vector<std::vector<double>> times(counts.size());
  for (int count : counts) {
    games.push_back(std::make_unique<BotGame>(count, 7));
  }
  // Turn about, so that whatever else the machine is doing hits all of them alike.
  for (int i = 0; i < 180 * kTickRate; ++i) {
    for (size_t game = 0; game < games.size(); ++game) {
      const double start = CpuMicroseconds();
      games[game]->Step();
      times[game].push_back(CpuMicroseconds() - start);
    }
  }
  for (size_t game = 0; game < games.size(); ++game) {
    std::cout << counts[game] << " bots: median " << Quantile(times[game], 0.5) << " us, p99 "
              << Quantile(times[game], 0.99) << " us, p99.9 " << Quantile(times[game], 0.999)
              << " us\n";
  }
}

TEST_CASE("Bots get around every map, pick things up and shoot only at what they see") {
  int kills = 0;
  std::set<afps::world::PickupKind> taken;
  for (uint32_t seed = 1; seed <= 12; ++seed) {
    const auto difficulty = static_cast<Difficulty>(seed % 3);
    const BotGame game(4, seed, difficulty);
    CAPTURE(seed);
    const auto report = Watch(game, 60);
    // A few seconds in cover are fine.
    CHECK(report.longest_pause < 6.0);
    CHECK(report.shots > 0);
    CHECK(report.blind_shots == 0);
    CHECK(Quantile(report.reaction, 0.0) >=
          afps::bots::SkillFor(difficulty).reaction_min - 1.0 / kTickRate);
    kills += report.kills;
    for (const auto &pickup : game.probe().pickups()) {
      if (!pickup.active) {
        taken.insert(pickup.definition.kind);
      }
    }
  }
  CHECK(kills > 40);
  CHECK(taken.size() == 2);
}

TEST_CASE("Bots play matches to the end and carry on after the reset") {
  afps::match::Config match;
  match.mode = afps::match::Mode::FreeForAll;
  match.kill_limit = 5;
  match.warmup_seconds = 1;
  match.results_seconds = 2;
  const BotGame game(5, 2, Difficulty::Hard, match);
  const auto probe = game.probe();
  const auto run_until = [&](afps::match::Phase phase, int seconds) {
    for (int i = 0; i < seconds * kTickRate && game.loop->match().phase() != phase; ++i) {
      game.Step();
    }
    return game.loop->match().phase() == phase;
  };
  std::vector<std::string> ids;
  for (int round = 0; round < 2; ++round) {
    REQUIRE(run_until(afps::match::Phase::Live, 10));
    for (const auto &[id, combat] : probe.combat()) {
      CHECK(combat.kills == 0);
      CHECK(combat.deaths == 0);
      CHECK(combat.health == 100.0);
    }
    REQUIRE(run_until(afps::match::Phase::Results, 300));
    CHECK(game.loop->match().end_reason() == afps::match::EndReason::KillLimit);
    const auto &standings = game.loop->match().results();
    REQUIRE(standings.size() == 5);
    CHECK(standings[0].player.kills == 5);
    int kills = 0;
    int deaths = 0;
    std::vector<std::string> now;
    std::map<std::string, int> shots;
    for (const auto &standing : standings) {
      kills += standing.player.kills;
      deaths += standing.player.deaths;
      now.push_back(standing.player.id);
      shots[standing.player.id] = probe.shots(standing.player.id);
    }
    CHECK(kills <= deaths);
    CHECK(kills > 5);
    std::sort(now.begin(), now.end());
    CHECK((ids.empty() || ids == now));
    ids = now;
    // No shots while the results are up.
    for (int i = 0; i < kTickRate; ++i) {
      game.Step();
    }
    for (const auto &[id, before] : shots) {
      CHECK(probe.shots(id) == before);
    }
  }
}

TEST_CASE("Bots play by the weapon's rules") {
  const BotGame game(6, 5, Difficulty::Hard);
  const auto probe = game.probe();
  std::map<std::string, int> last_shot;
  std::map<std::string, int> shots;
  int reloads = 0;
  for (int i = 0; i < 60 * kTickRate; ++i) {
    std::map<std::string, bool> reloading;
    for (const auto &[id, state] : probe.players()) {
      const int slot = probe.inputs().at(id).weapon_slot;
      reloading[id] = probe.weapon(id).slots[static_cast<size_t>(slot)].reload_timer > 0.02;
    }
    game.Step();
    for (const auto &[id, state] : probe.players()) {
      const int now = probe.shots(id);
      const auto &input = probe.inputs().at(id);
      if (now > shots[id]) {
        CHECK(now == shots[id] + 1);
        const auto *weapon = afps::weapons::ResolveWeaponSlot(probe.weapon_config(), input.weapon_slot);
        if (last_shot.count(id) > 0) {
          CHECK(i - last_shot[id] >= std::min(6.0, weapon->cooldown_seconds * kTickRate) - 1.0);
        }
        last_shot[id] = i;
        CHECK_FALSE(reloading[id]);
      }
      shots[id] = now;
      reloads += reloading[id] ? 1 : 0;
      CHECK(std::hypot(input.move_x, input.move_y) < 1.0 + 1e-9);
      CHECK(std::isfinite(state.x + state.y + state.z));
    }
  }
  CHECK(reloads > 0);
}

TEST_CASE("Nothing is addressed to bots, and an empty server simulates none") {
  const BotGame game(6, 3);
  for (int i = 0; i < 10 * kTickRate; ++i) {
    game.Step();
  }
  const auto probe = game.probe();
  CHECK(probe.players().size() == 6);
  CHECK(probe.snapshots_sent() == 0);
  CHECK(probe.tracked_receivers() == 0);
  for (const auto &bot : probe.bots().bots()) {
    CHECK_FALSE(game.store.HasConnection(bot.id));
  }

  Quiet quiet;
  SignalingStore store{SignalingConfig{}};
  afps::bots::Config config;
  config.fill = 6;
  TickLoop empty(store, kTickRate, kSnapshotKeyframeInterval, 0, {}, {}, config);
  const TickLoopProbe idle{empty};
  for (int i = 0; i < 10 * kTickRate; ++i) {
    idle.Step();
  }
  CHECK(idle.players().empty());
}
