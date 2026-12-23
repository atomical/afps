#include "doctest.h"

#include "rate_limiter.h"
#include "signaling.h"

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <mutex>
#include <thread>
#include <flatbuffers/flatbuffers.h>

#include "afps_protocol_generated.h"

namespace {
// Keeps ICE off the machine's other interfaces, where checks can take many seconds to succeed.
constexpr const char *kLoopback = "127.0.0.1";

rtc::Configuration LoopbackConfig() {
  rtc::Configuration config;
  config.bindAddress = kLoopback;
  return config;
}

std::vector<uint8_t> BuildClientHelloBinary(const std::string &session_token,
                                            const std::string &connection_id,
                                            const std::string &nickname = {},
                                            const std::string &character_id = {}) {
  flatbuffers::FlatBufferBuilder builder(256);
  const auto session = builder.CreateString(session_token);
  const auto connection = builder.CreateString(connection_id);
  const auto build = builder.CreateString("test");
  const auto nickname_offset = nickname.empty() ? 0 : builder.CreateString(nickname);
  const auto character_offset = character_id.empty() ? 0 : builder.CreateString(character_id);
  const auto offset = afps::protocol::CreateClientHello(builder, kProtocolVersion, session, connection, build,
                                                        nickname_offset, character_offset);
  builder.Finish(offset);
  return EncodeEnvelope(MessageType::ClientHello, builder.GetBufferPointer(), builder.GetSize(), 1, 0);
}

std::vector<uint8_t> BuildInputCmdBinary(int input_seq, uint32_t msg_seq = 2, uint32_t ack = 0) {
  flatbuffers::FlatBufferBuilder builder(256);
  const auto offset = afps::protocol::CreateInputCmd(
      builder,
      input_seq,
      1.0,
      0.0,
      0.0,
      0.0,
      0.0,
      0.0,
      0,
      false,
      true,
      false,
      false,
      false,
      false,
      false);
  builder.Finish(offset);
  return EncodeEnvelope(MessageType::InputCmd, builder.GetBufferPointer(), builder.GetSize(), msg_seq, ack);
}

std::vector<uint8_t> BuildPingBinary(double client_time_ms, uint32_t msg_seq = 4, uint32_t ack = 0) {
  flatbuffers::FlatBufferBuilder builder(64);
  const auto offset = afps::protocol::CreatePing(builder, client_time_ms);
  builder.Finish(offset);
  return EncodeEnvelope(MessageType::Ping, builder.GetBufferPointer(), builder.GetSize(), msg_seq, ack);
}

rtc::binary ToRtcBinary(const std::vector<uint8_t> &message) {
  rtc::binary out;
  out.reserve(message.size());
  for (uint8_t byte : message) {
    out.push_back(static_cast<std::byte>(byte));
  }
  return out;
}

std::vector<uint8_t> ToByteVector(const rtc::binary &message) {
  std::vector<uint8_t> out;
  out.reserve(message.size());
  for (std::byte byte : message) {
    out.push_back(static_cast<uint8_t>(byte));
  }
  return out;
}

std::vector<uint8_t> BuildFireRequestBinary(int shot_seq, uint32_t msg_seq, uint32_t ack = 0) {
  flatbuffers::FlatBufferBuilder builder(256);
  afps::protocol::FireWeaponRequestBuilder request(builder);
  request.add_client_shot_seq(shot_seq);
  request.add_dir_y(1.0);
  builder.Finish(request.Finish());
  return EncodeEnvelope(MessageType::FireWeaponRequest, builder.GetBufferPointer(), builder.GetSize(),
                        msg_seq, ack);
}

template <typename Predicate>
bool WaitUntil(Predicate predicate, std::chrono::milliseconds timeout = std::chrono::seconds(5)) {
  const auto deadline = std::chrono::steady_clock::now() + timeout;
  while (!predicate()) {
    if (std::chrono::steady_clock::now() >= deadline) {
      return false;
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(5));
  }
  return true;
}

// A real peer that completes signaling and the ClientHello handshake against a store.
class JoinedClient {
public:
  explicit JoinedClient(SignalingStore &store) : store_(store), peer_(LoopbackConfig(), false) {
    token_ = store_.CreateSession().token;
    const auto offer = store_.CreateConnection(token_, std::chrono::milliseconds(2000));
    if (!offer.ok) {
      return;
    }
    id_ = offer.value->connection_id;
    auto answer = std::make_shared<std::optional<rtc::Description>>();
    auto candidates = std::make_shared<std::vector<rtc::Candidate>>();
    auto mutex = std::make_shared<std::mutex>();
    peer_.SetCallbacks({
        [answer, mutex](const rtc::Description &description) {
          std::scoped_lock lock(*mutex);
          *answer = description;
        },
        [candidates, mutex](const rtc::Candidate &candidate) {
          std::scoped_lock lock(*mutex);
          candidates->push_back(candidate);
        },
        nullptr, nullptr, nullptr, nullptr});
    peer_.SetRemoteDescription(offer.value->offer);
    peer_.SetLocalDescription();
    WaitUntil([&] {
      std::scoped_lock lock(*mutex);
      return answer->has_value();
    });
    {
      std::scoped_lock lock(*mutex);
      if (!answer->has_value()) {
        return;
      }
      store_.ApplyAnswer(token_, id_, std::string(**answer), (*answer)->typeString());
    }
    const auto hello = BuildClientHelloBinary(token_, id_);
    bool hello_sent = false;
    joined_ = WaitUntil([&] {
      const auto local = store_.DrainLocalCandidates(token_, id_);
      if (local.ok) {
        for (const auto &candidate : *local.value) {
          server_candidates_.push_back(candidate.candidate);
          peer_.AddRemoteCandidate(rtc::Candidate(candidate.candidate, candidate.mid));
        }
      }
      std::vector<rtc::Candidate> remote;
      {
        std::scoped_lock lock(*mutex);
        remote.swap(*candidates);
      }
      for (const auto &candidate : remote) {
        store_.AddRemoteCandidate(token_, id_, candidate.candidate(), candidate.mid());
      }
      if (!hello_sent) {
        hello_sent = peer_.SendOn(kReliableChannelLabel, ToRtcBinary(hello));
      }
      return IsReady();
    });
  }

