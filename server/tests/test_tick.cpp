#include "doctest.h"
#include "tick.h"
#include "world_hit.h"

TEST_CASE("TickAccumulator advances deterministically") {
  using Clock = TickAccumulator::Clock;
  TickAccumulator accumulator(10);

  const auto t0 = Clock::time_point{};
  CHECK(accumulator.initialized() == false);
  CHECK(accumulator.Advance(t0) == 0);
  CHECK(accumulator.initialized() == true);
  CHECK(accumulator.next_tick_time() == t0 + accumulator.tick_duration());

  CHECK(accumulator.Advance(t0 + accumulator.tick_duration() / 2) == 0);
  CHECK(accumulator.Advance(t0 + accumulator.tick_duration()) == 1);
  CHECK(accumulator.Advance(t0 + accumulator.tick_duration() * 3) == 2);
  CHECK(accumulator.Advance(t0 + accumulator.tick_duration() * 6 +
                            accumulator.tick_duration() / 2) == 3);
}

TEST_CASE("TickAccumulator clamps invalid tick rate") {
  TickAccumulator accumulator(0);
  CHECK(accumulator.tick_rate() == 1);
  CHECK(accumulator.tick_duration().count() > 0);
}

TEST_CASE("TickAccumulator drops the backlog after a long stall") {
  using Clock = TickAccumulator::Clock;
  TickAccumulator accumulator(60);
  const auto t0 = Clock::time_point{};
  accumulator.Advance(t0);

  const auto resumed = t0 + std::chrono::seconds(60);
  CHECK(accumulator.max_catch_up_ticks() == 30);
  CHECK(accumulator.Advance(resumed) == 30);
  CHECK(accumulator.Advance(resumed) == 0);
  CHECK(accumulator.next_tick_time() == resumed + accumulator.tick_duration());
  CHECK(accumulator.Advance(resumed + accumulator.tick_duration()) == 1);
}

TEST_CASE("TickAccumulator reports how late it was and what it dropped") {
  using Clock = TickAccumulator::Clock;
  TickAccumulator accumulator(60);
  const auto t0 = Clock::time_point{};
  accumulator.Advance(t0);
  const auto due = accumulator.next_tick_time();

  CHECK(accumulator.Advance(due + std::chrono::milliseconds(3)) == 1);
  CHECK(accumulator.last_delay() == std::chrono::milliseconds(3));
  CHECK(accumulator.last_dropped() == 0);

  const auto next = accumulator.next_tick_time();
  CHECK(accumulator.Advance(next + accumulator.tick_duration() * 39) == 30);
  CHECK(accumulator.last_dropped() == 10);
}

TEST_CASE("TickAccumulator survives a stall longer than an int of ticks") {
  using Clock = TickAccumulator::Clock;
  TickAccumulator accumulator(1000000);
  accumulator.Advance(Clock::time_point{});
  CHECK(accumulator.Advance(Clock::time_point{} + std::chrono::hours(2)) ==
        accumulator.max_catch_up_ticks());
}

#ifdef AFPS_ENABLE_WEBRTC
TEST_CASE("mesh_only backend rejects building AABB fallback") {
  afps::server::WorldHitFallbackPolicyInput input;
  input.backend_mode = afps::server::WorldHitBackendMode::MeshOnly;
  input.aabb_hit = true;
  input.aabb_collider_id = 42;
  input.mesh_hit = false;
  CHECK_FALSE(afps::server::WorldHitAllowsAabbFallback(input));
}

TEST_CASE("mesh_only backend still permits non-building fallback") {
  afps::server::WorldHitFallbackPolicyInput input;
  input.backend_mode = afps::server::WorldHitBackendMode::MeshOnly;
  input.aabb_hit = true;
  input.aabb_collider_id = -1;
  input.mesh_hit = false;
  CHECK(afps::server::WorldHitAllowsAabbFallback(input));
}
#endif
