#pragma once

#include <chrono>

// Asks the system to wake the calling thread on time, ahead of ordinary work. For a thread that
// does a little work every period. Best effort:
// - macOS: real-time scheduling, which needs no privileges.
// - Linux: nice -10, which needs CAP_SYS_NICE or a raised nice limit.
// Returns whether the system agreed.
bool RaisePeriodicThreadPriority(std::chrono::nanoseconds period);
