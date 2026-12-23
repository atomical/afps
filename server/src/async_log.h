#pragma once

#include <condition_variable>
#include <cstddef>
#include <cstdio>
#include <mutex>
#include <ostream>
#include <streambuf>
#include <string>
#include <thread>

// Sends everything written to a stream to a file from a thread of its own, whole lines at a time.
//
// The simulation logs while it runs. Written directly, a log reader that stalls (a paused terminal,
// a full disk, a slow container log driver) blocks the write and with it the whole match. Here a
// line only waits in memory, and if too many wait, new ones are dropped and counted instead.
class AsyncLog : public std::streambuf {
public:
  static constexpr size_t kMaxQueuedBytes = 4 * 1024 * 1024;

  // Takes over the stream until destroyed. One at a time per process.
  AsyncLog(std::ostream &stream, std::FILE *file, size_t max_queued_bytes = kMaxQueuedBytes);
  ~AsyncLog() override;
  AsyncLog(const AsyncLog &) = delete;
  AsyncLog &operator=(const AsyncLog &) = delete;

protected:
  int_type overflow(int_type ch) override;
  std::streamsize xsputn(const char *text, std::streamsize size) override;

private:
  void Append(const char *text, size_t size);
  void Run();

  std::ostream &stream_;
  std::streambuf *previous_;
  std::FILE *file_;
  size_t max_queued_bytes_;
  std::mutex mutex_;
  std::condition_variable wake_;
  std::string queue_;
  size_t dropped_lines_ = 0;
  bool stopping_ = false;
  std::thread thread_;
};
