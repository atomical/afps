#include "thread_priority.h"

#if defined(__APPLE__)
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <mach/thread_policy.h>
#include <pthread.h>
#elif defined(__linux__)
#include <sys/resource.h>
#include <sys/syscall.h>
#include <unistd.h>
#endif

bool RaisePeriodicThreadPriority(std::chrono::nanoseconds period) {
#if defined(__APPLE__)
  mach_timebase_info_data_t timebase{};
  if (mach_timebase_info(&timebase) != KERN_SUCCESS || timebase.numer == 0) {
    return false;
  }
  const auto to_mach = [&timebase](std::chrono::nanoseconds duration) {
    return static_cast<uint32_t>(static_cast<uint64_t>(duration.count()) * timebase.denom /
                                 timebase.numer);
  };
  // Typical ticks take well under an eighth of the period. One that takes longer is not cut off,
  // but may be interrupted.
  thread_time_constraint_policy_data_t policy{};
  policy.period = to_mach(period);
  policy.computation = to_mach(period / 8);
  policy.constraint = to_mach(period / 2);
  policy.preemptible = 1;
  return thread_policy_set(pthread_mach_thread_np(pthread_self()), THREAD_TIME_CONSTRAINT_POLICY,
                           reinterpret_cast<thread_policy_t>(&policy),
                           THREAD_TIME_CONSTRAINT_POLICY_COUNT) == KERN_SUCCESS;
#elif defined(__linux__)
  (void)period;
  // On Linux the nice value belongs to the thread.
  return setpriority(PRIO_PROCESS, static_cast<id_t>(syscall(SYS_gettid)), -10) == 0;
#else
  (void)period;
  return false;
#endif
}