  bool joined() const { return joined_; }
  const std::string &token() const { return token_; }
  const std::vector<std::string> &server_candidates() const { return server_candidates_; }
  bool IsReady() {
    const auto ids = store_.ReadyConnectionIds();
    return std::find(ids.begin(), ids.end(), id_) != ids.end();
  }
  // Sends and waits for the store to consume the message, so arrival order is the call order.
  bool Send(const std::vector<uint8_t> &message) {
    const bool sent = peer_.SendOn(kUnreliableChannelLabel, ToRtcBinary(message));
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    return sent;
  }
  bool SendNow(const char *label, const std::vector<uint8_t> &message) {
    return peer_.SendOn(label, ToRtcBinary(message));
  }
  void Close() { peer_.Close(); }

private:
  SignalingStore &store_;
  RtcEchoPeer peer_;
  std::string token_;
  std::string id_;
  std::vector<std::string> server_candidates_;
  bool joined_ = false;
};
}  // namespace
TEST_CASE("SignalingStore creates sessions and connections") {
  SignalingConfig config;
  config.session_ttl = std::chrono::seconds(30);
  SignalingStore store(config);

  const auto session = store.CreateSession();
  CHECK(!session.token.empty());
  CHECK(store.SessionCount() == 1);

  auto result = store.CreateConnection(session.token, std::chrono::milliseconds(2000));
  CHECK(result.ok);
  REQUIRE(result.value.has_value());
  CHECK(!result.value->connection_id.empty());
  CHECK(result.value->offer.typeString() == "offer");
  CHECK(store.ConnectionCount() == 1);
}

#ifdef AFPS_ENABLE_OPENSSL
TEST_CASE("SignalingStore attaches TURN REST credentials") {
  SignalingConfig config;
  config.ice_servers = {"stun:stun.example.com:3478", "turn:turn.example.com:3478"};
  config.turn_secret = "turnsecret";
  config.turn_user = "afps";
  config.turn_ttl_seconds = 600;
  SignalingStore store(config);

  const auto session = store.CreateSession();
  auto result = store.CreateConnection(session.token, std::chrono::milliseconds(2000));
  REQUIRE(result.ok);
  REQUIRE(result.value.has_value());

  const auto &servers = result.value->ice_servers;
  REQUIRE(servers.size() == 2);
  CHECK(servers[0].username.empty());
  CHECK(servers[0].credential.empty());
  CHECK(servers[1].username.find("afps") != std::string::npos);
  CHECK_FALSE(servers[1].credential.empty());
}
#endif

TEST_CASE("SignalingStore rejects invalid sessions") {
  SignalingConfig config;
  SignalingStore store(config);

  auto result = store.CreateConnection("missing", std::chrono::milliseconds(50));
  CHECK_FALSE(result.ok);
  CHECK(result.error == SignalingError::SessionNotFound);
}

TEST_CASE("SignalingStore handles answer and candidate flow") {
  SignalingConfig config;
  SignalingStore store(config);

  const auto session = store.CreateSession();
  auto connect = store.CreateConnection(session.token, std::chrono::milliseconds(2000));
  REQUIRE(connect.ok);
  REQUIRE(connect.value.has_value());

  rtc::Configuration rtc_config;
  rtc_config.iceServers.clear();
  rtc_config.bindAddress = kLoopback;
  RtcEchoPeer remote(rtc_config, false);

  std::mutex mutex;
  std::condition_variable cv;
  std::optional<rtc::Description> answer;

  remote.SetCallbacks({
      [&](const rtc::Description &description) {
        std::scoped_lock lock(mutex);
        answer = description;
        cv.notify_all();
      },
      nullptr,
      nullptr,
      nullptr,
      nullptr,
      nullptr});

  remote.SetRemoteDescription(connect.value->offer);
  remote.SetLocalDescription();

  {
    std::unique_lock lock(mutex);
    cv.wait_for(lock, std::chrono::seconds(2), [&] { return answer.has_value(); });
  }

  REQUIRE(answer.has_value());

  const auto answer_error = store.ApplyAnswer(session.token, connect.value->connection_id,
                                              std::string(*answer), answer->typeString());
  CHECK(answer_error == SignalingError::None);

  const std::string candidate =
      "candidate:0 1 UDP 2122252543 192.0.2.1 54400 typ host";
  const auto candidate_error = store.AddRemoteCandidate(session.token, connect.value->connection_id,
                                                        candidate, "0");
  CHECK(candidate_error == SignalingError::None);

  auto drained = store.DrainLocalCandidates(session.token, connect.value->connection_id);
  CHECK(drained.ok);
  CHECK(drained.value.has_value());
}

TEST_CASE("SignalingStore treats non-actionable remote candidates as no-op") {
  SignalingConfig config;
  SignalingStore store(config);

  const auto session = store.CreateSession();
  auto connect = store.CreateConnection(session.token, std::chrono::milliseconds(2000));
  REQUIRE(connect.ok);
  REQUIRE(connect.value.has_value());

  const auto candidate_error = store.AddRemoteCandidate(session.token, connect.value->connection_id, "", "0");
  CHECK(candidate_error == SignalingError::None);

  const auto malformed_error =
      store.AddRemoteCandidate(session.token, connect.value->connection_id, "not-a-valid-candidate", "0");
  CHECK(malformed_error == SignalingError::None);
}

TEST_CASE("SignalingStore expires sessions") {
  SignalingConfig config;
  config.session_ttl = std::chrono::seconds(0);
  SignalingStore store(config);

  const auto session = store.CreateSession();
  auto result = store.CreateConnection(session.token, std::chrono::milliseconds(10));
  CHECK_FALSE(result.ok);
  CHECK((result.error == SignalingError::SessionExpired ||
         result.error == SignalingError::SessionNotFound));
}

