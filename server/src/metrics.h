#pragma once

#include <array>
#include <atomic>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <mutex>
#include <string>
#include <vector>

// Traffic counters shared by every connection. Written from libdatachannel's threads.
struct TransportCounters {
  std::atomic<uint64_t> reliable_messages_out{0};
  std::atomic<uint64_t> reliable_bytes_out{0};
  std::atomic<uint64_t> unreliable_messages_out{0};
  std::atomic<uint64_t> unreliable_bytes_out{0};
  std::atomic<uint64_t> send_failures{0};
  std::atomic<uint64_t> messages_in{0};
  std::atomic<uint64_t> bytes_in{0};
  std::atomic<uint64_t> invalid_messages{0};
  std::atomic<uint64_t> rate_limited_messages{0};
  std::atomic<uint64_t> stale_messages{0};
  std::atomic<uint64_t> joins_refused_full{0};
};

// Quantiles over the newest samples. Add never allocates, so the tick thread can call it freely.
class SampleWindow {
public:
  static constexpr size_t kCapacity = 3600; // one minute of ticks

  struct Summary {
    double p50 = 0.0;
    double p95 = 0.0;
    double p99 = 0.0;
    double max = 0.0;
    double sum = 0.0; // of every sample ever added, like count
    uint64_t count = 0;
  };

  void Add(double value);
  Summary Summarize() const;

private:
  mutable std::mutex mutex_;
  std::array<float, kCapacity> samples_{};
  uint64_t count_ = 0;
  double sum_ = 0.0;
};

struct TickMetrics {
  std::atomic<uint64_t> due{0};
  std::atomic<uint64_t> run{0};
  std::atomic<uint64_t> late{0};
  std::atomic<uint64_t> dropped{0};
  SampleWindow duration_seconds;
  SampleWindow cpu_seconds;
  // How long after its due time a batch of ticks started.
  SampleWindow start_delay_seconds;
  std::atomic<uint64_t> players{0};
  std::atomic<uint64_t> queued_inputs{0};
  std::atomic<uint64_t> queued_inputs_max{0};
};

// Values read at scrape time instead of being counted as they happen.
struct MetricsGauges {
  std::string version;
  double uptime_seconds = 0.0;
  size_t connections = 0;
  size_t sessions = 0;
  int max_players = 0;
};

// Prometheus text exposition format, version 0.0.4.
std::string BuildMetricsText(const TickMetrics &ticks, const TransportCounters &transport,
                             const MetricsGauges &gauges);

// CPU time used by the calling thread. Next to wall time it tells slow work apart from waiting for
// a core. 0 where the platform has no such clock.
double ThreadCpuSeconds();
