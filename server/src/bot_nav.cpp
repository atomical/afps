#include "bot_nav.h"

#include <algorithm>
#include <array>
#include <cmath>

namespace afps::bots {
namespace {
constexpr double kStep = afps::spawn::WalkableArea::kStep;
// Distance to keep from walls where there is room for it.
constexpr double kRoomMargin = 0.3;
constexpr double kTightCost = 2.5;
constexpr int kNearestSearchCells = 8;
// Slightly greedy: paths may be a few percent longer than the shortest, for far fewer steps.
constexpr double kEstimateWeight = 1.2;
constexpr double kDiagonal = 1.41421356237309504880;
} // namespace

NavGrid::NavGrid(const afps::sim::CollisionWorld &world, const afps::sim::SimConfig &config,
                 const afps::spawn::WalkableArea &area) {
  if (area.points().empty()) {
    return;
  }
  double low = 0.0;
  double high = 0.0;
  if (!afps::sim::GetArenaBounds(config, low, high)) {
    low = -10.0;
    high = 10.0;
  }
  origin_ = low;
  side_ = static_cast<int>(std::floor((high - low) / kStep)) + 1;
  room_.assign(static_cast<size_t>(side_) * static_cast<size_t>(side_), 0);
  for (const Point &point : area.points()) {
    const int cell = CellAt(point.x, point.y);
    if (cell == kNoCell) {
      continue;
    }
    cells_.push_back(cell);
    room_[static_cast<size_t>(cell)] =
        afps::spawn::IsWalkable(world, config, point.x, point.y, kRoomMargin) ? 2 : 1;
  }
}

int NavGrid::CellAt(double x, double y) const {
  if (side_ <= 0 || !std::isfinite(x) || !std::isfinite(y)) {
    return kNoCell;
  }
  const double column = std::round((x - origin_) / kStep);
  const double row = std::round((y - origin_) / kStep);
  if (column < 0.0 || row < 0.0 || column >= side_ || row >= side_) {
    return kNoCell;
  }
  return static_cast<int>(row) * side_ + static_cast<int>(column);
}

Point NavGrid::PointAt(int cell) const {
  return {origin_ + (cell % side_) * kStep, origin_ + (cell / side_) * kStep};
}

bool NavGrid::IsOpen(double x, double y) const {
  const int cell = CellAt(x, y);
  return cell != kNoCell && room_[static_cast<size_t>(cell)] != 0;
}

int NavGrid::NearestCell(double x, double y) const {
  const int center = CellAt(x, y);
  if (center == kNoCell) {
    return kNoCell;
  }
  if (room_[static_cast<size_t>(center)] != 0) {
    return center;
  }
  int best = kNoCell;
  double best_distance = 0.0;
  const int column = center % side_;
  const int row = center / side_;
  for (int r = std::max(0, row - kNearestSearchCells);
       r <= std::min(side_ - 1, row + kNearestSearchCells); ++r) {
    for (int c = std::max(0, column - kNearestSearchCells);
         c <= std::min(side_ - 1, column + kNearestSearchCells); ++c) {
      const int cell = r * side_ + c;
      if (room_[static_cast<size_t>(cell)] == 0) {
        continue;
      }
      const Point point = PointAt(cell);
      const double distance = std::hypot(point.x - x, point.y - y);
      if (best == kNoCell || distance < best_distance) {
        best = cell;
        best_distance = distance;
      }
    }
  }
  return best;
}

bool NavGrid::IsClearWalk(const Point &from, const Point &to) const {
  const double distance = std::hypot(to.x - from.x, to.y - from.y);
  const int steps = std::max(1, static_cast<int>(std::ceil(distance / (kStep * 0.5))));
  for (int i = 0; i <= steps; ++i) {
    const double t = static_cast<double>(i) / steps;
    const int cell = CellAt(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t);
    if (cell == kNoCell || room_[static_cast<size_t>(cell)] < 2) {
      return false;
    }
  }
  return true;
}

int NavGrid::RandomCell(std::mt19937 &rng) const {
  return cells_.empty() ? kNoCell : cells_[rng() % cells_.size()];
}

void PathPlanner::Request(int owner, const Point &from, const Point &to) {
  Cancel(owner);
  waiting_.push_back({owner, grid_.NearestCell(from.x, from.y), grid_.NearestCell(to.x, to.y)});
}

void PathPlanner::Cancel(int owner) {
  done_.erase(owner);
  waiting_.erase(std::remove_if(waiting_.begin(), waiting_.end(),
                                [&](const Job &job) { return job.owner == owner; }),
                 waiting_.end());
  if (active_ && active_->owner == owner) {
    active_.reset();
  }
}

bool PathPlanner::IsPending(int owner) const {
  return done_.count(owner) > 0 || (active_ && active_->owner == owner) ||
         std::any_of(waiting_.begin(), waiting_.end(),
                     [&](const Job &job) { return job.owner == owner; });
}

std::optional<std::vector<Point>> PathPlanner::Take(int owner) {
  const auto iter = done_.find(owner);
  if (iter == done_.end()) {
    return std::nullopt;
  }
  auto path = std::move(iter->second);
  done_.erase(iter);
  return path;
}

double PathPlanner::Estimate(int cell) const {
  const int dx = std::abs(cell % grid_.side_ - active_->to % grid_.side_);
  const int dy = std::abs(cell / grid_.side_ - active_->to / grid_.side_);
  return kEstimateWeight * (std::max(dx, dy) + (kDiagonal - 1.0) * std::min(dx, dy));
}

void PathPlanner::Start(const Job &job) {
  active_ = job;
  open_.clear();
  if (job.from == NavGrid::kNoCell || job.to == NavGrid::kNoCell) {
    Finish(false);
    return;
  }
  if (stamp_.size() != grid_.room_.size()) {
    stamp_.assign(grid_.room_.size(), 0);
    cost_.assign(grid_.room_.size(), 0.0);
    previous_.assign(grid_.room_.size(), NavGrid::kNoCell);
    search_ = 0;
  }
  ++search_;
  const auto from = static_cast<size_t>(job.from);
  stamp_[from] = search_;
  cost_[from] = 0.0;
  previous_[from] = NavGrid::kNoCell;
  open_.push_back({Estimate(job.from), job.from});
}

void PathPlanner::Finish(bool found) {
  std::vector<Point> path;
  if (found) {
    std::vector<int> cells;
    for (int cell = active_->to; cell != NavGrid::kNoCell;
         cell = previous_[static_cast<size_t>(cell)]) {
      cells.push_back(cell);
    }
    std::reverse(cells.begin(), cells.end());
    path = Straighten(cells);
  }
  done_[active_->owner] = std::move(path);
  active_.reset();
}

std::vector<Point> PathPlanner::Straighten(const std::vector<int> &cells) const {
  std::vector<Point> path;
  for (size_t at = 0; at < cells.size();) {
    const Point from = grid_.PointAt(cells[at]);
    path.push_back(from);
    size_t next = at + 1;
    while (next + 1 < cells.size() && grid_.IsClearWalk(from, grid_.PointAt(cells[next + 1]))) {
      ++next;
    }
    at = next;
  }
  return path;
}

void PathPlanner::Step(int max_expansions) {
  static constexpr std::array<std::pair<int, int>, 8> kNeighbours = {
      {{1, 0}, {-1, 0}, {0, 1}, {0, -1}, {1, 1}, {1, -1}, {-1, 1}, {-1, -1}}};
  const auto &room = grid_.room_;
  while (max_expansions > 0) {
    if (!active_) {
      if (waiting_.empty()) {
        return;
      }
      const Job job = waiting_.front();
      waiting_.pop_front();
      --max_expansions;
      Start(job);
      continue;
    }
    if (open_.empty()) {
      Finish(false);
      continue;
    }
    std::pop_heap(open_.begin(), open_.end());
    const Node node = open_.back();
    open_.pop_back();
    --max_expansions;
    if (node.cell == active_->to) {
      Finish(true);
      continue;
    }
    const double cost = cost_[static_cast<size_t>(node.cell)];
    if (node.priority > cost + Estimate(node.cell) + 1e-9) {
      continue; // reached more cheaply since
    }
    const int column = node.cell % grid_.side_;
    const int row = node.cell / grid_.side_;
    const auto is_open = [&](int c, int r) {
      return c >= 0 && r >= 0 && c < grid_.side_ && r < grid_.side_ &&
             room[static_cast<size_t>(r * grid_.side_ + c)] != 0;
    };
    for (const auto &[dx, dy] : kNeighbours) {
      if (!is_open(column + dx, row + dy) ||
          (dx != 0 && dy != 0 && (!is_open(column + dx, row) || !is_open(column, row + dy)))) {
        continue;
      }
      const int cell = (row + dy) * grid_.side_ + column + dx;
      const auto index = static_cast<size_t>(cell);
      const double step = (dx != 0 && dy != 0 ? kDiagonal : 1.0) * (room[index] == 2 ? 1.0 : kTightCost);
      if (stamp_[index] == search_ && cost_[index] <= cost + step) {
        continue;
      }
      stamp_[index] = search_;
      cost_[index] = cost + step;
      previous_[index] = node.cell;
      open_.push_back({cost_[index] + Estimate(cell), cell});
      std::push_heap(open_.begin(), open_.end());
    }
  }
}

} // namespace afps::bots
