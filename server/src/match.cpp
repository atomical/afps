#include "match.h"

#include <algorithm>

namespace afps::match {

std::vector<Standing> RankPlayers(const std::vector<Player> &players) {
  struct Score {
    int kills = 0;
    int deaths = 0;
  };
  const auto better = [](const auto &a, const auto &b) {
    return a.kills != b.kills ? a.kills > b.kills : a.deaths < b.deaths;
  };
  std::map<std::string, Score> sides;
  for (const auto &player : players) {
    auto &side = sides[player.side];
    side.kills += player.kills;
    side.deaths += player.deaths;
  }
  std::vector<Standing> standings;
  standings.reserve(players.size());
  for (const auto &player : players) {
    const Score &own = sides[player.side];
    const auto ahead = std::count_if(sides.begin(), sides.end(),
                                     [&](const auto &side) { return better(side.second, own); });
    standings.push_back({player, static_cast<int>(ahead) + 1});
  }
  std::sort(standings.begin(), standings.end(), [&](const Standing &a, const Standing &b) {
    if (a.place != b.place) {
      return a.place < b.place;
    }
    if (a.player.side != b.player.side) {
      return a.player.side < b.player.side;
    }
    if (better(a.player, b.player) || better(b.player, a.player)) {
      return better(a.player, b.player);
    }
    return a.player.id < b.player.id;
  });
  return standings;
}

Match::Match(const Config &config, int tick_rate)
    : config_(config), tick_rate_(std::max(1, tick_rate)),
      phase_(config.mode == Mode::Endless ? Phase::Endless : Phase::Waiting) {}

int Match::phase_end_tick() const {
  if (short_handed_tick_ == kNoTick || (end_tick_ != kNoTick && end_tick_ < short_handed_tick_)) {
    return end_tick_;
  }
  return short_handed_tick_;
}

int Match::reset_tick() const {
  return phase_ == Phase::Warmup || phase_ == Phase::Results ? end_tick_ : last_reset_tick_;
}

void Match::Enter(Phase phase, int end_tick) {
  phase_ = phase;
  end_tick_ = end_tick;
  short_handed_tick_ = kNoTick;
  if (phase != Phase::Results) {
    end_reason_ = EndReason::None;
    results_.clear();
  }
}

StepResult Match::Step(int tick, const std::vector<Player> &players) {
  const bool enough = static_cast<int>(players.size()) >= config_.min_players;
  const auto reset = [&]() -> StepResult {
    last_reset_tick_ = tick;
    return {true, true};
  };
  const auto start_warmup_or_wait = [&] {
    if (enough) {
      Enter(Phase::Warmup, tick + SecondsToTicks(config_.warmup_seconds));
    } else {
      Enter(Phase::Waiting, kNoTick);
    }
  };

  if (phase_ == Phase::Endless) {
    return {};
  }
  if (players.empty() && (phase_ == Phase::Live || phase_ == Phase::Results)) {
    Enter(Phase::Waiting, kNoTick);
    return reset();
  }

  switch (phase_) {
  case Phase::Endless:
    return {};
  case Phase::Waiting:
    if (!enough) {
      return {};
    }
    start_warmup_or_wait();
    return {true, false};
  case Phase::Warmup:
    if (!enough) {
      start_warmup_or_wait();
      return {true, false};
    }
    if (tick < end_tick_) {
      return {};
    }
    Enter(Phase::Live, config_.time_limit_seconds > 0
                           ? tick + SecondsToTicks(config_.time_limit_seconds)
                           : kNoTick);
    return reset();
  case Phase::Live: {
    std::map<std::string, int> side_kills;
    int most_kills = 0;
    for (const auto &player : players) {
      most_kills = std::max(most_kills, side_kills[player.side] += player.kills);
    }
    EndReason reason = EndReason::None;
    if (config_.kill_limit > 0 && most_kills >= config_.kill_limit) {
      reason = EndReason::KillLimit;
    } else if (end_tick_ != kNoTick && tick >= end_tick_) {
      reason = EndReason::TimeLimit;
    } else if (enough) {
      const bool was_short_handed = short_handed();
      short_handed_tick_ = kNoTick;
      return {was_short_handed, false};
    } else if (!short_handed()) {
      short_handed_tick_ = tick + SecondsToTicks(config_.short_handed_seconds);
      return {true, false};
    } else if (tick >= short_handed_tick_) {
      reason = EndReason::PlayersLeft;
    }
    if (reason == EndReason::None) {
      return {};
    }
    Enter(Phase::Results, tick + SecondsToTicks(config_.results_seconds));
    end_reason_ = reason;
    results_ = RankPlayers(players);
    return {true, false};
  }
  case Phase::Results:
    if (tick < end_tick_) {
      return {};
    }
    start_warmup_or_wait();
    return reset();
  }
  return {};
}

} // namespace afps::match
