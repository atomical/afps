#include "doctest.h"

#include <string>

#include "metrics.h"

namespace {
bool HasLine(const std::string &text, const std::string &line) {
  return ("\n" + text).find("\n" + line + "\n") != std::string::npos;
}
} // namespace

TEST_CASE("SampleWindow summarizes the newest samples") {
  SampleWindow window;
  CHECK(window.Summarize().count == 0);
  CHECK(window.Summarize().max == 0.0);

  // Pushed out by the samples below, so it only counts towards the totals.
  window.Add(1000.0);
  for (size_t i = 0; i < SampleWindow::kCapacity; ++i) {
    window.Add(static_cast<double>(i % 100 + 1));
  }
  const auto summary = window.Summarize();
  CHECK(summary.p50 == doctest::Approx(50.0));
  CHECK(summary.p95 == doctest::Approx(95.0));
  CHECK(summary.p99 == doctest::Approx(99.0));
  CHECK(summary.max == doctest::Approx(100.0));
  CHECK(summary.count == SampleWindow::kCapacity + 1);
  CHECK(summary.sum == doctest::Approx(1000.0 + 36.0 * 5050.0));
}

TEST_CASE("Metrics text uses the Prometheus format") {
  TickMetrics ticks;
  ticks.due = 120;
  ticks.run = 90;
  ticks.late = 40;
  ticks.dropped = 30;
  ticks.players = 2;
  ticks.queued_inputs = 5;
  ticks.queued_inputs_max = 4;
  ticks.duration_seconds.Add(0.25);
  TransportCounters transport;
  transport.reliable_messages_out = 3;
  transport.unreliable_bytes_out = 5000000000;
  transport.messages_in = 7;
  transport.rate_limited_messages = 1;
  transport.joins_refused_full = 6;
  MetricsGauges gauges;
  gauges.version = "v1\"\\\nx";
  gauges.uptime_seconds = 12.5;
  gauges.connections = 3;
  gauges.max_players = 16;

  const auto text = BuildMetricsText(ticks, transport, gauges);
  CHECK(HasLine(text, "afps_build_info{version=\"v1\\\"\\\\ x\"} 1"));
  CHECK(HasLine(text, "afps_uptime_seconds 12.5"));
  CHECK(HasLine(text, "# TYPE afps_ticks_run_total counter"));
  CHECK(HasLine(text, "afps_ticks_due_total 120"));
  CHECK(HasLine(text, "afps_ticks_run_total 90"));
  CHECK(HasLine(text, "afps_ticks_late_total 40"));
  CHECK(HasLine(text, "afps_ticks_dropped_total 30"));
  CHECK(HasLine(text, "afps_tick_duration_seconds{quantile=\"0.99\"} 0.25"));
  CHECK(HasLine(text, "afps_tick_duration_seconds_count 1"));
  CHECK(HasLine(text, "afps_players 2"));
  CHECK(HasLine(text, "afps_max_players 16"));
  CHECK(HasLine(text, "afps_connections 3"));
  CHECK(HasLine(text, "afps_input_queue_depth 5"));
  CHECK(HasLine(text, "afps_input_queue_depth_max 4"));
  CHECK(HasLine(text, "afps_messages_sent_total{channel=\"reliable\"} 3"));
  // Large counters stay exact.
  CHECK(HasLine(text, "afps_bytes_sent_total{channel=\"unreliable\"} 5000000000"));
  CHECK(HasLine(text, "afps_messages_received_total 7"));
  CHECK(HasLine(text, "afps_messages_rejected_total{reason=\"rate_limited\"} 1"));
  CHECK(HasLine(text, "afps_joins_refused_full_total 6"));
}

TEST_CASE("ThreadCpuSeconds advances while the thread works") {
  const double start = ThreadCpuSeconds();
  volatile double sink = 0.0;
  for (int i = 0; i < 2000000; ++i) {
    sink = sink + i;
  }
  CHECK(ThreadCpuSeconds() > start);
}
