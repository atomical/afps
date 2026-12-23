#pragma once

#include <atomic>
#include <chrono>
#include <cstdint>
#include <memory>
#include <mutex>
#include <optional>
#include <queue>
#include <random>
#include <string>
#include <thread>
#include <vector>

#include <netinet/in.h>

struct NetworkConditions {
  double delay_ms = 0.0;  // one way
  double jitter_ms = 0.0; // added on top, evenly spread between 0 and this
  double loss = 0.0;      // share of packets dropped, each way

  bool Any() const { return delay_ms > 0.0 || jitter_ms > 0.0 || loss > 0.0; }
};

// Relays UDP between WebRTC peers and the server and delays or drops packets on the way, so that
// the real DTLS and SCTP stacks react to the conditions. Packets keep their order, like on a single
// congested link.
class UdpShaper {
public:
  UdpShaper(const NetworkConditions &conditions, uint32_t seed);
  ~UdpShaper();
  UdpShaper(const UdpShaper &) = delete;
  UdpShaper &operator=(const UdpShaper &) = delete;

  // Opens a link to an IPv4 address and returns the loopback port a client reaches it on.
  std::optional<uint16_t> AddLink(const std::string &address, uint16_t port);

private:
  using Clock = std::chrono::steady_clock;
  struct Link {
    int client_socket = -1;
    int server_socket = -1;
    sockaddr_in client{}; // learned from the client's first packet
    sockaddr_in server{};
    Clock::time_point last_due[2]{};
  };
  struct Packet {
    Clock::time_point due;
    uint64_t order = 0;
    size_t link = 0;
    bool to_server = false;
    std::vector<char> data;
    bool operator>(const Packet &other) const {
      return due != other.due ? due > other.due : order > other.order;
    }
  };

  void Run();
  void Receive(size_t index, bool from_client);
  void Deliver(const Packet &packet);

  NetworkConditions conditions_;
  std::mt19937 rng_;
  std::mutex mutex_;
  std::vector<std::unique_ptr<Link>> links_;
  std::priority_queue<Packet, std::vector<Packet>, std::greater<Packet>> queue_;
  uint64_t next_order_ = 0;
  std::atomic<bool> running_{true};
  std::thread thread_;
};
