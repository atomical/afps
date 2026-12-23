#pragma once

#include <map>
#include <string>
#include <vector>

// The match as a state machine: waiting for players, warm-up, live, results, and round again.
//
// It knows nothing about the world. The tick loop tells it who is playing and their scores, and it
// answers with what phase the match is in and when everything has to be reset. Every player belongs to
// a side, and sides are what win. In a free-for-all each player is a side of their own.
namespace afps::match {

enum class Mode { Endless, FreeForAll };

// Values are on the wire (MatchPhase in the schema).
enum class Phase { Endless = 0, Waiting = 1, Warmup = 2, Live = 3, Results = 4 };
enum class EndReason { None = 0, KillLimit = 1, TimeLimit = 2, PlayersLeft = 3 };

constexpr int kNoTick = -1;
constexpr int kMaxPhaseSeconds = 24 * 60 * 60;

struct Config {
  Mode mode = Mode::Endless;
  int kill_limit = 20;          // 0 = no limit
  int time_limit_seconds = 300; // 0 = no limit
  int warmup_seconds = 10;
  int results_seconds = 12;
  // How long a match goes on when too few players are left, so a dropped connection can come back.
  int short_handed_seconds = 15;
  int min_players = 2;
};

struct Player {
  std::string id;
  std::string side; // the player's own id in a free-for-all
  int kills = 0;
  int deaths = 0;
};

struct Standing {
  Player player;
  int place = 0; // place of the player's side, from 1; level sides share a place
};

// Best side first, and best player first within a side. More kills win, then fewer deaths, so a suicide
// costs a tie but never a kill.
std::vector<Standing> RankPlayers(const std::vector<Player> &players);

struct StepResult {
  bool changed = false; // clients have to be told
  bool reset = false;   // clear the world and respawn everyone now
};

class Match {
public:
  Match(const Config &config, int tick_rate);

  // Call once per tick, after all of the tick's damage. A kill made in the tick the match ends in
  // still counts, and nothing after it does.
  StepResult Step(int tick, const std::vector<Player> &players);

  Phase phase() const { return phase_; }
  EndReason end_reason() const { return end_reason_; }
  const Config &config() const { return config_; }
  // Tick the current phase ends at, or kNoTick when only an event ends it.
  int phase_end_tick() const;
  // The coming reset while one is scheduled (warm-up and results), otherwise the last one.
  int reset_tick() const;
  int last_reset_tick() const { return last_reset_tick_; }
  // Live, but with too few players: phase_end_tick is when the match is called off.
  bool short_handed() const { return short_handed_tick_ != kNoTick; }
  // The final ranking. Only filled during results, and fixed even if players leave.
  const std::vector<Standing> &results() const { return results_; }

  // What anything that acts in the world, bots included, needs to know.
  bool CanFire() const { return phase_ != Phase::Results; }
  bool CanDamage() const { return phase_ != Phase::Results; }
  bool Scoring() const {
    return phase_ == Phase::Endless || phase_ == Phase::Live || phase_ == Phase::Results;
  }
  // Scores survive a reconnect while this holds.
  bool KeepsScores() const { return phase_ == Phase::Live || phase_ == Phase::Results; }

private:
  void Enter(Phase phase, int end_tick);
  int SecondsToTicks(int seconds) const { return seconds * tick_rate_; }

  Config config_;
  int tick_rate_ = 60;
  Phase phase_ = Phase::Endless;
  EndReason end_reason_ = EndReason::None;
  int end_tick_ = kNoTick;
  int short_handed_tick_ = kNoTick;
  int last_reset_tick_ = 0;
  std::vector<Standing> results_;
};

} // namespace afps::match
