#include "headless_client.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <sstream>
#include <thread>

#include <flatbuffers/flatbuffers.h>
#include <nlohmann/json.hpp>

#include "afps_protocol_generated.h"
#include "httplib.h"

namespace {
namespace fbs = afps::protocol;
using json = nlohmann::json;

constexpr int kTicksPerShot = 8;    // the rifle's fire rate
constexpr int kShotSends = 3;       // the browser client sends every shot three times
constexpr size_t kRecentInputs = 3; // and repeats its last three inputs
constexpr double kEyeHeight = 1.6;
constexpr double kChestHeight = 1.0;
constexpr double kFireRange = 60.0;

rtc::binary ToRtcBinary(const std::vector<uint8_t> &message) {
  const auto *begin = reinterpret_cast<const std::byte *>(message.data());
  return rtc::binary(begin, begin + message.size());
}

std::vector<uint8_t> Finish(flatbuffers::FlatBufferBuilder &builder) {
  return {builder.GetBufferPointer(), builder.GetBufferPointer() + builder.GetSize()};
}

double NowMs() {
  return std::chrono::duration<double, std::milli>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}
} // namespace

HeadlessClient::HeadlessClient(ServerTarget target, UdpShaper *shaper, uint32_t seed)
    : target_(std::move(target)), shaper_(shaper), rng_(seed) {
  heading_ = std::uniform_real_distribution<double>(-3.14, 3.14)(rng_);
}

HeadlessClient::~HeadlessClient() {
  if (peer_) {
    peer_->SetCallbacks({});
    peer_->Close();
  }
}

