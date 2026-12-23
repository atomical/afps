# Writes build_version.h. Runs on every build, so the version follows new commits without a
# reconfigure; the file is only touched when the version changes.
# AFPS_BUILD_VERSION in the environment wins, for builds without a git checkout (containers).
set(version "$ENV{AFPS_BUILD_VERSION}")
if (version STREQUAL "")
  execute_process(
    COMMAND git describe --tags --always --dirty
    WORKING_DIRECTORY "${SOURCE_DIR}"
    OUTPUT_VARIABLE version
    OUTPUT_STRIP_TRAILING_WHITESPACE
    ERROR_QUIET)
endif()
if (version STREQUAL "")
  set(version "unknown")
endif()
string(REGEX REPLACE "[^A-Za-z0-9._+-]" "_" version "${version}")
file(CONFIGURE OUTPUT "${OUTPUT}" CONTENT "#pragma once\n#define AFPS_BUILD_VERSION \"@version@\"\n" @ONLY)