TEST_CASE("SignalingStore queues input commands after handshake") {
  rtc::InitLogger(rtc::LogLevel::None);

  SignalingConfig config;
  config.snapshot_keyframe_interval = 7;
  config.map_seed = 777u;
  SignalingStore store(config);

  const auto session = store.CreateSession();
  auto connect = store.CreateConnection(session.token, std::chrono::milliseconds(2000));
  REQUIRE(connect.ok);
  REQUIRE(connect.value.has_value());

  rtc::Configuration rtc_config;
  rtc_config.iceServers.clear();
  rtc_config.bindAddress = kLoopback;
  RtcEchoPeer remote(rtc_config, false);

  std::mutex mutex;
  std::condition_variable cv;
  std::optional<rtc::Description> answer;
  bool server_hello = false;
  std::vector<uint8_t> server_hello_payload;
  bool input_sent = false;
  bool hello_sent = false;

  remote.SetCallbacks({
      [&](const rtc::Description &description) {
        std::scoped_lock lock(mutex);
        answer = description;
        cv.notify_all();
      },
      [&](const rtc::Candidate &candidate) {
        store.AddRemoteCandidate(session.token, connect.value->connection_id, candidate.candidate(),
                                 candidate.mid());
      },
      nullptr,
      nullptr,
      nullptr,
      [&](const std::string &label, const rtc::binary &message) {
        if (label != kReliableChannelLabel) {
          return;
        }
        const auto message_bytes = ToByteVector(message);
        DecodedEnvelope envelope;
        std::string error;
        if (!DecodeEnvelope(message_bytes, envelope, error)) {
          return;
        }
        if (envelope.header.msg_type != MessageType::ServerHello) {
          return;
        }
        std::scoped_lock lock(mutex);
        server_hello = true;
        server_hello_payload.assign(message_bytes.begin(), message_bytes.end());
        cv.notify_all();
      }});

  remote.SetRemoteDescription(connect.value->offer);
  remote.SetLocalDescription();

  {
    std::unique_lock lock(mutex);
    cv.wait_for(lock, std::chrono::seconds(2), [&] { return answer.has_value(); });
  }

  REQUIRE(answer.has_value());

  const auto answer_error = store.ApplyAnswer(session.token, connect.value->connection_id,
                                              std::string(*answer), answer->typeString());
  CHECK(answer_error == SignalingError::None);

  const auto hello = BuildClientHelloBinary(session.token, connect.value->connection_id);
  const auto input = BuildInputCmdBinary(1);

  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);
  while (std::chrono::steady_clock::now() < deadline && !input_sent) {
    auto candidates = store.DrainLocalCandidates(session.token, connect.value->connection_id);
    if (candidates.ok && candidates.value.has_value()) {
      for (const auto &candidate : *candidates.value) {
        if (candidate.mid.empty()) {
          remote.AddRemoteCandidate(rtc::Candidate(candidate.candidate));
        } else {
          remote.AddRemoteCandidate(rtc::Candidate(candidate.candidate, candidate.mid));
        }
      }
    }

    if (!hello_sent) {
      hello_sent = remote.SendOn(kReliableChannelLabel, ToRtcBinary(hello));
    }

    if (server_hello && !input_sent) {
      input_sent = remote.SendOn(kUnreliableChannelLabel, ToRtcBinary(input));
    }

    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }

  CHECK(input_sent);
  REQUIRE(!server_hello_payload.empty());
  DecodedEnvelope envelope;
  std::string error;
  REQUIRE(DecodeEnvelope(server_hello_payload, envelope, error));
  CHECK(envelope.header.msg_type == MessageType::ServerHello);
  const auto *parsed = flatbuffers::GetRoot<afps::protocol::ServerHello>(envelope.payload.data());
  CHECK(parsed->snapshot_keyframe_interval() == config.snapshot_keyframe_interval);
  CHECK(static_cast<uint32_t>(parsed->map_seed()) == config.map_seed);

  std::vector<InputBatch> batches;
  WaitUntil([&] {
    batches = store.DrainAllInputs();
    return !batches.empty();
  });
  REQUIRE(batches.size() == 1);
  CHECK(batches[0].connection_id == connect.value->connection_id);
  REQUIRE(batches[0].inputs.size() == 1);
  CHECK(batches[0].inputs[0].input_seq == 1);
  CHECK(batches[0].inputs[0].fire);

  auto drained = store.DrainInputs(session.token, connect.value->connection_id);
  CHECK(drained.ok);
  REQUIRE(drained.value.has_value());
  CHECK(drained.value->empty());
}

TEST_CASE("SignalingStore normalizes character ids in PlayerProfile") {
  rtc::InitLogger(rtc::LogLevel::None);

  SignalingConfig config;
  SignalingStore store(config);

  const auto session = store.CreateSession();
  auto connect = store.CreateConnection(session.token, std::chrono::milliseconds(2000));
  REQUIRE(connect.ok);
  REQUIRE(connect.value.has_value());

  rtc::Configuration rtc_config;
  rtc_config.iceServers.clear();
  rtc_config.bindAddress = kLoopback;
  RtcEchoPeer remote(rtc_config, false);

  std::mutex mutex;
  std::condition_variable cv;
  std::optional<rtc::Description> answer;
  std::optional<std::string> character_id;
  bool hello_sent = false;

  remote.SetCallbacks({
      [&](const rtc::Description &description) {
        std::scoped_lock lock(mutex);
        answer = description;
        cv.notify_all();
      },
      [&](const rtc::Candidate &candidate) {
        store.AddRemoteCandidate(session.token, connect.value->connection_id, candidate.candidate(),
                                 candidate.mid());
      },
      nullptr,
      nullptr,
      nullptr,
      [&](const std::string &label, const rtc::binary &message) {
        if (label != kReliableChannelLabel) {
          return;
        }
        const auto message_bytes = ToByteVector(message);
        DecodedEnvelope envelope;
        std::string error;
        if (!DecodeEnvelope(message_bytes, envelope, error)) {
          return;
        }
        if (envelope.header.msg_type != MessageType::PlayerProfile) {
          return;
        }
        const auto *parsed = flatbuffers::GetRoot<afps::protocol::PlayerProfile>(envelope.payload.data());
        if (!parsed->character_id()) {
          return;
        }
        std::scoped_lock lock(mutex);
        character_id = parsed->character_id()->str();
        cv.notify_all();
      }});

  remote.SetRemoteDescription(connect.value->offer);
  remote.SetLocalDescription();

  {
    std::unique_lock lock(mutex);
    cv.wait_for(lock, std::chrono::seconds(2), [&] { return answer.has_value(); });
  }

  REQUIRE(answer.has_value());

  const auto answer_error = store.ApplyAnswer(session.token, connect.value->connection_id,
                                              std::string(*answer), answer->typeString());
  CHECK(answer_error == SignalingError::None);

  const auto hello = BuildClientHelloBinary(session.token, connect.value->connection_id, "Ada", "bad id!");

  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);
  while (std::chrono::steady_clock::now() < deadline && !character_id.has_value()) {
    auto candidates = store.DrainLocalCandidates(session.token, connect.value->connection_id);
    if (candidates.ok && candidates.value.has_value()) {
      for (const auto &candidate : *candidates.value) {
        if (candidate.mid.empty()) {
          remote.AddRemoteCandidate(rtc::Candidate(candidate.candidate));
        } else {
          remote.AddRemoteCandidate(rtc::Candidate(candidate.candidate, candidate.mid));
        }
      }
    }

    if (!hello_sent) {
      hello_sent = remote.SendOn(kReliableChannelLabel, ToRtcBinary(hello));
    }

    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }

  REQUIRE(character_id.has_value());
  CHECK(character_id == "default");
}

