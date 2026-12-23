#include "udp_shaper.h"

#include <algorithm>
#include <array>

#include <arpa/inet.h>
#include <fcntl.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

namespace {
constexpr int kSocketBufferBytes = 1 << 20;

int OpenSocket(uint32_t address) {
  const int fd = socket(AF_INET, SOCK_DGRAM, 0);
  if (fd < 0) {
    return -1;
  }
  sockaddr_in local{};
  local.sin_family = AF_INET;
  local.sin_addr.s_addr = htonl(address);
  if (bind(fd, reinterpret_cast<sockaddr *>(&local), sizeof(local)) != 0 ||
      fcntl(fd, F_SETFL, O_NONBLOCK) != 0) {
    close(fd);
    return -1;
  }
  setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &kSocketBufferBytes, sizeof(kSocketBufferBytes));
  setsockopt(fd, SOL_SOCKET, SO_SNDBUF, &kSocketBufferBytes, sizeof(kSocketBufferBytes));
  return fd;
}
} // namespace

UdpShaper::UdpShaper(const NetworkConditions &conditions, uint32_t seed)
    : conditions_(conditions), rng_(seed), thread_(&UdpShaper::Run, this) {}

UdpShaper::~UdpShaper() {
  running_ = false;
  thread_.join();
  for (const auto &link : links_) {
    close(link->client_socket);
    close(link->server_socket);
  }
}

std::optional<uint16_t> UdpShaper::AddLink(const std::string &address, uint16_t port) {
  auto link = std::make_unique<Link>();
  link->server.sin_family = AF_INET;
  link->server.sin_port = htons(port);
  if (inet_pton(AF_INET, address.c_str(), &link->server.sin_addr) != 1) {
    return std::nullopt;
  }
  link->client_socket = OpenSocket(INADDR_LOOPBACK);
  link->server_socket = OpenSocket(INADDR_ANY);
  sockaddr_in local{};
  socklen_t size = sizeof(local);
  if (link->client_socket < 0 || link->server_socket < 0 ||
      getsockname(link->client_socket, reinterpret_cast<sockaddr *>(&local), &size) != 0) {
    close(link->client_socket);
    close(link->server_socket);
    return std::nullopt;
  }
  std::scoped_lock lock(mutex_);
  links_.push_back(std::move(link));
  return ntohs(local.sin_port);
}

void UdpShaper::Run() {
  std::vector<pollfd> polls;
  while (running_) {
    int timeout_ms = 20;
    {
      std::scoped_lock lock(mutex_);
      const auto now = Clock::now();
      while (!queue_.empty() && queue_.top().due <= now) {
        Deliver(queue_.top());
        queue_.pop();
      }
      if (!queue_.empty()) {
        const auto wait =
            std::chrono::ceil<std::chrono::milliseconds>(queue_.top().due - now).count();
        timeout_ms = static_cast<int>(std::min<long long>(timeout_ms, wait));
      }
      polls.clear();
      for (const auto &link : links_) {
        polls.push_back({link->client_socket, POLLIN, 0});
        polls.push_back({link->server_socket, POLLIN, 0});
      }
    }
    if (poll(polls.data(), static_cast<nfds_t>(polls.size()), timeout_ms) <= 0) {
      continue;
    }
    std::scoped_lock lock(mutex_);
    for (size_t i = 0; i < polls.size(); ++i) {
      if (polls[i].revents & POLLIN) {
        Receive(i / 2, i % 2 == 0);
      }
    }
  }
}

void UdpShaper::Receive(size_t index, bool from_client) {
  Link &link = *links_[index];
  std::array<char, 2048> buffer;
  for (;;) {
    sockaddr_in source{};
    socklen_t size = sizeof(source);
    const ssize_t received =
        recvfrom(from_client ? link.client_socket : link.server_socket, buffer.data(),
                 buffer.size(), 0, reinterpret_cast<sockaddr *>(&source), &size);
    if (received < 0) {
      return;
    }
    if (from_client) {
      link.client = source;
    }
    std::uniform_real_distribution<double> unit(0.0, 1.0);
    if (unit(rng_) < conditions_.loss) {
      continue;
    }
    const double delay_ms = conditions_.delay_ms + unit(rng_) * conditions_.jitter_ms;
    auto &last_due = link.last_due[from_client ? 0 : 1];
    last_due = std::max(last_due, Clock::now() + std::chrono::duration_cast<Clock::duration>(
                                                     std::chrono::duration<double, std::milli>(
                                                         delay_ms)));
    Packet packet{last_due, next_order_++, index, from_client,
                  std::vector<char>(buffer.begin(), buffer.begin() + received)};
    if (packet.due <= Clock::now()) {
      Deliver(packet);
    } else {
      queue_.push(std::move(packet));
    }
  }
}

void UdpShaper::Deliver(const Packet &packet) {
  const Link &link = *links_[packet.link];
  const sockaddr_in &target = packet.to_server ? link.server : link.client;
  if (target.sin_port == 0) {
    return;
  }
  sendto(packet.to_server ? link.server_socket : link.client_socket, packet.data.data(),
         packet.data.size(), 0, reinterpret_cast<const sockaddr *>(&target), sizeof(target));
}