std::string HeadlessClient::Join(std::chrono::seconds timeout) {
  const auto deadline = Clock::now() + timeout;
  const auto expired = [&deadline] { return Clock::now() >= deadline; };
  httplib::Client http(target_.url);
  http.set_connection_timeout(10);
  http.set_read_timeout(20);
  // Joining players share this machine's address, so the per-address limit is expected.
  const auto post = [&](const std::string &path, const json &body, bool auth, json &out) {
    httplib::Headers headers;
    if (auth) {
      headers.emplace("Authorization", "Bearer " + target_.auth_token);
    }
    for (;;) {
      const auto response = http.Post(path, headers, body.dump(), "application/json");
      if (response && response->status == 200) {
        out = json::parse(response->body, nullptr, false);
        return std::string();
      }
      if (!response || response->status != 429 || expired()) {
        return path + ": " +
               (response ? std::to_string(response->status) + " " + response->body
                         : httplib::to_string(response.error()));
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(250));
    }
  };

  json session;
  json offer;
  if (auto error = post("/session", json::object(), true, session); !error.empty()) {
    return error;
  }
  const std::string token = session.at("sessionToken");
  if (auto error = post("/webrtc/connect", {{"sessionToken", token}}, false, offer);
      !error.empty()) {
    return error;
  }
  id_ = offer.at("connectionId");

  std::optional<std::string> answer;
  peer_ = std::make_shared<RtcEchoPeer>(rtc::Configuration{}, false);
  peer_->SetCallbacks({[&](const rtc::Description &description) {
                         std::scoped_lock lock(mutex_);
                         answer = std::string(description);
                       },
                       nullptr, nullptr, nullptr, nullptr, nullptr});
  rtc::Description description(std::string(offer.at("offer").at("sdp")), "offer");
  const auto offered_candidates = description.extractCandidates();
  peer_->SetRemoteDescription(description);
  peer_->SetLocalDescription();
  for (;;) {
    {
      std::scoped_lock lock(mutex_);
      if (answer) {
        break;
      }
    }
    if (expired()) {
      return "no local description";
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(5));
  }
  peer_->SetCallbacks({nullptr, nullptr, nullptr,
                       [this] {
                         std::scoped_lock lock(mutex_);
                         closed_ = true;
                       },
                       nullptr,
                       [this](const std::string &, const rtc::binary &message) {
                         OnMessage(message);
                       }});

  // The server never learns this client's own addresses, only the path through the shaper.
  std::string sdp;
  {
    std::scoped_lock lock(mutex_);
    std::istringstream lines(*answer);
    for (std::string line; std::getline(lines, line);) {
      if (line.rfind("a=candidate", 0) != 0) {
        sdp += line + "\n";
      }
    }
  }
  json ignored;
  if (auto error = post("/webrtc/answer",
                        {{"sessionToken", token},
                         {"connectionId", id_},
                         {"answer", {{"type", "answer"}, {"sdp", sdp}}}},
                        false, ignored);
      !error.empty()) {
    return error;
  }
  for (const auto &candidate : offered_candidates) {
    AddServerCandidate(candidate.candidate(), candidate.mid());
  }

  bool hello_sent = false;
  auto next_poll = Clock::now();
  while (!expired()) {
    if (!link_added_ && Clock::now() >= next_poll) {
      next_poll = Clock::now() + std::chrono::milliseconds(200);
      const auto response =
          http.Get("/webrtc/candidates?sessionToken=" + token + "&connectionId=" + id_);
      if (response && response->status == 200) {
        const auto body = json::parse(response->body);
        for (const auto &entry : body.at("candidates")) {
          AddServerCandidate(entry.at("candidate"), entry.at("sdpMid"));
        }
      }
    }
    if (!hello_sent) {
      flatbuffers::FlatBufferBuilder builder;
      const auto session_token = builder.CreateString(token);
      const auto connection_id = builder.CreateString(id_);
      const auto build = builder.CreateString("loadtest");
      builder.Finish(fbs::CreateClientHello(builder, target_.protocol_version, session_token,
                                            connection_id, build));
      hello_sent = SendMessage(kReliableChannelLabel, MessageType::ClientHello, Finish(builder));
    }
    {
      std::scoped_lock lock(mutex_);
      if (!refused_.empty()) {
        return refused_;
      }
      if (hello_received_ && newest_tick_at_ != Clock::time_point{}) {
        return {};
      }
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }
  return "timed out joining";
}

void HeadlessClient::AddServerCandidate(const std::string &candidate, const std::string &mid) {
  if (link_added_) {
    return;
  }
  // candidate:<foundation> <component> <transport> <priority> <address> <port> typ <type> ...
  std::istringstream in(candidate);
  std::string foundation, component, transport, priority, address, port;
  in >> foundation >> component >> transport >> priority >> address >> port;
  std::transform(transport.begin(), transport.end(), transport.begin(), ::tolower);
  if (transport != "udp" || address.find('.') == std::string::npos) {
    return;
  }
  std::string reachable = candidate;
  if (shaper_) {
    const auto relay = shaper_->AddLink(address, static_cast<uint16_t>(std::stoi(port)));
    if (!relay) {
      return;
    }
    reachable = "candidate:1 1 UDP 2122317823 127.0.0.1 " + std::to_string(*relay) + " typ host";
  }
  link_added_ = true;
  peer_->AddRemoteCandidate(rtc::Candidate(reachable, mid));
}

bool HeadlessClient::SendMessage(const char *label, MessageType type,
                                 const std::vector<uint8_t> &payload) {
  uint32_t ack = 0;
  {
    std::scoped_lock lock(mutex_);
    ack = newest_server_seq_;
  }
  const auto message = EncodeEnvelope(type, payload.data(), payload.size(), next_seq_ + 1, ack,
                                      static_cast<uint16_t>(target_.protocol_version));
  if (!peer_->SendOn(label, ToRtcBinary(message))) {
    return false;
  }
  ++next_seq_;
  std::scoped_lock lock(mutex_);
  stats_.messages_out += 1;
  stats_.bytes_out += message.size();
  return true;
}

template <typename T> void HeadlessClient::OnSnapshot(const T &snapshot, int base_tick, int mask) {
  if (!snapshot.client_id()) {
    return;
  }
  const bool keyframe = base_tick < 0;
  const int tick = snapshot.server_tick();
  auto &player = players_[snapshot.client_id()->str()];
  if (keyframe) {
    player.keyframe_tick = std::max(player.keyframe_tick, tick);
  } else if (player.keyframe_tick != base_tick) {
    stats_.deltas_without_keyframe += 1;
  }
  if (tick > stats_.last_tick) {
    const auto now = Clock::now();
    if (stats_.last_tick >= 0) {
      stats_.snapshot_gaps_ms.push_back(
          std::chrono::duration<double, std::milli>(now - newest_tick_at_).count());
    } else {
      stats_.first_tick = tick;
    }
    stats_.last_tick = tick;
    newest_tick_at_ = now;
  }
  if (tick < player.newest_tick) {
    return;
  }
  player.newest_tick = tick;
  player.seen_at = Clock::now();
  if (mask & kSnapshotMaskPosX) player.position.x = snapshot.pos_x();
  if (mask & kSnapshotMaskPosY) player.position.y = snapshot.pos_y();
  if (mask & kSnapshotMaskPosZ) player.position.z = snapshot.pos_z();
  if (mask & kSnapshotMaskHealth) player.health = snapshot.health();
  if (mask & kSnapshotMaskKills) player.kills = snapshot.kills();
  if (mask & kSnapshotMaskDeaths) player.deaths = snapshot.deaths();
}

void HeadlessClient::OnMessage(const rtc::binary &message) {
  std::vector<uint8_t> bytes(message.size());
  std::transform(message.begin(), message.end(), bytes.begin(),
                 [](std::byte byte) { return static_cast<uint8_t>(byte); });
  DecodedEnvelope envelope;
  std::string error;
  if (!DecodeEnvelope(bytes, envelope, error)) {
    return;
  }
  std::scoped_lock lock(mutex_);
  newest_server_seq_ = std::max(newest_server_seq_, envelope.header.msg_seq);
  const auto type = envelope.header.msg_type;
  stats_.messages_in[type] += 1;
  stats_.bytes_in[type] += bytes.size();
  const uint8_t *payload = envelope.payload.data();
  switch (type) {
  case MessageType::ServerHello:
    hello_received_ = true;
    break;
  case MessageType::Error: {
    const auto *refusal = flatbuffers::GetRoot<fbs::Error>(payload);
    refused_ = refusal->code() ? refusal->code()->str() : "refused";
    break;
  }
  case MessageType::StateSnapshot:
    OnSnapshot(*flatbuffers::GetRoot<fbs::StateSnapshot>(payload), -1, kSnapshotMaskAll);
    stats_.largest_snapshot_message = std::max<uint64_t>(stats_.largest_snapshot_message, bytes.size());
    break;
  case MessageType::StateSnapshotDelta: {
    const auto *delta = flatbuffers::GetRoot<fbs::StateSnapshotDelta>(payload);
    OnSnapshot(*delta, delta->base_tick(), delta->mask());
    stats_.largest_snapshot_message = std::max<uint64_t>(stats_.largest_snapshot_message, bytes.size());
    break;
  }
  case MessageType::SnapshotBatch: {
    const auto *batch = flatbuffers::GetRoot<fbs::SnapshotBatch>(payload);
    if (batch->keyframes()) {
      for (const auto *keyframe : *batch->keyframes()) {
        OnSnapshot(*keyframe, -1, kSnapshotMaskAll);
      }
    }
    if (batch->deltas()) {
      for (const auto *delta : *batch->deltas()) {
        OnSnapshot(*delta, delta->base_tick(), delta->mask());
      }
    }
    stats_.largest_snapshot_message = std::max<uint64_t>(stats_.largest_snapshot_message, bytes.size());
    break;
  }
  case MessageType::Pong:
    stats_.rtt_ms.push_back(NowMs() - flatbuffers::GetRoot<fbs::Pong>(payload)->client_time_ms());
    break;
  default:
    break;
  }
}

std::vector<uint8_t> HeadlessClient::BuildInput(double yaw, double pitch, bool fire) {
  InputCmd input;
  input.input_seq = ++input_seq_;
  input.move_y = 1.0;
  input.view_yaw = yaw;
  input.view_pitch = pitch;
  input.fire = fire;
  input.sprint = input_seq_ % 240 < 120;
  input.jump = input_seq_ % 90 == 0;

  flatbuffers::FlatBufferBuilder builder;
  const auto encode = [&builder](const InputCmd &cmd,
                                 flatbuffers::Offset<flatbuffers::Vector<
                                     flatbuffers::Offset<fbs::InputCmd>>> recent = 0) {
    fbs::InputCmdBuilder out(builder);
    out.add_input_seq(cmd.input_seq);
    out.add_move_y(cmd.move_y);
    out.add_view_yaw(cmd.view_yaw);
    out.add_view_pitch(cmd.view_pitch);
    out.add_fire(cmd.fire);
    out.add_sprint(cmd.sprint);
    out.add_jump(cmd.jump);
    if (!recent.IsNull()) {
      out.add_recent(recent);
    }
    return out.Finish();
  };
  std::vector<flatbuffers::Offset<fbs::InputCmd>> recent;
  for (const auto &cmd : recent_) {
    recent.push_back(encode(cmd));
  }
  const auto recent_offset = builder.CreateVector(recent);
  builder.Finish(encode(input, recent_offset));
  recent_.push_back(input);
  if (recent_.size() > kRecentInputs) {
    recent_.erase(recent_.begin());
  }
  return Finish(builder);
}

void HeadlessClient::Tick() {
  if (--turn_in_ <= 0) {
    turn_in_ = std::uniform_int_distribution<int>(30, 180)(rng_);
    heading_ += std::uniform_real_distribution<double>(-1.5, 1.5)(rng_);
  }
  double yaw = heading_;
  double pitch = 0.0;
  bool fire = false;
  afps::combat::Vec3 origin{};
  int newest_tick = -1;
  {
    std::scoped_lock lock(mutex_);
    newest_tick = stats_.last_tick;
    const auto self = players_.find(id_);
    if (self != players_.end() && self->second.health > 0.0) {
      origin = self->second.position;
      origin.z += kEyeHeight;
      double nearest = kFireRange;
      for (const auto &[id, other] : players_) {
        if (id == id_ || other.health <= 0.0 ||
            Clock::now() - other.seen_at > std::chrono::seconds(1)) {
          continue;
        }
        const double dx = other.position.x - origin.x;
        const double dy = other.position.y - origin.y;
        const double dz = other.position.z + kChestHeight - origin.z;
        const double distance = std::sqrt(dx * dx + dy * dy + dz * dz);
        if (distance < nearest && distance > 0.01) {
          nearest = distance;
          yaw = std::atan2(dx, -dy);
          pitch = -std::asin(dz / distance);
          fire = true;
        }
      }
    }
  }

  SendMessage(kUnreliableChannelLabel, MessageType::InputCmd, BuildInput(yaw, pitch, fire));
  if (fire && input_seq_ >= next_shot_tick_) {
    next_shot_tick_ = input_seq_ + kTicksPerShot;
    flatbuffers::FlatBufferBuilder builder;
    const auto weapon = builder.CreateString("rifle");
    fbs::FireWeaponRequestBuilder request(builder);
    request.add_client_shot_seq(++shot_seq_);
    request.add_weapon_id(weapon);
    request.add_origin_x(origin.x);
    request.add_origin_y(origin.y);
    request.add_origin_z(origin.z);
    const auto dir = afps::combat::ViewDirection({yaw, pitch});
    request.add_dir_x(dir.x);
    request.add_dir_y(dir.y);
    request.add_dir_z(dir.z);
    request.add_render_tick(newest_tick);
    request.add_input_seq(input_seq_);
    builder.Finish(request.Finish());
    shot_ = Finish(builder);
    shot_repeats_ = kShotSends;
    std::scoped_lock lock(mutex_);
    stats_.shots += 1;
  }
  if (shot_repeats_ > 0) {
    --shot_repeats_;
    SendMessage(kUnreliableChannelLabel, MessageType::FireWeaponRequest, shot_);
  }
  if (input_seq_ % kServerTickRate == 0) {
    flatbuffers::FlatBufferBuilder builder;
    builder.Finish(fbs::CreatePing(builder, NowMs()));
    SendMessage(kUnreliableChannelLabel, MessageType::Ping, Finish(builder));
  }
}

void HeadlessClient::ResetStats() {
  std::scoped_lock lock(mutex_);
  const int tick = stats_.last_tick;
  stats_ = {};
  stats_.first_tick = tick;
  stats_.last_tick = tick;
}

ClientStats HeadlessClient::Stats() const {
  std::scoped_lock lock(mutex_);
  ClientStats out = stats_;
  const auto self = players_.find(id_);
  if (self != players_.end()) {
    out.kills = self->second.kills;
    out.deaths = self->second.deaths;
  }
  return out;
}

bool HeadlessClient::Connected() const {
  std::scoped_lock lock(mutex_);
  return !closed_;
}
