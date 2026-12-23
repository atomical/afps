#include "async_log.h"

#include <utility>

namespace {
// Each thread builds its own line, so lines from different threads never mix.
thread_local std::string t_line;
} // namespace

AsyncLog::AsyncLog(std::ostream &stream, std::FILE *file, size_t max_queued_bytes)
    : stream_(stream), previous_(stream.rdbuf(this)), file_(file),
      max_queued_bytes_(max_queued_bytes), thread_(&AsyncLog::Run, this) {}

AsyncLog::~AsyncLog() {
  stream_.rdbuf(previous_);
  {
    std::scoped_lock lock(mutex_);
    stopping_ = true;
  }
  wake_.notify_one();
  thread_.join();
}

AsyncLog::int_type AsyncLog::overflow(int_type ch) {
  if (!traits_type::eq_int_type(ch, traits_type::eof())) {
    const char value = traits_type::to_char_type(ch);
    Append(&value, 1);
  }
  return traits_type::not_eof(ch);
}

std::streamsize AsyncLog::xsputn(const char *text, std::streamsize size) {
  Append(text, static_cast<size_t>(size));
  return size;
}

void AsyncLog::Append(const char *text, size_t size) {
  t_line.append(text, size);
  if (t_line.empty() || t_line.back() != '\n') {
    return;
  }
  {
    std::scoped_lock lock(mutex_);
    if (queue_.size() + t_line.size() > max_queued_bytes_) {
      ++dropped_lines_;
    } else {
      queue_ += t_line;
    }
  }
  t_line.clear();
  wake_.notify_one();
}

void AsyncLog::Run() {
  std::string batch;
  for (;;) {
    size_t dropped = 0;
    {
      std::unique_lock lock(mutex_);
      wake_.wait(lock, [this] { return stopping_ || !queue_.empty(); });
      if (queue_.empty()) {
        return;
      }
      batch.clear();
      batch.swap(queue_);
      dropped = std::exchange(dropped_lines_, 0);
    }
    if (dropped > 0) {
      batch += "{\"event\":\"log_lines_dropped\",\"count\":" + std::to_string(dropped) + "}\n";
    }
    std::fwrite(batch.data(), 1, batch.size(), file_);
    std::fflush(file_);
  }
}
