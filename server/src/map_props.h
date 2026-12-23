#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "sim/sim.h"

namespace afps::world {

// Collision boxes for everything in the city kits that is solid but not a building. Units are the
// model's own (before placement and map scale); y is the model's z axis.
// Keep in sync with client/src/environment/map_props.ts.
struct PropColliderPart {
  double min_x = 0.0;
  double max_x = 0.0;
  double min_y = 0.0;
  double max_y = 0.0;
  double min_z = 0.0;
  double max_z = 0.0;
};

struct PropProfile {
  // Empty when a prop stops shots but is too small to walk into (cones).
  std::vector<PropColliderPart> parts;
  uint8_t surface_type = 0;
};

struct PropPlacement {
  std::string file;
  // World metres.
  double center_x = 0.0;
  double center_y = 0.0;
  double base_z = 0.0;
  // Quarter turns of three.js rotation.y; one maps (x, y) to (y, -x).
  uint8_t quarter_turns = 0;
  // Placement scale times map scale.
  double scale = 1.0;
};

// Null for files that are not solid props.
const PropProfile *FindPropProfile(const std::string &file);

std::vector<std::string> ListSolidPropFiles();

// Adds the prop's boxes, advancing next_id past the ones used.
void AppendPropColliders(afps::sim::CollisionWorld &world, const PropPlacement &placement,
                         int &next_id);

} // namespace afps::world
