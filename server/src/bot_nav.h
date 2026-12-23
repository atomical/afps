#pragma once

#include <cstdint>
#include <deque>
#include <optional>
#include <random>
#include <unordered_map>
#include <vector>

#include "sim/sim.h"
#include "spawn_points.h"

namespace afps::bots {

using afps::spawn::Point;

// The walkable part of the map as a graph, sampled once per map on the same grid as WalkableArea.
class NavGrid {
public:
  static constexpr int kNoCell = -1;

  NavGrid() = default;
  NavGrid(const afps::sim::CollisionWorld &world, const afps::sim::SimConfig &config,
          const afps::spawn::WalkableArea &area);

  bool empty() const { return cells_.empty(); }
  // The walkable cell nearest to a point, or kNoCell when none is within reach.
  int NearestCell(double x, double y) const;
  Point PointAt(int cell) const;
  bool IsOpen(double x, double y) const;
  // Whether a player can walk straight from one point to the other without brushing a wall.
  bool IsClearWalk(const Point &from, const Point &to) const;
  int RandomCell(std::mt19937 &rng) const;

private:
  friend class PathPlanner;

  int CellAt(double x, double y) const;

  int side_ = 0;
  double origin_ = 0.0;
  std::vector<uint8_t> room_; // 0 = blocked, 1 = open but tight, 2 = open with room to spare
  std::vector<int> cells_;
};

// Finds paths for many bots, a bounded number of steps at a time so that no tick has to pay for a
// whole search. One search runs at a time and the others wait their turn.
class PathPlanner {
public:
  explicit PathPlanner(const NavGrid &grid) : grid_(grid) {}

  // Replaces whatever this owner asked for before.
  void Request(int owner, const Point &from, const Point &to);
  void Cancel(int owner);
  bool IsPending(int owner) const;
  // The corners to walk to, in order. Empty when there is no way.
  std::optional<std::vector<Point>> Take(int owner);
  void Step(int max_expansions);

private:
  struct Job {
    int owner = 0;
    int from = NavGrid::kNoCell;
    int to = NavGrid::kNoCell;
  };
  struct Node {
    double priority = 0.0;
    int cell = 0;
    bool operator<(const Node &other) const {
      return priority != other.priority ? priority > other.priority : cell > other.cell;
    }
  };

  void Start(const Job &job);
  void Finish(bool found);
  double Estimate(int cell) const;
  std::vector<Point> Straighten(const std::vector<int> &cells) const;

  const NavGrid &grid_;
  std::deque<Job> waiting_;
  std::optional<Job> active_;
  std::vector<Node> open_;
  std::vector<double> cost_;
  std::vector<int> previous_;
  std::vector<uint32_t> stamp_; // cost_ and previous_ only count where this matches search_
  uint32_t search_ = 0;
  std::unordered_map<int, std::vector<Point>> done_;
};

} // namespace afps::bots