TEST_CASE("SignalingStore enforces character allowlist") {
  rtc::InitLogger(rtc::LogLevel::None);

  SignalingConfig config;
  config.allowed_character_ids = {"casual-a"};
  SignalingStore store(config);

  const auto session = store.CreateSession();
  auto connect = store.CreateConnection(session.token, std::chrono::milliseconds(2000));
  REQUIRE(connect.ok);
  REQUIRE(connect.value.has_value());

  rtc::Configuration rtc_config;
  rtc_config.iceServers.clear();
  rtc_config.bindAddress = kLoopback;
  RtcEchoPeer remote(rtc_config, false);

  std::mutex mutex;
  std::condition_variable cv;
  std::optional<rtc::Description> answer;
  std::optional<std::string> character_id;
  bool hello_sent = false;

  remote.SetCallbacks({
      [&](const rtc::Description &description) {
        std::scoped_lock lock(mutex);
        answer = description;
        cv.notify_all();
      },
      [&](const rtc::Candidate &candidate) {
        store.AddRemoteCandidate(session.token, connect.value->connection_id, candidate.candidate(),
                                 candidate.mid());
      },
      nullptr,
      nullptr,
      nullptr,
      [&](const std::string &label, const rtc::binary &message) {
        if (label != kReliableChannelLabel) {
          return;
        }
        const auto message_bytes = ToByteVector(message);
        DecodedEnvelope envelope;
        std::string error;
        if (!DecodeEnvelope(message_bytes, envelope, error)) {
          return;
        }
        if (envelope.header.msg_type != MessageType::PlayerProfile) {
          return;
        }
        const auto *parsed = flatbuffers::GetRoot<afps::protocol::PlayerProfile>(envelope.payload.data());
        if (!parsed->character_id()) {
          return;
        }
        std::scoped_lock lock(mutex);
        character_id = parsed->character_id()->str();
        cv.notify_all();
      }});

  remote.SetRemoteDescription(connect.value->offer);
  remote.SetLocalDescription();

  {
    std::unique_lock lock(mutex);
    cv.wait_for(lock, std::chrono::seconds(2), [&] { return answer.has_value(); });
  }

  REQUIRE(answer.has_value());

  const auto answer_error = store.ApplyAnswer(session.token, connect.value->connection_id,
                                              std::string(*answer), answer->typeString());
  CHECK(answer_error == SignalingError::None);

  const auto hello = BuildClientHelloBinary(session.token, connect.value->connection_id, "Ada", "casual-b");

  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);
  while (std::chrono::steady_clock::now() < deadline && !character_id.has_value()) {
    auto candidates = store.DrainLocalCandidates(session.token, connect.value->connection_id);
    if (candidates.ok && candidates.value.has_value()) {
      for (const auto &candidate : *candidates.value) {
        if (candidate.mid.empty()) {
          remote.AddRemoteCandidate(rtc::Candidate(candidate.candidate));
        } else {
          remote.AddRemoteCandidate(rtc::Candidate(candidate.candidate, candidate.mid));
        }
      }
    }

    if (!hello_sent) {
      hello_sent = remote.SendOn(kReliableChannelLabel, ToRtcBinary(hello));
    }

    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }

  REQUIRE(character_id.has_value());
  CHECK(character_id == "default");
}

TEST_CASE("SignalingStore exposes ready connections and sends unreliable messages") {
  rtc::InitLogger(rtc::LogLevel::None);

  SignalingConfig config;
  SignalingStore store(config);

  const auto session = store.CreateSession();
  auto connect = store.CreateConnection(session.token, std::chrono::milliseconds(2000));
  REQUIRE(connect.ok);
  REQUIRE(connect.value.has_value());

  CHECK(store.ReadyConnectionIds().empty());
  Pong pong_payload;
  pong_payload.client_time_ms = 0.0;
  CHECK_FALSE(store.SendUnreliable(connect.value->connection_id, BuildPong(pong_payload, 1, 0)));

  rtc::Configuration rtc_config;
  rtc_config.iceServers.clear();
  rtc_config.bindAddress = kLoopback;
  RtcEchoPeer remote(rtc_config, false);

  std::mutex mutex;
  std::condition_variable cv;
  std::optional<rtc::Description> answer;
  bool server_hello = false;
  bool received = false;

  remote.SetCallbacks({
      [&](const rtc::Description &description) {
        std::scoped_lock lock(mutex);
        answer = description;
        cv.notify_all();
      },
      [&](const rtc::Candidate &candidate) {
        store.AddRemoteCandidate(session.token, connect.value->connection_id, candidate.candidate(),
                                 candidate.mid());
      },
      nullptr,
      nullptr,
      nullptr,
      [&](const std::string &label, const rtc::binary &message) {
        const auto message_bytes = ToByteVector(message);
        DecodedEnvelope envelope;
        std::string error;
        if (!DecodeEnvelope(message_bytes, envelope, error)) {
          return;
        }
        if (label == kReliableChannelLabel && envelope.header.msg_type == MessageType::ServerHello) {
          std::scoped_lock lock(mutex);
          server_hello = true;
          cv.notify_all();
          return;
        }
        if (label == kUnreliableChannelLabel && envelope.header.msg_type == MessageType::Pong) {
          std::scoped_lock lock(mutex);
          received = true;
          cv.notify_all();
        }
      }});

  remote.SetRemoteDescription(connect.value->offer);
  remote.SetLocalDescription();

  {
    std::unique_lock lock(mutex);
    cv.wait_for(lock, std::chrono::seconds(2), [&] { return answer.has_value(); });
  }

  REQUIRE(answer.has_value());

  const auto answer_error = store.ApplyAnswer(session.token, connect.value->connection_id,
                                              std::string(*answer), answer->typeString());
  CHECK(answer_error == SignalingError::None);

  const auto hello = BuildClientHelloBinary(session.token, connect.value->connection_id);

  bool hello_sent = false;
  bool sent = false;
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);

  while (std::chrono::steady_clock::now() < deadline && !received) {
    auto candidates = store.DrainLocalCandidates(session.token, connect.value->connection_id);
    if (candidates.ok && candidates.value.has_value()) {
      for (const auto &candidate : *candidates.value) {
        if (candidate.mid.empty()) {
          remote.AddRemoteCandidate(rtc::Candidate(candidate.candidate));
        } else {
          remote.AddRemoteCandidate(rtc::Candidate(candidate.candidate, candidate.mid));
        }
      }
    }

    if (!hello_sent) {
      hello_sent = remote.SendOn(kReliableChannelLabel, ToRtcBinary(hello));
    }

    {
      std::unique_lock lock(mutex);
      if (!server_hello) {
        cv.wait_for(lock, std::chrono::milliseconds(10));
      }
    }

    if (server_hello && !sent) {
      sent = store.SendUnreliable(connect.value->connection_id, BuildPong(pong_payload, 2, 1));
    }

    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }

  CHECK(sent);
  CHECK(received);

  const auto ready = store.ReadyConnectionIds();
  const bool found =
      std::find(ready.begin(), ready.end(), connect.value->connection_id) != ready.end();
  CHECK(found);
}

