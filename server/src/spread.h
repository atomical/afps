#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <random>
#include <string>

namespace afps::spread {

// Key for the weapon spread, drawn when the process starts and never sent anywhere. Everything else
// that goes into a shot's spread is known to its shooter, and each shot's trace shows where it
// went. A keyed hash keeps those traces from revealing the key; xor-ing a secret into a seed would
// not.
struct Key {
  uint64_t k0 = 0;
  uint64_t k1 = 0;
};

inline Key RandomKey() {
  std::random_device device;
  auto word = [&device] {
    return (static_cast<uint64_t>(device()) << 32) | static_cast<uint64_t>(device());
  };
  return {word(), word()};
}

// SipHash-2-4.
inline uint64_t SipHash(const Key &key, const uint8_t *data, size_t size) {
  uint64_t v0 = 0x736f6d6570736575ULL ^ key.k0;
  uint64_t v1 = 0x646f72616e646f6dULL ^ key.k1;
  uint64_t v2 = 0x6c7967656e657261ULL ^ key.k0;
  uint64_t v3 = 0x7465646279746573ULL ^ key.k1;
  auto rotl = [](uint64_t value, int bits) { return (value << bits) | (value >> (64 - bits)); };
  auto round = [&] {
    v0 += v1;
    v1 = rotl(v1, 13) ^ v0;
    v0 = rotl(v0, 32);
    v2 += v3;
    v3 = rotl(v3, 16) ^ v2;
    v0 += v3;
    v3 = rotl(v3, 21) ^ v0;
    v2 += v1;
    v1 = rotl(v1, 17) ^ v2;
    v2 = rotl(v2, 32);
  };
  auto absorb = [&](uint64_t word) {
    v3 ^= word;
    round();
    round();
    v0 ^= word;
  };
  uint64_t word = 0;
  for (size_t i = 0; i < size; ++i) {
    word |= static_cast<uint64_t>(data[i]) << (8 * (i % 8));
    if (i % 8 == 7) {
      absorb(word);
      word = 0;
    }
  }
  absorb(word | (static_cast<uint64_t>(size & 0xff) << 56));
  v2 ^= 0xff;
  for (int i = 0; i < 4; ++i) {
    round();
  }
  return v0 ^ v1 ^ v2 ^ v3;
}

struct Sample {
  double radius = 0.0; // both in [0, 1)
  double angle = 0.0;
};

inline Sample SampleFor(const Key &key, const std::string &shooter_id, int shot_seq, int slot) {
  std::string message = shooter_id;
  for (const uint32_t value : {static_cast<uint32_t>(shot_seq), static_cast<uint32_t>(slot)}) {
    for (int shift = 0; shift < 32; shift += 8) {
      message.push_back(static_cast<char>((value >> shift) & 0xff));
    }
  }
  const uint64_t hash =
      SipHash(key, reinterpret_cast<const uint8_t *>(message.data()), message.size());
  constexpr double kScale = 1.0 / 4294967296.0;
  return {static_cast<double>(hash >> 32) * kScale, static_cast<double>(hash & 0xffffffffu) * kScale};
}

} // namespace afps::spread
