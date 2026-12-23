#include "arena_layout.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <functional>
#include <limits>
#include <optional>

namespace afps::world {
namespace {
constexpr uint32_t kHouseChancePercent = 52;
constexpr int kMinHouses = 8;

constexpr double kTallFenceScale = 2.9;
constexpr double kLowFenceScale = 1.35;
constexpr double kBarrierScale = 3.0;
constexpr double kTreeScale = 2.3;
constexpr double kPlanterScale = 2.2;

constexpr const char *kFence = "fence.glb";
constexpr const char *kTreeLarge = "tree-large.glb";
constexpr const char *kTreeSmall = "tree-small.glb";
constexpr const char *kPlanter = "planter.glb";
constexpr const char *kBarrier = "roads/construction-barrier.glb";

struct TemplatePiece {
  const char *file;
  double x;
  double y;
  uint8_t quarter_turns;
  double scale;
};

const std::array<std::vector<TemplatePiece>, 5> kCoverTemplates = {{
    // Walled corner with a barrier across the open side.
    {{kFence, 0.0, -0.62, 0, kTallFenceScale},
     {kFence, -0.62, 0.06, 1, kTallFenceScale},
     {kBarrier, 0.44, 0.48, 1, kBarrierScale}},
    // Two walls to weave between.
    {{kFence, -0.14, -0.52, 0, kTallFenceScale}, {kFence, 0.14, 0.52, 0, kTallFenceScale}},
    // Trees around a planter.
    {{kTreeSmall, -0.6, -0.5, 0, kTreeScale},
     {kTreeLarge, 0.6, -0.56, 1, kTreeScale},
     {kTreeSmall, 0.56, 0.56, 1, kTreeScale},
     {kPlanter, -0.36, 0.5, 0, kPlanterScale}},
    // Road works: a chest-high line and a flank.
    {{kBarrier, -0.4, -0.5, 1, kBarrierScale},
     {kBarrier, 0.36, -0.5, 1, kBarrierScale},
     {kBarrier, 0.0, 0.5, 1, kBarrierScale},
     {kTreeLarge, -0.68, 0.6, 0, kTreeScale}},
    // Front garden: low fence, wall behind.
    {{kFence, -0.27, -0.66, 0, kLowFenceScale},
     {kFence, 0.27, -0.66, 0, kLowFenceScale},
     {kFence, 0.0, 0.5, 0, kTallFenceScale},
     {kTreeSmall, -0.62, -0.06, 0, kTreeScale}},
}};

class LayoutRng {
public:
  explicit LayoutRng(uint32_t seed) {
    uint32_t x = (seed ^ 0x9e3779b9u) * 0x85ebca6bu;
    x ^= x >> 13;
    x *= 0xc2b2ae35u;
    x ^= x >> 16;
    state_ = x == 0 ? 1u : x;
  }

