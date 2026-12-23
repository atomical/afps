#pragma once

#include <chrono>
#include <condition_variable>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "metrics.h"
#include "protocol.h"
#include "rate_limiter.h"
#include "rtc_echo.h"

struct SessionInfo {
  std::string token;
  std::string expires_at;
  std::chrono::system_clock::time_point expires_at_time;
};

struct IceCandidate {
  std::string candidate;
  std::string mid;
};

struct IceServerConfig {
  std::string url;
  std::string username;
  std::string credential;
};

struct ConnectionOffer {
  std::string connection_id;
  rtc::Description offer;
  std::vector<IceServerConfig> ice_servers;
  std::string expires_at;
};

struct InputBatch {
  std::string connection_id;
  std::vector<InputCmd> inputs;
};

struct FireRequestBatch {
  std::string connection_id;
  std::vector<FireWeaponRequest> requests;
};

struct LoadoutRequestBatch {
  std::string connection_id;
  std::vector<SetLoadoutRequest> requests;
};

struct PlayerIdentity {
  std::string nickname;
  std::string connection_nonce;
  std::string resume_nonce;
};

enum class SignalingError {
  None,
  SessionNotFound,
  SessionExpired,
  ConnectionNotFound,
  OfferTimeout,
  TooManyConnections,
  ServerFull,
  InvalidRequest
};

struct SignalingConfig {
  std::chrono::seconds session_ttl = std::chrono::seconds(900);
  std::vector<std::string> ice_servers;
  std::string turn_secret;
  std::string turn_user = "afps";
  int turn_ttl_seconds = 3600;
  double input_max_tokens = 120.0;
  double input_refill_per_second = 120.0;
  int max_invalid_inputs = 5;
  double invalid_input_decay_per_second = 0.1;
  // Rate-limited messages before the connection is closed. A client that stalls sends its backlog in
  // one burst, so this leaves room for several seconds of input and fades over time.
  int max_rate_limit_drops = 600;
  double rate_limit_drop_decay_per_second = 10.0;
  int snapshot_keyframe_interval = kSnapshotKeyframeInterval;
  uint32_t map_seed = 0;
  std::vector<std::string> allowed_character_ids;
  // Connections that have not finished the ClientHello handshake: how many one session may hold, and
  // how long each may take.
  int max_pending_connections = 4;
  std::chrono::seconds handshake_timeout = std::chrono::seconds(30);
  // A joined player who sends nothing for this long is gone. Clients send at least one message per
  // second, even from a background tab, and give up on a silent server after 4 s themselves.
  std::chrono::milliseconds silence_timeout = std::chrono::seconds(5);
  int max_players = 0; // 0 = no limit
  // UDP ports for game traffic. 0 lets the system choose.
  int udp_port_begin = 0;
  int udp_port_end = 0;
};

template <typename T>
struct SignalingResult {
  bool ok = false;
  std::optional<T> value;
  SignalingError error = SignalingError::None;
};

class SignalingStore {
public:
  explicit SignalingStore(SignalingConfig config);
  ~SignalingStore();
  SignalingStore(const SignalingStore &) = delete;
  SignalingStore &operator=(const SignalingStore &) = delete;

  SessionInfo CreateSession();
  SignalingResult<ConnectionOffer> CreateConnection(const std::string &session_token,
                                                    std::chrono::milliseconds wait);
  SignalingError ApplyAnswer(const std::string &session_token, const std::string &connection_id,
                             const std::string &sdp, const std::string &type);
  SignalingError AddRemoteCandidate(const std::string &session_token, const std::string &connection_id,
                                    const std::string &candidate, const std::string &mid);
  SignalingResult<std::vector<IceCandidate>> DrainLocalCandidates(const std::string &session_token,
                                                                  const std::string &connection_id);
  SignalingResult<std::vector<InputCmd>> DrainInputs(const std::string &session_token,
                                                     const std::string &connection_id);
  std::vector<InputBatch> DrainAllInputs();
  std::vector<FireRequestBatch> DrainAllFireRequests();
  std::vector<LoadoutRequestBatch> DrainAllLoadoutRequests();
  std::vector<std::string> ReadyConnectionIds();
  PlayerIdentity Identity(const std::string &connection_id) const;
  bool SendReliable(const std::string &connection_id, const std::vector<uint8_t> &message);
  bool SendUnreliable(const std::string &connection_id, const std::vector<uint8_t> &message);
  uint32_t NextServerMessageSeq(const std::string &connection_id);
  uint32_t LastClientMessageSeq(const std::string &connection_id);

