#include "metrics.h"

#include <algorithm>
#include <cmath>
#include <ctime>
#include <iomanip>
#include <sstream>

namespace {
constexpr auto kRelaxed = std::memory_order_relaxed;

void Header(std::ostream &out, const char *name, const char *type, const char *help) {
  out << "# HELP " << name << " " << help << "\n# TYPE " << name << " " << type << "\n";
}

template <typename T>
void Single(std::ostream &out, const char *name, const char *type, const char *help, T value) {
  Header(out, name, type, help);
  out << name << " " << value << "\n";
}

void Quantiles(std::ostream &out, const char *name, const char *help, const SampleWindow &window) {
  const auto summary = window.Summarize();
  Header(out, name, "summary", help);
  out << name << "{quantile=\"0.5\"} " << summary.p50 << "\n"
      << name << "{quantile=\"0.95\"} " << summary.p95 << "\n"
      << name << "{quantile=\"0.99\"} " << summary.p99 << "\n"
      << name << "{quantile=\"1\"} " << summary.max << "\n"
      << name << "_sum " << summary.sum << "\n"
      << name << "_count " << summary.count << "\n";
}

std::string EscapeLabel(const std::string &value) {
  std::string out;
  for (char ch : value) {
    if (ch == '\\' || ch == '"') {
      out.push_back('\\');
    }
    out.push_back(ch == '\n' ? ' ' : ch);
  }
  return out;
}
} // namespace

void SampleWindow::Add(double value) {
  std::scoped_lock lock(mutex_);
  samples_[count_ % kCapacity] = static_cast<float>(value);
  ++count_;
  sum_ += value;
}

SampleWindow::Summary SampleWindow::Summarize() const {
  std::vector<float> sorted;
  sorted.reserve(kCapacity);
  Summary summary;
  {
    std::scoped_lock lock(mutex_);
    const auto size = static_cast<std::ptrdiff_t>(std::min<uint64_t>(count_, kCapacity));
    sorted.assign(samples_.begin(), samples_.begin() + size);
    summary.count = count_;
    summary.sum = sum_;
  }
  if (sorted.empty()) {
    return summary;
  }
  std::sort(sorted.begin(), sorted.end());
  // Nearest rank: the smallest sample with at least that share of samples at or below it.
  const auto at = [&sorted](double quantile) {
    const auto rank =
        static_cast<size_t>(std::ceil(quantile * static_cast<double>(sorted.size())));
    return static_cast<double>(sorted[rank - 1]);
  };
  summary.p50 = at(0.5);
  summary.p95 = at(0.95);
  summary.p99 = at(0.99);
  summary.max = sorted.back();
  return summary;
}

std::string BuildMetricsText(const TickMetrics &ticks, const TransportCounters &transport,
                             const MetricsGauges &gauges) {
  std::ostringstream out;
  out << std::setprecision(12);
  Header(out, "afps_build_info", "gauge", "Build version of the running server.");
  out << "afps_build_info{version=\"" << EscapeLabel(gauges.version) << "\"} 1\n";
  Single(out, "afps_uptime_seconds", "gauge", "Seconds since the server started.",
         gauges.uptime_seconds);

  Single(out, "afps_ticks_due_total", "counter", "Simulation ticks that fell due.",
         ticks.due.load(kRelaxed));
  Single(out, "afps_ticks_run_total", "counter", "Simulation ticks that ran.",
         ticks.run.load(kRelaxed));
  Single(out, "afps_ticks_late_total", "counter",
         "Ticks that started more than one tick interval after they were due.",
         ticks.late.load(kRelaxed));
  Single(out, "afps_ticks_dropped_total", "counter",
         "Ticks skipped because the server had fallen too far behind.",
         ticks.dropped.load(kRelaxed));
  Quantiles(out, "afps_tick_duration_seconds", "Wall time of recent ticks.",
            ticks.duration_seconds);
  Quantiles(out, "afps_tick_cpu_seconds", "CPU time the tick thread used in recent ticks.",
            ticks.cpu_seconds);
  Quantiles(out, "afps_tick_start_delay_seconds", "How late the tick thread woke up recently.",
            ticks.start_delay_seconds);

  Single(out, "afps_players", "gauge", "Players in the match.", ticks.players.load(kRelaxed));
  Single(out, "afps_max_players", "gauge", "Player limit, 0 for none.", gauges.max_players);
  Single(out, "afps_connections", "gauge", "Open connections, including unfinished joins.",
         gauges.connections);
  Single(out, "afps_sessions", "gauge", "Signaling sessions that have not expired.",
         gauges.sessions);
  Single(out, "afps_input_queue_depth", "gauge", "Inputs waiting to be simulated, all players.",
         ticks.queued_inputs.load(kRelaxed));
  Single(out, "afps_input_queue_depth_max", "gauge", "Longest input queue of any one player.",
         ticks.queued_inputs_max.load(kRelaxed));

  Header(out, "afps_messages_sent_total", "counter", "Data channel messages sent.");
  out << "afps_messages_sent_total{channel=\"reliable\"} "
      << transport.reliable_messages_out.load(kRelaxed)
      << "\nafps_messages_sent_total{channel=\"unreliable\"} "
      << transport.unreliable_messages_out.load(kRelaxed) << "\n";
  Header(out, "afps_bytes_sent_total", "counter",
         "Data channel payload bytes sent, without SCTP, DTLS, UDP and IP headers.");
  out << "afps_bytes_sent_total{channel=\"reliable\"} "
      << transport.reliable_bytes_out.load(kRelaxed)
      << "\nafps_bytes_sent_total{channel=\"unreliable\"} "
      << transport.unreliable_bytes_out.load(kRelaxed) << "\n";
  Single(out, "afps_send_failures_total", "counter", "Messages that could not be handed over to send.",
         transport.send_failures.load(kRelaxed));
  Single(out, "afps_messages_received_total", "counter", "Data channel messages received.",
         transport.messages_in.load(kRelaxed));
  Single(out, "afps_bytes_received_total", "counter", "Data channel payload bytes received.",
         transport.bytes_in.load(kRelaxed));
  Header(out, "afps_messages_rejected_total", "counter",
         "Received messages that were not used. Stale ones are normal packet reordering.");
  out << "afps_messages_rejected_total{reason=\"invalid\"} "
      << transport.invalid_messages.load(kRelaxed)
      << "\nafps_messages_rejected_total{reason=\"rate_limited\"} "
      << transport.rate_limited_messages.load(kRelaxed)
      << "\nafps_messages_rejected_total{reason=\"stale\"} "
      << transport.stale_messages.load(kRelaxed) << "\n";
  Single(out, "afps_joins_refused_full_total", "counter", "Joins refused because the server was full.",
         transport.joins_refused_full.load(kRelaxed));
  return out.str();
}

double ThreadCpuSeconds() {
#ifdef CLOCK_THREAD_CPUTIME_ID
  timespec now{};
  if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &now) == 0) {
    return static_cast<double>(now.tv_sec) + static_cast<double>(now.tv_nsec) * 1e-9;
  }
#endif
  return 0.0;
}