TEST_CASE("SignalingStore rate limits input commands") {
  rtc::InitLogger(rtc::LogLevel::None);

  SignalingConfig config;
  config.input_max_tokens = 1.0;
  config.input_refill_per_second = 0.0;
  SignalingStore store(config);

  const auto session = store.CreateSession();
  auto connect = store.CreateConnection(session.token, std::chrono::milliseconds(2000));
  REQUIRE(connect.ok);
  REQUIRE(connect.value.has_value());

  rtc::Configuration rtc_config;
  rtc_config.iceServers.clear();
  rtc_config.bindAddress = kLoopback;
  RtcEchoPeer remote(rtc_config, false);

  std::mutex mutex;
  std::condition_variable cv;
  bool server_hello = false;
  std::optional<rtc::Description> answer;

  remote.SetCallbacks({
      [&](const rtc::Description &description) {
        std::scoped_lock lock(mutex);
        answer = description;
        cv.notify_all();
      },
      [&](const rtc::Candidate &candidate) {
        store.AddRemoteCandidate(session.token, connect.value->connection_id, candidate.candidate(),
                                 candidate.mid());
      },
      nullptr,
      nullptr,
      nullptr,
      [&](const std::string &label, const rtc::binary &message) {
        if (label != kReliableChannelLabel) {
          return;
        }
        const auto message_bytes = ToByteVector(message);
        DecodedEnvelope envelope;
        std::string error;
        if (!DecodeEnvelope(message_bytes, envelope, error)) {
          return;
        }
        if (envelope.header.msg_type == MessageType::ServerHello) {
          std::scoped_lock lock(mutex);
          server_hello = true;
          cv.notify_all();
        }
      }});

  remote.SetRemoteDescription(connect.value->offer);
  remote.SetLocalDescription();

  {
    std::unique_lock lock(mutex);
    cv.wait_for(lock, std::chrono::seconds(2), [&] { return answer.has_value(); });
  }

  REQUIRE(answer.has_value());

  const auto answer_error = store.ApplyAnswer(session.token, connect.value->connection_id,
                                              std::string(*answer), answer->typeString());
  CHECK(answer_error == SignalingError::None);

  const auto hello = BuildClientHelloBinary(session.token, connect.value->connection_id);
  const auto input_one = BuildInputCmdBinary(1, 2);
  const auto input_two = BuildInputCmdBinary(2, 3);

  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);
  bool hello_sent = false;
  bool sent_one = false;
  bool sent_two = false;

  while (std::chrono::steady_clock::now() < deadline && !sent_two) {
    auto candidates = store.DrainLocalCandidates(session.token, connect.value->connection_id);
    if (candidates.ok && candidates.value.has_value()) {
      for (const auto &candidate : *candidates.value) {
        if (candidate.mid.empty()) {
          remote.AddRemoteCandidate(rtc::Candidate(candidate.candidate));
        } else {
          remote.AddRemoteCandidate(rtc::Candidate(candidate.candidate, candidate.mid));
        }
      }
    }

    if (!hello_sent) {
      hello_sent = remote.SendOn(kReliableChannelLabel, ToRtcBinary(hello));
    }

    {
      std::unique_lock lock(mutex);
      if (!server_hello) {
        cv.wait_for(lock, std::chrono::milliseconds(10));
      }
    }

    if (server_hello && !sent_one) {
      sent_one = remote.SendOn(kUnreliableChannelLabel, ToRtcBinary(input_one));
    }
    if (server_hello && sent_one && !sent_two) {
      sent_two = remote.SendOn(kUnreliableChannelLabel, ToRtcBinary(input_two));
    }
  }

  REQUIRE(server_hello);
  REQUIRE(sent_one);
  REQUIRE(sent_two);

  std::vector<InputBatch> drained;
  const auto drain_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(1);
  while (std::chrono::steady_clock::now() < drain_deadline) {
    drained = store.DrainAllInputs();
    if (!drained.empty()) {
      break;
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }

  REQUIRE(drained.size() == 1);
  REQUIRE(drained[0].inputs.size() == 1);
  CHECK(drained[0].inputs[0].input_seq == 1);
}

TEST_CASE("SignalingStore closes connection after invalid inputs") {
  rtc::InitLogger(rtc::LogLevel::None);

  SignalingConfig config;
  config.max_invalid_inputs = 1;
  SignalingStore store(config);

  const auto session = store.CreateSession();
  auto connect = store.CreateConnection(session.token, std::chrono::milliseconds(2000));
  REQUIRE(connect.ok);
  REQUIRE(connect.value.has_value());

  rtc::Configuration rtc_config;
  rtc_config.iceServers.clear();
  rtc_config.bindAddress = kLoopback;
  RtcEchoPeer remote(rtc_config, false);

  std::mutex mutex;
  std::condition_variable cv;
  std::optional<rtc::Description> answer;

  remote.SetCallbacks({
      [&](const rtc::Description &description) {
        std::scoped_lock lock(mutex);
        answer = description;
        cv.notify_all();
      },
      [&](const rtc::Candidate &candidate) {
        store.AddRemoteCandidate(session.token, connect.value->connection_id, candidate.candidate(),
                                 candidate.mid());
      },
      nullptr,
      nullptr,
      nullptr,
      nullptr});

  remote.SetRemoteDescription(connect.value->offer);
  remote.SetLocalDescription();

  {
    std::unique_lock lock(mutex);
    cv.wait_for(lock, std::chrono::seconds(2), [&] { return answer.has_value(); });
  }

  REQUIRE(answer.has_value());

  const auto answer_error = store.ApplyAnswer(session.token, connect.value->connection_id,
                                              std::string(*answer), answer->typeString());
  CHECK(answer_error == SignalingError::None);

  const auto input = BuildInputCmdBinary(1, 2);

  bool sent = false;
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
  while (std::chrono::steady_clock::now() < deadline && !sent) {
    auto candidates = store.DrainLocalCandidates(session.token, connect.value->connection_id);
    if (candidates.ok && candidates.value.has_value()) {
      for (const auto &candidate : *candidates.value) {
        if (candidate.mid.empty()) {
          remote.AddRemoteCandidate(rtc::Candidate(candidate.candidate));
        } else {
          remote.AddRemoteCandidate(rtc::Candidate(candidate.candidate, candidate.mid));
        }
      }
    }

    sent = remote.SendOn(kUnreliableChannelLabel, ToRtcBinary(input));
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }

  REQUIRE(sent);

  SignalingResult<std::vector<InputCmd>> result;
  const auto close_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
  while (std::chrono::steady_clock::now() < close_deadline) {
    result = store.DrainInputs(session.token, connect.value->connection_id);
    if (!result.ok && result.error == SignalingError::ConnectionNotFound) {
      break;
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }

  REQUIRE_FALSE(result.ok);
  CHECK(result.error == SignalingError::ConnectionNotFound);
}

TEST_CASE("SignalingStore responds to ping with pong") {
  rtc::InitLogger(rtc::LogLevel::None);

  SignalingConfig config;
  SignalingStore store(config);

  const auto session = store.CreateSession();
  auto connect = store.CreateConnection(session.token, std::chrono::milliseconds(2000));
  REQUIRE(connect.ok);
  REQUIRE(connect.value.has_value());

  rtc::Configuration rtc_config;
  rtc_config.iceServers.clear();
  rtc_config.bindAddress = kLoopback;
  RtcEchoPeer remote(rtc_config, false);

  std::mutex mutex;
  std::condition_variable cv;
  std::optional<rtc::Description> answer;
  bool server_hello = false;
  bool pong_received = false;

  remote.SetCallbacks({
      [&](const rtc::Description &description) {
        std::scoped_lock lock(mutex);
        answer = description;
        cv.notify_all();
      },
      [&](const rtc::Candidate &candidate) {
        store.AddRemoteCandidate(session.token, connect.value->connection_id, candidate.candidate(),
                                 candidate.mid());
      },
      nullptr,
      nullptr,
      nullptr,
      [&](const std::string &label, const rtc::binary &message) {
        const auto message_bytes = ToByteVector(message);
        DecodedEnvelope envelope;
        std::string error;
        if (!DecodeEnvelope(message_bytes, envelope, error)) {
          return;
        }
        if (label == kReliableChannelLabel && envelope.header.msg_type == MessageType::ServerHello) {
          std::scoped_lock lock(mutex);
          server_hello = true;
          cv.notify_all();
          return;
        }
        if (label == kUnreliableChannelLabel && envelope.header.msg_type == MessageType::Pong) {
          std::scoped_lock lock(mutex);
          pong_received = true;
          cv.notify_all();
        }
      }});

  remote.SetRemoteDescription(connect.value->offer);
  remote.SetLocalDescription();

  {
    std::unique_lock lock(mutex);
    cv.wait_for(lock, std::chrono::seconds(2), [&] { return answer.has_value(); });
  }

  REQUIRE(answer.has_value());

  const auto answer_error = store.ApplyAnswer(session.token, connect.value->connection_id,
                                              std::string(*answer), answer->typeString());
  CHECK(answer_error == SignalingError::None);

  const auto hello = BuildClientHelloBinary(session.token, connect.value->connection_id);
  const auto ping = BuildPingBinary(5.0, 4);

  bool hello_sent = false;
  bool ping_sent = false;
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);

  while (std::chrono::steady_clock::now() < deadline && !pong_received) {
    auto candidates = store.DrainLocalCandidates(session.token, connect.value->connection_id);
    if (candidates.ok && candidates.value.has_value()) {
      for (const auto &candidate : *candidates.value) {
        if (candidate.mid.empty()) {
          remote.AddRemoteCandidate(rtc::Candidate(candidate.candidate));
        } else {
          remote.AddRemoteCandidate(rtc::Candidate(candidate.candidate, candidate.mid));
        }
      }
    }

    if (!hello_sent) {
      hello_sent = remote.SendOn(kReliableChannelLabel, ToRtcBinary(hello));
    }

    {
      std::unique_lock lock(mutex);
      if (!server_hello) {
        cv.wait_for(lock, std::chrono::milliseconds(10));
      }
    }

    if (server_hello && !ping_sent) {
      ping_sent = remote.SendOn(kUnreliableChannelLabel, ToRtcBinary(ping));
    }

    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }

  CHECK(hello_sent);
  CHECK(ping_sent);
  CHECK(pong_received);
}

