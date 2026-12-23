#pragma once

#include <algorithm>
#include <array>
#include <cstddef>
#include <deque>
#include <optional>
#include <vector>

#include "protocol.h"

// Hands one client's inputs to the simulation one per tick, the way the client predicted them.
//
// The client steps its prediction once per input. Applying whatever arrived since the last tick
// steps the server a different number of times whenever arrival jitters, and each of those ticks
// becomes a correction on the client. Instead each input waits until most inputs from that client
// would have arrived, measured over the last few seconds.
//
// A tick never runs more than one simulation step, so bursts and withheld inputs gain no speed.
class InputQueue {
public:
  // Duplicates and inputs older than one already queued or simulated are ignored.
  void Push(const InputCmd &input, int tick) {
    if (input.input_seq <= newest_seq_) {
      return;
    }
    if (newest_seq_ >= 0) {
      // The client stepped lost inputs too; stand in for a few so both sides count the same steps.
      const int first_missing = std::max(newest_seq_ + 1, input.input_seq - kMaxFilledInputs);
      for (int seq = first_missing; seq < input.input_seq; ++seq) {
        InputCmd filler = input;
        filler.input_seq = seq;
        filler.jump = filler.dash = filler.grapple = filler.shield = filler.shockwave = false;
        filler.reload = false;
        filler.debug_decal_report_present = false;
        inputs_.push_back(filler);
      }
    }
    newest_seq_ = input.input_seq;
    inputs_.push_back(input);
    delays_[delay_count_ % kDelayWindow] = tick - input.input_seq;
    ++delay_count_;
    target_dirty_ = true;
  }

  // The input to simulate this tick, or nullopt when none is due and the last one should repeat.
  std::optional<InputCmd> Next(int tick) {
    if (inputs_.empty()) {
      if (started_) {
        ++repeats_;
      }
      return std::nullopt;
    }
    started_ = true;
    // Positive when the front input is older than it needs to be to ride out this client's jitter.
    const int excess = (tick - inputs_.front().input_seq) - TargetDelay();
    size_t take = 1;
    if (excess > 0) {
      ++excess_ticks_;
      int extra = 0;
      if (repeats_ > 0) {
        // The repeats already simulated this time. Folding the late inputs together undoes them.
        extra = std::min(excess, repeats_);
      } else if (excess > kMaxExcess) {
        extra = excess;
      } else if (excess_ticks_ >= kExcessPatienceTicks) {
        extra = 1;
      }
      if (extra > 0) {
        take = std::min(inputs_.size(), static_cast<size_t>(extra) + 1);
        repeats_ = std::max(0, repeats_ - static_cast<int>(take - 1));
        excess_ticks_ = 0;
      }
    } else {
      excess_ticks_ = 0;
      repeats_ = 0;
    }
    const auto end = inputs_.begin() + static_cast<std::ptrdiff_t>(take);
    const InputCmd next =
        take == 1 ? inputs_.front() : MergeTickInputs(std::vector<InputCmd>(inputs_.begin(), end));
    inputs_.erase(inputs_.begin(), end);
    return next;
  }

  size_t size() const {
    return inputs_.size();
  }

private:
  static constexpr int kMaxFilledInputs = 3;
  static constexpr size_t kDelayWindow = 240;
  static constexpr double kDelayQuantile = 0.98;
  // Never hold inputs longer than this past the fastest arrival, however bad the jitter is.
  static constexpr int kMaxHoldTicks = 5;
  static constexpr int kMaxExcess = 3;
  static constexpr int kExcessPatienceTicks = 60;

  int TargetDelay() {
    if (target_dirty_) {
      const size_t count = std::min(delay_count_, kDelayWindow);
      std::array<int, kDelayWindow> sorted;
      std::copy_n(delays_.begin(), count, sorted.begin());
      const auto end = sorted.begin() + static_cast<std::ptrdiff_t>(count);
      const auto rank = static_cast<size_t>(kDelayQuantile * static_cast<double>(count - 1));
      const auto nth = sorted.begin() + static_cast<std::ptrdiff_t>(rank);
      const int fastest = *std::min_element(sorted.begin(), end);
      std::nth_element(sorted.begin(), nth, end);
      target_ = std::min(*nth, fastest + kMaxHoldTicks);
      target_dirty_ = false;
    }
    return target_;
  }

  std::deque<InputCmd> inputs_;
  bool started_ = false;
  int newest_seq_ = -1;
  // Arrival tick minus input_seq for recent inputs; only differences between them matter.
  std::array<int, kDelayWindow> delays_{};
  size_t delay_count_ = 0;
  int target_ = 0;
  bool target_dirty_ = false;
  int repeats_ = 0;
  int excess_ticks_ = 0;
};