  // Let callers rate limit only real tokens and ids instead of any string a client sends.
  bool HasSession(const std::string &session_token) const;
  bool HasConnection(const std::string &connection_id) const;
  size_t SessionCount() const;
  size_t ConnectionCount() const;
  // Connections that were closed but whose peer has not been destroyed yet.
  size_t RetiredConnectionCount() const;
  static const char *ErrorCode(SignalingError error);
  TransportCounters &counters() { return *counters_; }
  TickMetrics &tick_metrics() { return tick_metrics_; }

private:
  struct Session {
    std::string token;
    std::chrono::system_clock::time_point expires_at;
  };

  struct ConnectionState {
    explicit ConnectionState(const SignalingConfig &config)
        : invalid_inputs(config.invalid_input_decay_per_second),
          rate_limit_drops(config.rate_limit_drop_decay_per_second) {}

    std::chrono::steady_clock::time_point created_at = std::chrono::steady_clock::now();
    std::chrono::steady_clock::time_point last_message_at = created_at;
    std::string id;
    std::string session;
    std::shared_ptr<RtcEchoPeer> peer;
    std::vector<IceCandidate> local_candidates;
    std::optional<rtc::Description> local_description;
    bool channel_open = false;
    bool handshake_complete = false;
    int handshake_attempts = 0;
    std::string client_build;
    std::string nickname;
    std::string character_id;
    std::string connection_nonce;
    std::string resume_nonce;
    std::vector<InputCmd> pending_inputs;
    std::vector<FireWeaponRequest> pending_fire_requests;
    std::vector<SetLoadoutRequest> pending_loadout_requests;
    int last_input_seq = -1;
    int last_client_shot_seq = -1;
    uint32_t last_client_msg_seq = 0;
    uint32_t last_client_seq_ack = 0;
    uint32_t next_server_msg_seq = 0;
    DecayingCounter invalid_inputs;
    DecayingCounter rate_limit_drops;
    bool closed = false;
    std::mutex mutex;
    std::condition_variable cv;
  };

  bool IsSessionValidLocked(const std::string &session_token, SignalingError &error) const;
  bool HasPendingCapacityLocked(const std::string &session_token) const;
  bool IsFullLocked() const;
  // Marks the player as joined unless the server is full, in one step, so that players finishing
  // the handshake at the same time cannot exceed the limit.
  bool TryJoin(ConnectionState &connection);
  // Collects connections removed while mutex_ is held and shuts them down when it goes out of
  // scope. Declare it before taking mutex_: peers must never be closed or destroyed under the lock.
  class Reaper {
  public:
    explicit Reaper(SignalingStore &store) : store_(store) {}
    ~Reaper();
    Reaper(const Reaper &) = delete;
    Reaper &operator=(const Reaper &) = delete;

    std::vector<std::shared_ptr<ConnectionState>> removed;
    std::vector<std::shared_ptr<ConnectionState>> finished;

  private:
    SignalingStore &store_;
  };

  void PruneLocked(Reaper &reaper);
  static void ShutDown(const std::shared_ptr<ConnectionState> &connection);
  static std::string GenerateToken(size_t bytes);
  static std::string FormatUtc(std::chrono::system_clock::time_point time_point);
  rtc::Configuration BuildRtcConfig(const std::vector<IceServerConfig> &ice_servers) const;
  std::vector<IceServerConfig> BuildIceServers(std::chrono::system_clock::time_point now) const;
  void HandleClientMessage(const std::shared_ptr<ConnectionState> &connection,
                           const std::string &label, const rtc::binary &message);

  SignalingConfig config_;
  RateLimiter input_limiter_;
  // Shared with the peers, which may outlive the store by a callback.
  std::shared_ptr<TransportCounters> counters_ = std::make_shared<TransportCounters>();
  TickMetrics tick_metrics_;
  mutable std::mutex mutex_;
  std::unordered_map<std::string, Session> sessions_;
  std::unordered_map<std::string, std::shared_ptr<ConnectionState>> connections_;
  // Shut-down connections waiting for in-flight libdatachannel callbacks to let go of them, so the
  // peer is never destroyed from inside one of its own callbacks.
  std::vector<std::shared_ptr<ConnectionState>> retired_;
  std::unordered_set<std::string> allowed_character_ids_;
};
