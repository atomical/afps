#include "spawn_points.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <utility>

namespace afps::spawn {
namespace {
constexpr double kSpawnMarginMeters = 0.25;
constexpr double kChestHeight = 0.9;
constexpr double kShoulderOffset = 0.4;

constexpr int kSampleSize = 32;
// More samples are drawn while every candidate so far is in someone's sight.
constexpr int kMaxRounds = 3;
constexpr size_t kChoices = 6;
constexpr double kChoiceTolerance = 6.0;

// Score weights, in metres of distance to the nearest enemy.
constexpr double kSafeDistance = 25.0;
constexpr double kDangerDistance = 8.0;
constexpr double kDangerPenalty = 20.0;
constexpr double kVisiblePenalty = 40.0;
constexpr double kExtraVisiblePenalty = 10.0;
constexpr double kDeathPenalty = 15.0;
constexpr double kDeathRadius = 12.0;

bool SegmentHitsBox(const afps::sim::Vec3 &from, const afps::sim::Vec3 &delta,
                    const afps::sim::AabbCollider &box) {
  double enter = 0.0;
  double leave = 1.0;
  const auto clip = [&](double start, double step, double low, double high) {
    if (std::abs(step) < 1e-12) {
      return start >= low && start <= high;
    }
    double a = (low - start) / step;
    double b = (high - start) / step;
    if (a > b) {
      std::swap(a, b);
    }
    enter = std::max(enter, a);
    leave = std::min(leave, b);
    return enter <= leave;
  };
  return clip(from.x, delta.x, box.min_x, box.max_x) &&
         clip(from.y, delta.y, box.min_y, box.max_y) && clip(from.z, delta.z, box.min_z, box.max_z);
}

struct Assessment {
  double score = 0.0;
  bool visible = false;
};

Assessment Assess(const afps::sim::CollisionWorld &world, const afps::sim::SimConfig &config,
                  const Situation &situation, const Point &point) {
  Assessment result;
  double nearest = kSafeDistance;
  double sight_penalty = 0.0;
  for (const auto &enemy : situation.enemies) {
    const double distance = std::hypot(enemy.x - point.x, enemy.y - point.y);
    if (!std::isfinite(distance)) {
      continue;
    }
    nearest = std::min(nearest, distance);
    if (IsVisibleTo(world, config, enemy, point)) {
      sight_penalty = result.visible ? sight_penalty + kExtraVisiblePenalty : kVisiblePenalty;
      result.visible = true;
    }
  }
  result.score = nearest - sight_penalty;
  if (nearest < kDangerDistance) {
    result.score -= kDangerPenalty;
  }
  for (const auto &death : situation.deaths) {
    const double freshness = 1.0 - std::max(0.0, death.age_seconds) / kDeathMemorySeconds;
    const double closeness =
        1.0 - std::hypot(death.position.x - point.x, death.position.y - point.y) / kDeathRadius;
    if (freshness > 0.0 && closeness > 0.0) {
      result.score -= kDeathPenalty * freshness * closeness;
    }
  }
  return result;
}
} // namespace

bool IsWalkable(const afps::sim::CollisionWorld &world, const afps::sim::SimConfig &config,
                double x, double y, double margin) {
  double low = 0.0;
  double high = 0.0;
  if (afps::sim::GetArenaBounds(config, low, high) &&
      (x < low + margin || x > high - margin || y < low + margin || y > high - margin)) {
    return false;
  }
  const double reach = afps::sim::ResolveCollisionRadius(config) + margin;
  const double height = afps::sim::ResolveStandingHeight(config);
  for (const auto &box : world.colliders) {
    if (box.min_z < height && box.max_z > 0.0 && x > box.min_x - reach && x < box.max_x + reach &&
        y > box.min_y - reach && y < box.max_y + reach) {
      return false;
    }
  }
  return true;
}

bool IsLineBlocked(const afps::sim::CollisionWorld &world, const afps::sim::Vec3 &from,
                   const afps::sim::Vec3 &to) {
  const afps::sim::Vec3 delta{to.x - from.x, to.y - from.y, to.z - from.z};
  return std::any_of(world.colliders.begin(), world.colliders.end(),
                     [&](const auto &box) { return SegmentHitsBox(from, delta, box); });
}

WalkableArea::WalkableArea(const afps::sim::CollisionWorld &world,
                           const afps::sim::SimConfig &config) {
  double low = 0.0;
  double high = 0.0;
  if (!afps::sim::GetArenaBounds(config, low, high)) {
    low = -10.0;
    high = 10.0;
  }
  origin_ = low;
  side_ = static_cast<int>(std::floor((high - low) / kStep)) + 1;
  const auto cell_count = static_cast<size_t>(side_) * static_cast<size_t>(side_);
  const auto to_point = [&](size_t index) {
    const auto side = static_cast<size_t>(side_);
    return Point{origin_ + static_cast<double>(index % side) * kStep,
                 origin_ + static_cast<double>(index / side) * kStep};
  };

  std::vector<uint8_t> open(cell_count, 0);
  for (size_t i = 0; i < cell_count; ++i) {
    const Point point = to_point(i);
    open[i] = IsWalkable(world, config, point.x, point.y) ? 1 : 0;
  }

  // Obstacles are at least a player wide once grown by the player's radius, so walking between
  // neighbouring open points never passes through one.
  std::vector<size_t> largest;
  std::vector<uint8_t> visited(cell_count, 0);
  for (size_t start = 0; start < cell_count; ++start) {
    if (!open[start] || visited[start]) {
      continue;
    }
    std::vector<size_t> area = {start};
    visited[start] = 1;
    for (size_t next = 0; next < area.size(); ++next) {
      const int x = static_cast<int>(area[next] % static_cast<size_t>(side_));
      const int y = static_cast<int>(area[next] / static_cast<size_t>(side_));
      const std::array<std::pair<int, int>, 4> neighbours = {
          {{x + 1, y}, {x - 1, y}, {x, y + 1}, {x, y - 1}}};
      for (const auto &[nx, ny] : neighbours) {
        if (nx < 0 || ny < 0 || nx >= side_ || ny >= side_) {
          continue;
        }
        const size_t index = static_cast<size_t>(ny) * static_cast<size_t>(side_) +
                             static_cast<size_t>(nx);
        if (open[index] && !visited[index]) {
          visited[index] = 1;
          area.push_back(index);
        }
      }
    }
    if (area.size() > largest.size()) {
      std::swap(largest, area);
    }
  }

  std::sort(largest.begin(), largest.end());
  reachable_.assign(cell_count, 0);
  for (const size_t index : largest) {
    reachable_[index] = 1;
    const Point point = to_point(index);
    points_.push_back(point);
    if (IsWalkable(world, config, point.x, point.y, kSpawnMarginMeters)) {
      spawn_points_.push_back(point);
    }
  }
  isolated_count_ =
      static_cast<size_t>(std::count(open.begin(), open.end(), uint8_t{1})) - largest.size();
}

bool WalkableArea::IsReachable(double x, double y) const {
  if (side_ <= 0 || !std::isfinite(x) || !std::isfinite(y)) {
    return false;
  }
  const double column = std::round((x - origin_) / kStep);
  const double row = std::round((y - origin_) / kStep);
  if (column < 0.0 || row < 0.0 || column >= side_ || row >= side_) {
    return false;
  }
  return reachable_[static_cast<size_t>(row) * static_cast<size_t>(side_) +
                    static_cast<size_t>(column)] != 0;
}

bool IsVisibleTo(const afps::sim::CollisionWorld &world, const afps::sim::SimConfig &config,
                 const afps::sim::PlayerState &enemy, const Point &point) {
  const afps::sim::Vec3 eye{enemy.x, enemy.y,
                            enemy.z + afps::sim::ResolveEyeHeight(config, enemy.crouched)};
  const double dx = point.x - enemy.x;
  const double dy = point.y - enemy.y;
  const double distance = std::hypot(dx, dy);
  const double side_x = distance > 1e-6 ? -dy / distance * kShoulderOffset : 0.0;
  const double side_y = distance > 1e-6 ? dx / distance * kShoulderOffset : 0.0;
  const std::array<afps::sim::Vec3, 3> targets = {{
      {point.x, point.y, afps::sim::ResolveEyeHeight(config)},
      {point.x + side_x, point.y + side_y, kChestHeight},
      {point.x - side_x, point.y - side_y, kChestHeight},
  }};
  return std::any_of(targets.begin(), targets.end(),
                     [&](const auto &target) { return !IsLineBlocked(world, eye, target); });
}

double ScoreSpawn(const afps::sim::CollisionWorld &world, const afps::sim::SimConfig &config,
                  const Situation &situation, const Point &point) {
  return Assess(world, config, situation, point).score;
}

Point ChooseSpawn(const WalkableArea &area, const afps::sim::CollisionWorld &world,
                  const afps::sim::SimConfig &config, const Situation &situation,
                  std::mt19937 &rng) {
  const auto &pool = area.spawn_points().empty() ? area.points() : area.spawn_points();
  if (pool.empty()) {
    return {};
  }
  struct Candidate {
    Point point;
    double score;
  };
  std::vector<Candidate> candidates;
  bool found_hidden = false;
  for (int round = 0; round < kMaxRounds && !found_hidden; ++round) {
    for (int i = 0; i < kSampleSize; ++i) {
      const Point &point = pool[rng() % pool.size()];
      const Assessment assessment = Assess(world, config, situation, point);
      candidates.push_back({point, assessment.score});
      found_hidden = found_hidden || !assessment.visible;
    }
  }
  std::stable_sort(candidates.begin(), candidates.end(),
                   [](const Candidate &a, const Candidate &b) { return a.score > b.score; });
  size_t choices = 1;
  while (choices < std::min(kChoices, candidates.size()) &&
         candidates[choices].score >= candidates.front().score - kChoiceTolerance) {
    ++choices;
  }
  return candidates[rng() % choices].point;
}

} // namespace afps::spawn
