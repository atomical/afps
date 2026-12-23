#pragma once

#include <cstdint>
#include <random>
#include <vector>

#include "sim/sim.h"

namespace afps::spawn {

struct Point {
  double x = 0.0;
  double y = 0.0;
};

// Whether a standing player fits at ground level at (x, y): inside the arena and not touching
// anything solid. `margin` asks for that much extra room all round.
bool IsWalkable(const afps::sim::CollisionWorld &world, const afps::sim::SimConfig &config,
                double x, double y, double margin = 0.0);

// Whether anything solid crosses the line between two points. The arena bounds do not count.
bool IsLineBlocked(const afps::sim::CollisionWorld &world, const afps::sim::Vec3 &from,
                   const afps::sim::Vec3 &to);

// Everywhere a player can walk to, sampled on a grid once per map. Closed-off pockets are left
// out: only the largest connected area counts.
class WalkableArea {
public:
  static constexpr double kStep = 0.5;

  WalkableArea() = default;
  WalkableArea(const afps::sim::CollisionWorld &world, const afps::sim::SimConfig &config);

  // Whether the grid point nearest to (x, y) can be walked to.
  bool IsReachable(double x, double y) const;
  const std::vector<Point> &points() const { return points_; }
  // The points with enough room around them to start at.
  const std::vector<Point> &spawn_points() const { return spawn_points_; }
  // Walkable grid points that belong to no reachable area.
  size_t isolated_count() const { return isolated_count_; }

private:
  int side_ = 0;
  double origin_ = 0.0;
  std::vector<uint8_t> reachable_;
  std::vector<Point> points_;
  std::vector<Point> spawn_points_;
  size_t isolated_count_ = 0;
};

struct Death {
  Point position;
  double age_seconds = 0.0;
};

struct Situation {
  // Living players the newcomer has to fear. Leave team mates out.
  std::vector<afps::sim::PlayerState> enemies;
  std::vector<Death> deaths;
};

// Deaths older than this no longer matter.
inline constexpr double kDeathMemorySeconds = 10.0;

// Whether a player standing at `point` could be seen by `enemy`.
bool IsVisibleTo(const afps::sim::CollisionWorld &world, const afps::sim::SimConfig &config,
                 const afps::sim::PlayerState &enemy, const Point &point);

// Higher is safer: far from enemies, out of their sight and away from recent deaths.
double ScoreSpawn(const afps::sim::CollisionWorld &world, const afps::sim::SimConfig &config,
                  const Situation &situation, const Point &point);

// Picks at random among the safest of a random sample, so that spawns are safe but not
// predictable. Always returns a point; the same rng state gives the same answer.
Point ChooseSpawn(const WalkableArea &area, const afps::sim::CollisionWorld &world,
                  const afps::sim::SimConfig &config, const Situation &situation,
                  std::mt19937 &rng);

} // namespace afps::spawn
