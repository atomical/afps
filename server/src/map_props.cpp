#include "map_props.h"

#include <algorithm>
#include <map>

namespace afps::world {
namespace {
constexpr uint8_t kSurfaceStone = 0;
constexpr uint8_t kSurfaceMetal = 1;
constexpr uint8_t kSurfaceDirt = 2;

constexpr double kFenceHalfThickness = 0.02;
constexpr double kFenceHeight = 0.26;

// Three-sided fence: planks along both sides and across the +y end.
PropProfile ThreeSidedFence(double half_width, double half_depth) {
  constexpr double t = kFenceHalfThickness;
  return {{
              {-half_width - t, half_width + t, half_depth - t + 0.0125, half_depth + t + 0.0125,
               0.0, kFenceHeight},
              {-half_width - t, -half_width + t, -half_depth, half_depth, 0.0, kFenceHeight},
              {half_width - t, half_width + t, -half_depth, half_depth, 0.0, kFenceHeight},
          },
          kSurfaceDirt};
}

const std::map<std::string, PropProfile> &Profiles() {
  static const std::map<std::string, PropProfile> kProfiles = {
      {"tree-large.glb",
       {{{-0.026, 0.026, -0.026, 0.026, 0.0, 0.326}, {-0.08, 0.08, -0.092, 0.092, 0.326, 0.767}},
        kSurfaceDirt}},
      {"tree-small.glb",
       {{{-0.026, 0.026, -0.026, 0.026, 0.0, 0.126}, {-0.08, 0.08, -0.092, 0.092, 0.126, 0.567}},
        kSurfaceDirt}},
      {"planter.glb", {{{-0.19, 0.19, -0.14, 0.14, 0.0, 0.142}}, kSurfaceDirt}},
      {"fence.glb",
       {{{-0.2375, 0.2375, -kFenceHalfThickness, kFenceHalfThickness, 0.0, kFenceHeight}},
        kSurfaceDirt}},
      {"fence-low.glb",
       {{{-0.62, -0.58, -0.4375, 0.4, 0.0, 0.16}, {0.58, 0.62, -0.4375, 0.4, 0.0, 0.16}},
        kSurfaceDirt}},
      {"fence-1x2.glb", ThreeSidedFence(0.4, 0.2)},
      {"fence-1x3.glb", ThreeSidedFence(0.6, 0.2)},
      {"fence-1x4.glb", ThreeSidedFence(0.8, 0.2)},
      {"fence-2x2.glb", ThreeSidedFence(0.4, 0.4)},
      {"fence-2x3.glb", ThreeSidedFence(0.6, 0.4)},
      {"fence-3x2.glb", ThreeSidedFence(0.4, 0.6)},
      {"fence-3x3.glb", ThreeSidedFence(0.6, 0.6)},
      {"roads/construction-barrier.glb",
       {{{-0.045, 0.045, -0.1125, 0.1125, 0.0, 0.119}}, kSurfaceStone}},
      {"roads/construction-cone.glb", {{}, kSurfaceDirt}},
      {"roads/construction-light.glb", {{}, kSurfaceMetal}},
      {"roads/light-square.glb", {{{-0.02, 0.02, -0.02, 0.02, 0.0, 0.6}}, kSurfaceMetal}},
      {"roads/light-square-double.glb", {{{-0.02, 0.02, -0.02, 0.02, 0.0, 0.6}}, kSurfaceMetal}},
      {"roads/light-curved.glb", {{{-0.02, 0.02, -0.02, 0.02, 0.0, 0.6}}, kSurfaceMetal}},
      {"roads/road-bridge.glb",
       {{{-0.475, -0.425, -0.475, -0.425, 0.0, 0.479},
         {0.425, 0.475, -0.475, -0.425, 0.0, 0.479},
         {-0.475, -0.425, 0.425, 0.475, 0.0, 0.479},
         {0.425, 0.475, 0.425, 0.475, 0.0, 0.479},
         {-0.5, 0.5, -0.5, 0.5, 0.479, 0.51}},
        kSurfaceStone}},
  };
  return kProfiles;
}

PropColliderPart RotatePart(const PropColliderPart &part, uint8_t quarter_turns) {
  switch (quarter_turns & 3) {
  case 1:
    return {part.min_y, part.max_y, -part.max_x, -part.min_x, part.min_z, part.max_z};
  case 2:
    return {-part.max_x, -part.min_x, -part.max_y, -part.min_y, part.min_z, part.max_z};
  case 3:
    return {-part.max_y, -part.min_y, part.min_x, part.max_x, part.min_z, part.max_z};
  default:
    return part;
  }
}
} // namespace

const PropProfile *FindPropProfile(const std::string &file) {
  const auto &profiles = Profiles();
  const auto iter = profiles.find(file);
  return iter == profiles.end() ? nullptr : &iter->second;
}

std::vector<std::string> ListSolidPropFiles() {
  std::vector<std::string> files;
  for (const auto &entry : Profiles()) {
    files.push_back(entry.first);
  }
  return files;
}

void AppendPropColliders(afps::sim::CollisionWorld &world, const PropPlacement &placement,
                         int &next_id) {
  const PropProfile *profile = FindPropProfile(placement.file);
  if (!profile) {
    return;
  }
  for (const auto &raw : profile->parts) {
    const PropColliderPart part = RotatePart(raw, placement.quarter_turns);
    afps::sim::AabbCollider collider;
    collider.id = next_id++;
    collider.min_x = placement.center_x + part.min_x * placement.scale;
    collider.max_x = placement.center_x + part.max_x * placement.scale;
    collider.min_y = placement.center_y + part.min_y * placement.scale;
    collider.max_y = placement.center_y + part.max_y * placement.scale;
    collider.min_z = std::max(0.0, placement.base_z + part.min_z * placement.scale);
    collider.max_z = placement.base_z + part.max_z * placement.scale;
    collider.surface_type = profile->surface_type;
    afps::sim::AddAabbCollider(world, collider);
  }
}

} // namespace afps::world
