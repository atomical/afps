#include "doctest.h"

#include <chrono>
#include <ostream>
#include <string>
#include <thread>
#include <vector>

#ifndef _WIN32
#include <unistd.h>

#include "async_log.h"

namespace {
std::string ReadAll(int fd) {
  std::string out;
  char buffer[4096];
  for (ssize_t size = 0; (size = read(fd, buffer, sizeof(buffer))) > 0;) {
    out.append(buffer, static_cast<size_t>(size));
  }
  return out;
}
} // namespace

TEST_CASE("AsyncLog keeps lines from several threads whole") {
  int fds[2];
  REQUIRE(pipe(fds) == 0);
  std::FILE *file = fdopen(fds[1], "w");
  std::string text;
  std::thread reader([&] { text = ReadAll(fds[0]); });
  {
    std::ostream stream(nullptr);
    AsyncLog log(stream, file);
    std::vector<std::thread> writers;
    for (int writer = 0; writer < 4; ++writer) {
      writers.emplace_back([&stream] {
        for (int i = 0; i < 200; ++i) {
          stream << "a" << 1 << 'b' << "c\n";
        }
      });
    }
    for (auto &writer : writers) {
      writer.join();
    }
  }
  std::fclose(file);
  reader.join();
  close(fds[0]);
  CHECK(text.size() == 4 * 200 * 5);
  std::string expected;
  for (int i = 0; i < 800; ++i) {
    expected += "a1bc\n";
  }
  CHECK(text == expected);
}

TEST_CASE("AsyncLog never blocks the writer when nobody reads the log") {
  int fds[2];
  REQUIRE(pipe(fds) == 0);
  std::FILE *file = fdopen(fds[1], "w");
  std::string text;
  std::thread reader;
  {
    std::ostream stream(nullptr);
    AsyncLog log(stream, file, 64 * 1024);
    // Far more than the pipe and the queue hold. Written directly this would never return.
    const std::string line(1023, 'x');
    for (int i = 0; i < 2000; ++i) {
      stream << line << '\n';
    }
    reader = std::thread([&] { text = ReadAll(fds[0]); });
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
    stream << "after\n";
  }
  std::fclose(file);
  reader.join();
  close(fds[0]);
  CHECK(text.size() < 2000 * 1024);
  CHECK(text.find("log_lines_dropped") != std::string::npos);
  CHECK(text.find("\nafter\n") != std::string::npos);
}
#endif
