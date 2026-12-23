#include "doctest.h"

#include "match.h"

using namespace afps::match;

namespace {
constexpr int kTickRate = 10;

Config ShortMatch() {
  Config config;
  config.mode = Mode::FreeForAll;
  config.kill_limit = 3;
  config.time_limit_seconds = 20;
  config.warmup_seconds = 2;
  config.results_seconds = 3;
  config.short_handed_seconds = 5;
  return config;
}

Player Solo(const std::string &id, int kills = 0, int deaths = 0) {
  return {id, id, kills, deaths};
}

struct Runner {
  explicit Runner(const Config &config = ShortMatch()) : match(config, kTickRate) {}

  StepResult Tick() { return match.Step(++tick, players); }
  // Runs until the phase changes and returns that tick's result.
  StepResult UntilPhaseChanges(int limit = 1000) {
    const Phase before = match.phase();
    StepResult last;
    while (match.phase() == before && limit-- > 0) {
      last = Tick();
    }
    return last;
  }
  void GoLive() {
    players = {Solo("a"), Solo("b")};
    while (match.phase() != Phase::Live) {
      Tick();
    }
  }

  Match match;
  std::vector<Player> players;
  int tick = 0;
};
} // namespace

TEST_CASE("Match goes through waiting, warm-up, live, results and round again") {
  Runner run;
  CHECK(run.match.phase() == Phase::Waiting);
  CHECK(run.match.phase_end_tick() == kNoTick);

  run.players = {Solo("a"), Solo("b")};
  auto step = run.Tick();
  CHECK(step.changed);
  CHECK_FALSE(step.reset);
  CHECK(run.match.phase() == Phase::Warmup);
  const int start = run.match.phase_end_tick();
  CHECK(start == run.tick + 2 * kTickRate);
  CHECK(run.match.reset_tick() == start); // announced before it happens

  step = run.UntilPhaseChanges();
  CHECK(run.match.phase() == Phase::Live);
  CHECK(run.tick == start);
  CHECK(step.reset);
  CHECK(run.match.last_reset_tick() == start);
  CHECK(run.match.phase_end_tick() == start + 20 * kTickRate);

  run.players[0].kills = 3;
  step = run.Tick();
  CHECK(run.match.phase() == Phase::Results);
  CHECK(step.changed);
  CHECK_FALSE(step.reset);
  CHECK(run.match.end_reason() == EndReason::KillLimit);
  CHECK(run.match.results().front().player.id == "a");
  CHECK_FALSE(run.match.CanDamage());
  CHECK_FALSE(run.match.CanFire());
  const int next = run.match.reset_tick();

  step = run.UntilPhaseChanges();
  CHECK(run.tick == next);
  CHECK(step.reset);
  CHECK(run.match.phase() == Phase::Warmup);
  CHECK(run.match.results().empty());
  CHECK(run.match.end_reason() == EndReason::None);
  CHECK(run.match.CanDamage());
}

TEST_CASE("Match counts a kill made in the last tick and none after it") {
  Runner run;
  run.GoLive();
  const int end = run.match.phase_end_tick();
  while (run.tick < end - 1) {
    run.Tick();
  }
  CHECK(run.match.phase() == Phase::Live);
  run.players[1].kills = 1;
  run.Tick();
  CHECK(run.match.phase() == Phase::Results);
  CHECK(run.match.end_reason() == EndReason::TimeLimit);
  CHECK(run.match.results().front().player.id == "b");

  run.players[0].kills = 2;
  run.Tick();
  CHECK(run.match.results().front().player.id == "b");
}

TEST_CASE("Match breaks ties on deaths and otherwise shares the place") {
  auto ranked = RankPlayers({Solo("a", 5, 4), Solo("b", 5, 2), Solo("c", 7, 9), Solo("d", 5, 4)});
  CHECK(ranked[0].player.id == "c");
  CHECK(ranked[0].place == 1);
  CHECK(ranked[1].player.id == "b");
  CHECK(ranked[1].place == 2);
  CHECK(ranked[2].place == 3);
  CHECK(ranked[3].place == 3);

  // Both reach the limit in the same tick: a draw.
  Runner run;
  run.GoLive();
  run.players = {Solo("a", 3, 1), Solo("b", 3, 1)};
  run.Tick();
  CHECK(run.match.results()[0].place == 1);
  CHECK(run.match.results()[1].place == 1);
}

