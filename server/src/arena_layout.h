#pragma once

#include <cstdint>
#include <string>
#include <utility>
#include <vector>

namespace afps::world {

// Street plan, houses and cover for the default map. Same output as
// client/src/environment/arena_layout.ts; keep both in sync. The rules are described there.
struct CoverPiece {
  std::string file;
  // Scene units from the arena centre.
  double x = 0.0;
  double y = 0.0;
  uint8_t quarter_turns = 0;
  double scale = 1.0;
};

struct ArenaLayout {
  int grid_radius = 0;
  // In pickup order: the first four carry health, the last two weapons.
  std::vector<std::pair<int, int>> houses;
  std::vector<std::pair<int, int>> roads;
  std::vector<CoverPiece> cover;
};

// Scene units per cell; 6 m once the map scale (2.5) is applied.
inline constexpr double kArenaTileSize = 2.4;
inline constexpr double kHouseScale = 1.3;

ArenaLayout PlanArena(uint32_t seed, double arena_half_size);

} // namespace afps::world
