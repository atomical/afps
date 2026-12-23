#pragma once

#include <cstddef>
#include <mutex>
#include <string>
#include <unordered_map>

class RateLimiter {
public:
  RateLimiter(double max_tokens, double refill_per_second);
  bool Allow(const std::string &key, double now_seconds);
  bool AllowNow(const std::string &key);
  size_t BucketCount();

private:
  struct Bucket {
    double tokens = 0.0;
    double last = 0.0;
    bool initialized = false;
  };

  double max_tokens_;
  double refill_per_second_;
  std::unordered_map<std::string, Bucket> buckets_;
  double last_sweep_ = 0.0;
  std::mutex mutex_;

  // Forgets keys whose bucket has refilled: a new bucket would behave the same.
  void SweepLocked(double now_seconds);
};

// Counts events and forgets them at a steady rate, so a one-off burst fades but a flood adds up.
class DecayingCounter {
public:
  explicit DecayingCounter(double decay_per_second) : decay_per_second_(decay_per_second) {}
  // Counts one event and returns the current count, rounded up.
  int Add(double now_seconds);
  int AddNow();

private:
  double decay_per_second_;
  double count_ = 0.0;
  double last_ = 0.0;
};
