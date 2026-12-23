#include "doctest.h"

#include <cmath>
#include <set>
#include <vector>

#include "spread.h"

using afps::spread::Key;
using afps::spread::SampleFor;

TEST_CASE("SipHash matches the published test vector") {
  std::vector<uint8_t> message;
  for (uint8_t i = 0; i < 15; ++i) {
    message.push_back(i);
  }
  const Key key{0x0706050403020100ULL, 0x0f0e0d0c0b0a0908ULL};
  CHECK(afps::spread::SipHash(key, message.data(), message.size()) == 0xa129ca6149be45e5ULL);
}

TEST_CASE("Spread depends on a key the client never sees") {
  CHECK(afps::spread::RandomKey().k0 != afps::spread::RandomKey().k0);
  const auto first = SampleFor({1, 2}, "shooter", 7, 3);
  CHECK(SampleFor({1, 2}, "shooter", 7, 3).radius == first.radius);
  CHECK(SampleFor({2, 2}, "shooter", 7, 3).radius != first.radius);
  CHECK(SampleFor({1, 3}, "shooter", 7, 3).radius != first.radius);
  CHECK(SampleFor({1, 2}, "shooter", 8, 3).radius != first.radius);
  CHECK(SampleFor({1, 2}, "shooter", 7, 4).radius != first.radius);
  CHECK(SampleFor({1, 2}, "other", 7, 3).radius != first.radius);
}

TEST_CASE("Spread samples cover the whole cone evenly") {
  constexpr int kShots = 20000;
  double radius = 0.0;
  double angle = 0.0;
  std::set<int> octants;
  for (int shot = 0; shot < kShots; ++shot) {
    const auto sample = SampleFor({3, 4}, "shooter", shot, 0);
    REQUIRE(sample.radius >= 0.0);
    REQUIRE(sample.radius < 1.0);
    REQUIRE(sample.angle >= 0.0);
    REQUIRE(sample.angle < 1.0);
    radius += sample.radius / kShots;
    angle += sample.angle / kShots;
    octants.insert(static_cast<int>(sample.angle * 8));
  }
  CHECK(std::abs(radius - 0.5) < 0.01);
  CHECK(std::abs(angle - 0.5) < 0.01);
  CHECK(octants.size() == 8);
}
