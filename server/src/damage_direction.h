#pragma once

#include <cmath>
#include <cstdint>

#include "combat.h"
#include "protocol.h"

namespace afps::combat {

constexpr int kDamageDirectionSectors = 8;
// A blast this close underfoot has no useful direction.
constexpr double kMinDamageDirectionDistance = 0.3;

// Which eighth of the compass damage came from. The sectors are fixed in the world, so a player
// cannot narrow the direction down by turning.
inline uint8_t DamageDirection(double victim_x, double victim_y, const Vec3 &source) {
  const double dx = source.x - victim_x;
  const double dy = source.y - victim_y;
  const double distance = std::hypot(dx, dy);
  if (!std::isfinite(distance) || distance < kMinDamageDirectionDistance) {
    return kDamageDirectionUnknown;
  }
  constexpr double kSectorRadians = 2.0 * 3.14159265358979323846 / kDamageDirectionSectors;
  const double yaw = std::atan2(dx, -dy); // the same yaw that would look at the source
  const int sector = static_cast<int>(std::lround(yaw / kSectorRadians));
  return static_cast<uint8_t>((sector + kDamageDirectionSectors) % kDamageDirectionSectors);
}

} // namespace afps::combat