TEST_CASE("SignalingStore tolerates reordered unreliable messages") {
  rtc::InitLogger(rtc::LogLevel::None);
  SignalingStore store(SignalingConfig{});
  JoinedClient client(store);
  REQUIRE(client.joined());

  // Swap many more pairs than max_invalid_inputs allows invalid messages.
  uint32_t msg_seq = 2;
  int input_seq = 1;
  for (int i = 0; i < 10; ++i) {
    REQUIRE(client.Send(BuildInputCmdBinary(input_seq + 1, msg_seq + 1)));
    REQUIRE(client.Send(BuildInputCmdBinary(input_seq, msg_seq)));
    msg_seq += 2;
    input_seq += 2;
  }

  CHECK(client.IsReady());
  std::vector<int> received;
  for (const auto &batch : store.DrainAllInputs()) {
    for (const auto &input : batch.inputs) {
      received.push_back(input.input_seq);
    }
  }
  CHECK(received == std::vector<int>{2, 4, 6, 8, 10, 12, 14, 16, 18, 20});
}

TEST_CASE("SignalingStore keeps a fire request overtaken by a later input") {
  rtc::InitLogger(rtc::LogLevel::None);
  SignalingStore store(SignalingConfig{});
  JoinedClient client(store);
  REQUIRE(client.joined());

  REQUIRE(client.Send(BuildInputCmdBinary(1, 3, 40)));
  const auto late_shot = BuildFireRequestBinary(1, 2, 39);
  REQUIRE(client.Send(late_shot));
  REQUIRE(client.Send(late_shot));
  REQUIRE(client.Send(BuildFireRequestBinary(2, 4, 41)));

  std::vector<FireWeaponRequest> requests;
  WaitUntil([&] {
    for (const auto &batch : store.DrainAllFireRequests()) {
      requests.insert(requests.end(), batch.requests.begin(), batch.requests.end());
    }
    return !requests.empty() && requests.back().client_shot_seq == 2;
  });
  REQUIRE(requests.size() == 2);
  CHECK(requests[0].client_shot_seq == 1);
  // The client had already acked 40, so the late shot cannot be rewound from an older ack.
  CHECK(requests[0].server_seq_ack == 40);
  CHECK(requests[1].client_shot_seq == 2);
  CHECK(requests[1].server_seq_ack == 41);
}

TEST_CASE("SignalingStore fires a repeated shot once and recovers repeated inputs") {
  rtc::InitLogger(rtc::LogLevel::None);
  SignalingStore store(SignalingConfig{});
  JoinedClient client(store);
  REQUIRE(client.joined());

  REQUIRE(client.Send(BuildFireRequestBinary(1, 2)));
  REQUIRE(client.Send(BuildFireRequestBinary(1, 3)));
  REQUIRE(client.Send(BuildInputCmdBinary(1, 4)));
  // Inputs 2 and 3 were lost; input 4 repeats 1 to 3.
  flatbuffers::FlatBufferBuilder builder(256);
  std::vector<flatbuffers::Offset<afps::protocol::InputCmd>> recent;
  for (int seq = 1; seq <= 3; ++seq) {
    afps::protocol::InputCmdBuilder entry(builder);
    entry.add_input_seq(seq);
    recent.push_back(entry.Finish());
  }
  const auto recent_offset = builder.CreateVector(recent);
  afps::protocol::InputCmdBuilder input(builder);
  input.add_input_seq(4);
  input.add_recent(recent_offset);
  builder.Finish(input.Finish());
  REQUIRE(client.Send(EncodeEnvelope(MessageType::InputCmd, builder.GetBufferPointer(),
                                     builder.GetSize(), 6, 0)));

  std::vector<int> received;
  WaitUntil([&] {
    for (const auto &batch : store.DrainAllInputs()) {
      for (const auto &entry : batch.inputs) {
        received.push_back(entry.input_seq);
      }
    }
    return !received.empty() && received.back() == 4;
  });
  const auto fires = store.DrainAllFireRequests();
  REQUIRE(fires.size() == 1);
  CHECK(fires[0].requests.size() == 1);
  CHECK(received == std::vector<int>{1, 2, 3, 4});
}

