#include "doctest.h"

#include "rate_limiter.h"

#include <string>

TEST_CASE("RateLimiter enforces burst and refill") {
  RateLimiter limiter(2.0, 1.0);

  CHECK(limiter.Allow("ip", 0.0));
  CHECK(limiter.Allow("ip", 0.0));
  CHECK_FALSE(limiter.Allow("ip", 0.0));
  CHECK_FALSE(limiter.Allow("ip", 0.5));
  CHECK(limiter.Allow("ip", 1.0));
}

TEST_CASE("RateLimiter isolates buckets by key") {
  RateLimiter limiter(1.0, 0.0);

  CHECK(limiter.Allow("ip-a", 0.0));
  CHECK_FALSE(limiter.Allow("ip-a", 0.0));
  CHECK(limiter.Allow("ip-b", 0.0));
}

TEST_CASE("RateLimiter forgets keys once their bucket has refilled") {
  RateLimiter limiter(2.0, 1.0);
  for (int i = 0; i < 1000; ++i) {
    limiter.Allow("key-" + std::to_string(i), 10.0);
  }
  CHECK(limiter.BucketCount() == 1000);

  CHECK(limiter.Allow("busy", 11.5));
  CHECK(limiter.Allow("busy", 11.5));
  CHECK(limiter.BucketCount() == 1);
  // A key that is still limited is not forgotten.
  CHECK(limiter.Allow("other", 12.6));
  CHECK(limiter.Allow("busy", 12.6));
  CHECK_FALSE(limiter.Allow("busy", 12.6));
}

TEST_CASE("DecayingCounter forgets bursts but adds up steady events") {
  DecayingCounter burst(10.0);
  int count = 0;
  for (int i = 0; i < 100; ++i) {
    count = burst.Add(5.0);
  }
  CHECK(count == 100);
  CHECK(burst.Add(15.0) == 1);

  // 60 events per second against a decay of 10.
  DecayingCounter flood(10.0);
  for (int i = 0; i < 600; ++i) {
    count = flood.Add(static_cast<double>(i) / 60.0);
  }
  CHECK(count >= 499);

  // Slight decay between events does not lower the count they reach.
  DecayingCounter close_together(0.1);
  for (int i = 0; i < 5; ++i) {
    count = close_together.Add(static_cast<double>(i) * 0.01);
  }
  CHECK(count == 5);
}