  int Pick(int count) {
    uint32_t x = state_;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    state_ = x == 0 ? 1u : x;
    return static_cast<int>(state_ % static_cast<uint32_t>(count));
  }

private:
  uint32_t state_ = 1u;
};

std::pair<double, double> RotateOffset(double x, double y, int quarter_turns) {
  switch (quarter_turns) {
  case 1:
    return {y, -x};
  case 2:
    return {-x, -y};
  case 3:
    return {-y, x};
  default:
    return {x, y};
  }
}

int QuadrantOf(int x, int y) {
  return (x < 0 ? 0 : 1) + (y < 0 ? 0 : 2);
}
} // namespace

ArenaLayout PlanArena(uint32_t seed, double arena_half_size) {
  using Cell = std::pair<int, int>;
  const int radius =
      std::max(4, static_cast<int>(std::min(std::floor(arena_half_size / 6.0 - 0.5), 12.0)));
  const int size = radius * 2 + 1;
  LayoutRng rng(seed);
  std::vector<uint8_t> roads(static_cast<size_t>(size * size), 0);
  std::vector<uint8_t> is_house(static_cast<size_t>(size * size), 0);
  const auto at = [&](int x, int y) {
    return static_cast<size_t>((y + radius) * size + (x + radius));
  };
  const auto is_road = [&](int x, int y) {
    return std::abs(x) <= radius && std::abs(y) <= radius && roads[at(x, y)] == 1;
  };

  const auto pick_streets = [&]() -> std::array<int, 2> {
    const int low = -(1 + rng.Pick(radius - 1));
    const int high = 1 + rng.Pick(radius - 1);
    return {low, high - low < 3 ? high + 1 : high};
  };
  const auto columns = pick_streets();
  const auto rows = pick_streets();
  const auto lay_street = [&](const std::array<int, 2> &crossings, const auto &mark) {
    const int cut = rng.Pick(3);
    const int from = cut == 1 ? crossings[0] : -radius;
    const int to = cut == 2 ? crossings[1] : radius;
    for (int along = from; along <= to; ++along) {
      mark(along);
    }
  };
  for (const int x : columns) {
    lay_street(rows, [&](int y) { roads[at(x, y)] = 1; });
  }
  for (const int y : rows) {
    lay_street(columns, [&](int x) { roads[at(x, y)] = 1; });
  }

  const auto beside_road = [&](int x, int y) {
    return is_road(x + 1, y) || is_road(x - 1, y) || is_road(x, y + 1) || is_road(x, y - 1);
  };
  ArenaLayout layout;
  layout.grid_radius = radius;
  std::vector<Cell> lots;
  for (int y = -radius; y <= radius; ++y) {
    for (int x = -radius; x <= radius; ++x) {
      if (is_road(x, y)) {
        layout.roads.push_back({x, y});
        continue;
      }
      lots.push_back({x, y});
      const int roll = rng.Pick(100);
      if (beside_road(x, y) && roll < static_cast<int>(kHouseChancePercent)) {
        is_house[at(x, y)] = 1;
      }
    }
  }
  std::vector<Cell> street_lots;
  for (const auto &[x, y] : lots) {
    if (beside_road(x, y)) {
      street_lots.push_back({x, y});
    }
  }
  for (int quadrant = 0; quadrant < 4; ++quadrant) {
    std::vector<Cell> own;
    bool has_house = false;
    for (const auto &[x, y] : street_lots) {
      if (QuadrantOf(x, y) == quadrant) {
        own.push_back({x, y});
        has_house = has_house || is_house[at(x, y)] == 1;
      }
    }
    if (!own.empty() && !has_house) {
      const Cell cell = own[static_cast<size_t>(rng.Pick(static_cast<int>(own.size())))];
      is_house[at(cell.first, cell.second)] = 1;
    }
  }
  auto house_count = std::count(is_house.begin(), is_house.end(), uint8_t{1});
  for (const auto &[x, y] : street_lots) {
    if (house_count >= kMinHouses) {
      break;
    }
    if (is_house[at(x, y)] == 0) {
      is_house[at(x, y)] = 1;
      ++house_count;
    }
  }

  int previous = -1;
  for (const auto &[x, y] : lots) {
    if (is_house[at(x, y)] == 1) {
      continue;
    }
    const int template_count = static_cast<int>(kCoverTemplates.size());
    int index = rng.Pick(template_count);
    if (index == previous) {
      index = (index + 1) % template_count;
    }
    previous = index;
    const int turns = rng.Pick(4);
    for (const auto &piece : kCoverTemplates[static_cast<size_t>(index)]) {
      const auto [dx, dy] = RotateOffset(piece.x, piece.y, turns);
      layout.cover.push_back({piece.file, x * kArenaTileSize + dx, y * kArenaTileSize + dy,
                              static_cast<uint8_t>((piece.quarter_turns + turns) & 3),
                              piece.scale});
    }
  }

  std::vector<Cell> free;
  for (const auto &[x, y] : lots) {
    if (is_house[at(x, y)] == 1) {
      free.push_back({x, y});
    }
  }
  const auto take_nearest =
      [&](int target_x, int target_y,
          const std::function<bool(int, int)> &allowed) -> std::optional<Cell> {
    size_t best = free.size();
    int best_distance = std::numeric_limits<int>::max();
    for (size_t i = 0; i < free.size(); ++i) {
      const auto [x, y] = free[i];
      const int distance = (x - target_x) * (x - target_x) + (y - target_y) * (y - target_y);
      if (allowed(x, y) && distance < best_distance) {
        best = i;
        best_distance = distance;
      }
    }
    if (best == free.size()) {
      return std::nullopt;
    }
    const Cell cell = free[best];
    free.erase(free.begin() + static_cast<std::ptrdiff_t>(best));
    return cell;
  };
  const auto anywhere = [](int, int) { return true; };
  const int corner = radius - 1;
  for (int quadrant = 0; quadrant < 4; ++quadrant) {
    const int target_x = quadrant % 2 == 0 ? -corner : corner;
    const int target_y = quadrant < 2 ? -corner : corner;
    auto house = take_nearest(target_x, target_y,
                              [&](int x, int y) { return QuadrantOf(x, y) == quadrant; });
    if (!house) {
      house = take_nearest(target_x, target_y, anywhere);
    }
    if (house) {
      layout.houses.push_back(*house);
    }
  }
  std::vector<Cell> weapons;
  if (const auto first = take_nearest(0, 0, anywhere)) {
    weapons.push_back(*first);
    auto second = take_nearest(
        0, 0, [&](int x, int y) { return x * first->first + y * first->second <= 0; });
    if (!second) {
      second = take_nearest(0, 0, anywhere);
    }
    if (second) {
      weapons.push_back(*second);
    }
  }
  layout.houses.insert(layout.houses.end(), free.begin(), free.end());
  layout.houses.insert(layout.houses.end(), weapons.rbegin(), weapons.rend());
  return layout;
}

} // namespace afps::world