TEST_CASE("SignalingStore keeps joined players connected after the session expires") {
  rtc::InitLogger(rtc::LogLevel::None);
  SignalingConfig config;
  config.session_ttl = std::chrono::seconds(6);
  config.silence_timeout = std::chrono::minutes(1);
  SignalingStore store(config);
  JoinedClient client(store);
  REQUIRE(client.joined());

  REQUIRE(WaitUntil(
      [&] {
        store.ReadyConnectionIds();
        return store.SessionCount() == 0;
      },
      std::chrono::seconds(10)));

  CHECK(client.IsReady());
  REQUIRE(client.Send(BuildInputCmdBinary(1, 2)));
  CHECK(store.DrainAllInputs().size() == 1);
  // The expired token still cannot be used for signaling.
  CHECK_FALSE(store.DrainInputs(client.token(), "any").ok);
}

TEST_CASE("SignalingStore removes and destroys connections whose client left") {
  rtc::InitLogger(rtc::LogLevel::None);
  SignalingStore store(SignalingConfig{});
  JoinedClient client(store);
  REQUIRE(client.joined());

  client.Close();
  CHECK(WaitUntil([&] {
    store.ReadyConnectionIds();
    return store.ConnectionCount() == 0 && store.RetiredConnectionCount() == 0;
  }));
  CHECK(store.SessionCount() == 1);
}

TEST_CASE("SignalingStore removes and destroys abandoned connections") {
  rtc::InitLogger(rtc::LogLevel::None);
  SignalingConfig config;
  config.session_ttl = std::chrono::seconds(1);
  SignalingStore store(config);
  const auto session = store.CreateSession();
  REQUIRE(store.CreateConnection(session.token, std::chrono::milliseconds(500)).ok);
  REQUIRE(store.ConnectionCount() == 1);

  CHECK(WaitUntil([&] {
    store.ReadyConnectionIds();
    return store.ConnectionCount() == 0 && store.RetiredConnectionCount() == 0;
  }));
}

TEST_CASE("SignalingStore keeps a client that sends a stalled backlog at once") {
  rtc::InitLogger(rtc::LogLevel::None);
  SignalingStore store(SignalingConfig{});
  JoinedClient client(store);
  REQUIRE(client.joined());

  // Five seconds of input.
  constexpr int kBacklog = 300;
  for (int i = 1; i <= kBacklog; ++i) {
    client.SendNow(kUnreliableChannelLabel, BuildInputCmdBinary(i, static_cast<uint32_t>(i + 1)));
  }
  std::this_thread::sleep_for(std::chrono::milliseconds(1500));
  CHECK(client.IsReady());
  store.DrainAllInputs();
  REQUIRE(client.Send(BuildInputCmdBinary(kBacklog + 1, kBacklog + 2)));
  CHECK(WaitUntil([&] { return !store.DrainAllInputs().empty(); }));
}

TEST_CASE("SignalingStore closes a client that floods inputs") {
  rtc::InitLogger(rtc::LogLevel::None);
  SignalingStore store(SignalingConfig{});
  JoinedClient client(store);
  REQUIRE(client.joined());

  int seq = 0;
  CHECK(WaitUntil([&] {
    for (int i = 0; i < 20; ++i) {
      seq += 1;
      client.SendNow(kUnreliableChannelLabel,
                     BuildInputCmdBinary(seq, static_cast<uint32_t>(seq + 1)));
    }
    return !client.IsReady();
  }, std::chrono::seconds(10)));
}

TEST_CASE("SignalingStore closes a client that keeps sending reliable messages after joining") {
  rtc::InitLogger(rtc::LogLevel::None);
  SignalingStore store(SignalingConfig{});
  JoinedClient client(store);
  REQUIRE(client.joined());

  for (int i = 0; i < 10; ++i) {
    client.SendNow(kReliableChannelLabel, {1, 2, 3});
  }
  CHECK(WaitUntil([&] { return !client.IsReady(); }));
}

TEST_CASE("SignalingStore limits unfinished connections per session") {
  rtc::InitLogger(rtc::LogLevel::None);
  SignalingConfig config;
  config.max_pending_connections = 2;
  SignalingStore store(config);
  const auto wait = std::chrono::milliseconds(2000);

  const auto session = store.CreateSession();
  REQUIRE(store.CreateConnection(session.token, wait).ok);
  REQUIRE(store.CreateConnection(session.token, wait).ok);
  const auto refused = store.CreateConnection(session.token, wait);
  CHECK_FALSE(refused.ok);
  CHECK(refused.error == SignalingError::TooManyConnections);
  CHECK(store.ConnectionCount() == 2);

  // Other sessions are unaffected.
  CHECK(store.CreateConnection(store.CreateSession().token, wait).ok);
}

TEST_CASE("SignalingStore drops connections that do not finish the handshake in time") {
  rtc::InitLogger(rtc::LogLevel::None);
  SignalingConfig config;
  config.handshake_timeout = std::chrono::seconds(4);
  config.silence_timeout = std::chrono::minutes(1);
  SignalingStore store(config);
  JoinedClient client(store);
  REQUIRE(client.joined());
  const auto session = store.CreateSession();
  REQUIRE(store.CreateConnection(session.token, std::chrono::milliseconds(2000)).ok);
  REQUIRE(store.ConnectionCount() == 2);

  CHECK(WaitUntil([&] {
    store.ReadyConnectionIds();
    return store.ConnectionCount() == 1;
  }, std::chrono::seconds(10)));
  CHECK(client.IsReady());
  CHECK(store.HasSession(session.token));
}

TEST_CASE("SignalingStore removes a joined player who has gone silent") {
  rtc::InitLogger(rtc::LogLevel::None);
  SignalingConfig config;
  config.silence_timeout = std::chrono::milliseconds(1500);
  SignalingStore store(config);
  JoinedClient client(store);
  REQUIRE(client.joined());
  // Anything at all counts, so a player who only stands and watches stays.
  const auto until = std::chrono::steady_clock::now() + std::chrono::milliseconds(3000);
  int seq = 1;
  while (std::chrono::steady_clock::now() < until) {
    ++seq;
    client.Send(BuildPingBinary(seq, seq));
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
  }
  REQUIRE(client.IsReady());

  const auto silent_from = std::chrono::steady_clock::now();
  CHECK(WaitUntil([&] { return !client.IsReady(); }, std::chrono::seconds(8)));
  CHECK(std::chrono::steady_clock::now() - silent_from > std::chrono::milliseconds(1000));
}

