#include "rate_limiter.h"

#include <algorithm>
#include <chrono>
#include <cmath>

namespace {
constexpr double kSweepIntervalSeconds = 1.0;

double SteadySeconds() {
  const auto now = std::chrono::steady_clock::now().time_since_epoch();
  return std::chrono::duration<double>(now).count();
}
} // namespace

RateLimiter::RateLimiter(double max_tokens, double refill_per_second)
    : max_tokens_(max_tokens), refill_per_second_(refill_per_second) {}

bool RateLimiter::Allow(const std::string &key, double now_seconds) {
  std::scoped_lock lock(mutex_);
  if (now_seconds - last_sweep_ >= kSweepIntervalSeconds) {
    SweepLocked(now_seconds);
  }
  auto &bucket = buckets_[key];
  if (!bucket.initialized) {
    bucket.tokens = max_tokens_;
    bucket.last = now_seconds;
    bucket.initialized = true;
  }

  const double elapsed = now_seconds - bucket.last;
  if (elapsed > 0.0) {
    bucket.tokens = std::min(max_tokens_, bucket.tokens + elapsed * refill_per_second_);
    bucket.last = now_seconds;
  }

  if (bucket.tokens >= 1.0) {
    bucket.tokens -= 1.0;
    return true;
  }

  return false;
}

bool RateLimiter::AllowNow(const std::string &key) {
  return Allow(key, SteadySeconds());
}

size_t RateLimiter::BucketCount() {
  std::scoped_lock lock(mutex_);
  return buckets_.size();
}

void RateLimiter::SweepLocked(double now_seconds) {
  last_sweep_ = now_seconds;
  for (auto iter = buckets_.begin(); iter != buckets_.end();) {
    const auto &bucket = iter->second;
    const double elapsed = std::max(0.0, now_seconds - bucket.last);
    if (bucket.tokens + elapsed * refill_per_second_ >= max_tokens_) {
      iter = buckets_.erase(iter);
    } else {
      ++iter;
    }
  }
}

int DecayingCounter::Add(double now_seconds) {
  const double elapsed = std::max(0.0, now_seconds - last_);
  count_ = std::max(0.0, count_ - elapsed * decay_per_second_) + 1.0;
  last_ = now_seconds;
  return static_cast<int>(std::ceil(count_ - 1e-9));
}

int DecayingCounter::AddNow() {
  return Add(SteadySeconds());
}