TEST_CASE("Match ranks by side when players share one") {
  const std::vector<Player> teams = {
      {"a", "red", 4, 0}, {"b", "red", 0, 3}, {"c", "blue", 3, 1}, {"d", "blue", 2, 1}};
  const auto ranked = RankPlayers(teams);
  CHECK(ranked[0].player.id == "c");
  CHECK(ranked[1].player.id == "d");
  CHECK(ranked[1].place == 1);
  CHECK(ranked[2].player.id == "a");
  CHECK(ranked[2].place == 2);

  auto config = ShortMatch();
  config.kill_limit = 5;
  Runner run(config);
  run.players = {{"a", "red"}, {"b", "red"}, {"c", "blue"}, {"d", "blue"}};
  while (run.match.phase() != Phase::Live) {
    run.Tick();
  }
  run.players = teams;
  run.Tick();
  CHECK(run.match.end_reason() == EndReason::KillLimit);
}

TEST_CASE("Match keeps a lone player waiting and calls off a warm-up they are left alone in") {
  Runner run;
  run.players = {Solo("a")};
  for (int i = 0; i < 500; ++i) {
    CHECK_FALSE(run.Tick().changed);
  }
  CHECK(run.match.CanFire());
  CHECK(run.match.CanDamage());
  CHECK_FALSE(run.match.Scoring());

  run.players.push_back(Solo("b"));
  run.Tick();
  CHECK(run.match.phase() == Phase::Warmup);
  run.players.pop_back();
  const auto step = run.Tick();
  CHECK(step.changed);
  CHECK_FALSE(step.reset);
  CHECK(run.match.phase() == Phase::Waiting);
  CHECK(run.match.reset_tick() == run.match.last_reset_tick());
}

TEST_CASE("Match waits a while for a player who left, then the one who stayed wins") {
  Runner run;
  run.GoLive();
  const int end = run.match.phase_end_tick();
  run.players = {Solo("a", 0, 2)};
  CHECK(run.Tick().changed);
  CHECK(run.match.short_handed());
  CHECK(run.match.phase_end_tick() == run.tick + 5 * kTickRate);

  run.players.push_back(Solo("b2", 2, 0));
  CHECK(run.Tick().changed);
  CHECK_FALSE(run.match.short_handed());
  CHECK(run.match.phase_end_tick() == end);
  CHECK_FALSE(run.Tick().changed);

  run.players.pop_back();
  run.UntilPhaseChanges();
  CHECK(run.match.phase() == Phase::Results);
  CHECK(run.match.end_reason() == EndReason::PlayersLeft);
  REQUIRE(run.match.results().size() == 1);
  CHECK(run.match.results()[0].player.id == "a");
  // Nobody to play the next one with.
  CHECK(run.UntilPhaseChanges().reset);
  CHECK(run.match.phase() == Phase::Waiting);
}

TEST_CASE("Match time still runs out while it is short-handed") {
  Runner run;
  run.GoLive();
  const int end = run.match.phase_end_tick();
  while (run.tick < end - kTickRate) {
    run.Tick();
  }
  run.players.pop_back();
  run.Tick();
  CHECK(run.match.phase_end_tick() == end);
  run.UntilPhaseChanges();
  CHECK(run.tick == end);
  CHECK(run.match.end_reason() == EndReason::TimeLimit);
}

TEST_CASE("Match starts over when everyone leaves") {
  Runner run;
  run.GoLive();
  run.players.clear();
  CHECK(run.Tick().reset);
  CHECK(run.match.phase() == Phase::Waiting);

  run.GoLive();
  run.players[0].kills = 3;
  run.Tick();
  REQUIRE(run.match.phase() == Phase::Results);
  run.players.clear();
  CHECK(run.Tick().reset);
  CHECK(run.match.phase() == Phase::Waiting);
}

TEST_CASE("Match limits can be switched off") {
  auto config = ShortMatch();
  config.kill_limit = 0;
  Runner timed(config);
  timed.GoLive();
  timed.players[0].kills = 1000;
  timed.Tick();
  CHECK(timed.match.phase() == Phase::Live);

  config = ShortMatch();
  config.time_limit_seconds = 0;
  Runner untimed(config);
  untimed.GoLive();
  CHECK(untimed.match.phase_end_tick() == kNoTick);
  for (int i = 0; i < 5000; ++i) {
    untimed.Tick();
  }
  CHECK(untimed.match.phase() == Phase::Live);

  Runner endless{Config{}};
  endless.players = {Solo("a", 500), Solo("b")};
  for (int i = 0; i < 5000; ++i) {
    CHECK_FALSE(endless.Tick().changed);
  }
  CHECK(endless.match.phase() == Phase::Endless);
  CHECK(endless.match.Scoring());
}
