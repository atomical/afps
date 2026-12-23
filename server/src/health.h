#pragma once

#include <chrono>
#include <string>

struct HealthStatus {
  std::string status;
  std::string build;
  std::string utc_timestamp;
  bool https = true;
};

// The git version this server was built from, or AFPS_BUILD_VERSION at build time.
const char *BuildVersion();
std::string BuildHealthJson(const HealthStatus &status);
std::string FormatUtcTimestamp(std::chrono::system_clock::time_point time_point);
std::string NowUtcTimestamp();