TEST_CASE("Default input limit leaves room for sustained fire with repeated shots") {
  // 60 inputs, 12.5 shots of the fastest weapon sent three times each, and one ping per second.
  constexpr double kMessagesPerSecond = 60.0 + 12.5 * 3.0 + 1.0;
  const SignalingConfig config;
  RateLimiter limiter(config.input_max_tokens, config.input_refill_per_second);
  int denied = 0;
  for (int i = 0; i < static_cast<int>(kMessagesPerSecond * 60.0); ++i) {
    denied += limiter.Allow("player", i / kMessagesPerSecond) ? 0 : 1;
  }
  CHECK(denied == 0);
}

TEST_CASE("The unreliable channel drops messages it cannot send in time") {
  SignalingStore store{SignalingConfig{}};
  const auto token = store.CreateSession().token;
  const auto offer = store.CreateConnection(token, std::chrono::milliseconds(2000));
  REQUIRE(offer.ok);
  const auto &id = offer.value->connection_id;

  std::mutex mutex;
  std::optional<rtc::Reliability> reliability;
  rtc::PeerConnection peer(LoopbackConfig());
  peer.onLocalDescription([&](const rtc::Description &answer) {
    store.ApplyAnswer(token, id, std::string(answer), answer.typeString());
  });
  peer.onLocalCandidate([&](const rtc::Candidate &candidate) {
    store.AddRemoteCandidate(token, id, candidate.candidate(), candidate.mid());
  });
  peer.onDataChannel([&](const std::shared_ptr<rtc::DataChannel> &channel) {
    if (channel->label() == kUnreliableChannelLabel) {
      std::scoped_lock lock(mutex);
      reliability = channel->reliability();
    }
  });
  peer.setRemoteDescription(offer.value->offer);
  CHECK(WaitUntil(
      [&] {
        if (const auto drained = store.DrainLocalCandidates(token, id); drained.ok) {
          for (const auto &candidate : *drained.value) {
            peer.addRemoteCandidate(rtc::Candidate(candidate.candidate, candidate.mid));
          }
        }
        std::scoped_lock lock(mutex);
        return reliability.has_value();
      },
      std::chrono::seconds(20)));
  peer.resetCallbacks();
  peer.close();
  REQUIRE(reliability.has_value());
  CHECK(reliability->unordered);
  REQUIRE(reliability->maxPacketLifeTime.has_value());
  CHECK(*reliability->maxPacketLifeTime == std::chrono::milliseconds(100));
}

TEST_CASE("SignalingStore refuses players beyond the limit until one leaves") {
  SignalingConfig config;
  config.max_players = 1;
  SignalingStore store(config);
  // Starts joining while there is still room, and finishes after the last slot is gone.
  const auto early_session = store.CreateSession();
  const auto early = store.CreateConnection(early_session.token, std::chrono::milliseconds(2000));
  REQUIRE(early.ok);

  JoinedClient first(store);
  REQUIRE(first.joined());

  const auto session = store.CreateSession();
  const auto refused = store.CreateConnection(session.token, std::chrono::milliseconds(2000));
  CHECK_FALSE(refused.ok);
  CHECK(refused.error == SignalingError::ServerFull);
  CHECK(std::string(SignalingStore::ErrorCode(refused.error)) == "server_full");
  CHECK(store.counters().joins_refused_full == 1);

  RtcEchoPeer late(LoopbackConfig(), false);
  std::mutex mutex;
  std::optional<rtc::Description> answer;
  std::vector<rtc::Candidate> candidates;
  std::string error_code;
  late.SetCallbacks({[&](const rtc::Description &description) {
                       std::scoped_lock lock(mutex);
                       answer = description;
                     },
                     [&](const rtc::Candidate &candidate) {
                       std::scoped_lock lock(mutex);
                       candidates.push_back(candidate);
                     },
                     nullptr, nullptr, nullptr,
                     [&](const std::string &, const rtc::binary &message) {
                       DecodedEnvelope envelope;
                       std::string error;
                       if (DecodeEnvelope(ToByteVector(message), envelope, error) &&
                           envelope.header.msg_type == MessageType::Error) {
                         std::scoped_lock lock(mutex);
                         error_code = flatbuffers::GetRoot<afps::protocol::Error>(
                                          envelope.payload.data())
                                          ->code()
                                          ->str();
                       }
                     }});
  const std::string id = early.value->connection_id;
  late.SetRemoteDescription(early.value->offer);
  late.SetLocalDescription();
  REQUIRE(WaitUntil([&] {
    std::scoped_lock lock(mutex);
    return answer.has_value();
  }));
  store.ApplyAnswer(early_session.token, id, std::string(*answer), answer->typeString());
  bool sent = false;
  CHECK(WaitUntil([&] {
    const auto local = store.DrainLocalCandidates(early_session.token, id);
    if (local.ok) {
      for (const auto &candidate : *local.value) {
        late.AddRemoteCandidate(rtc::Candidate(candidate.candidate, candidate.mid));
      }
    }
    std::scoped_lock lock(mutex);
    for (const auto &candidate : candidates) {
      store.AddRemoteCandidate(early_session.token, id, candidate.candidate(), candidate.mid());
    }
    candidates.clear();
    if (!sent) {
      sent = late.SendOn(kReliableChannelLabel,
                         ToRtcBinary(BuildClientHelloBinary(early_session.token, id)));
    }
    return error_code == "server_full";
  }));
  CHECK(store.ReadyConnectionIds().size() == 1);
  late.SetCallbacks({});

  first.Close();
  CHECK(WaitUntil([&] { return store.ReadyConnectionIds().empty(); }));
  CHECK(store.CreateConnection(session.token, std::chrono::milliseconds(2000)).ok);
}

TEST_CASE("SignalingStore keeps game traffic inside the configured ports") {
  SignalingConfig config;
  config.udp_port_begin = 42110;
  config.udp_port_end = 42119;
  SignalingStore store(config);
  JoinedClient client(store);
  REQUIRE(client.joined());
  REQUIRE_FALSE(client.server_candidates().empty());
  for (const auto &candidate : client.server_candidates()) {
    INFO(candidate);
    CHECK(candidate.find(" 4211") != std::string::npos);
  }
}

TEST_CASE("SignalingStore counts traffic and rejected messages") {
  SignalingConfig config;
  SignalingStore store(config);
  JoinedClient client(store);
  REQUIRE(client.joined());
  const auto &counters = store.counters();
  // ServerHello and the player's own profile.
  CHECK(WaitUntil([&] { return counters.reliable_messages_out == 2; }));
  CHECK(counters.reliable_bytes_out > 2 * kProtocolHeaderBytes);
  CHECK(counters.messages_in == 1);

  CHECK(client.Send(BuildInputCmdBinary(1, 5)));
  CHECK(client.Send(BuildInputCmdBinary(2, 4)));
  CHECK(client.Send(BuildFireRequestBinary(-1, 6)));
  CHECK(WaitUntil([&] { return counters.messages_in == 4; }));
  CHECK(counters.stale_messages == 1);
  CHECK(counters.invalid_messages == 1);
}
