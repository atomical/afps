#include "doctest.h"

#include "damage_direction.h"
#include "signaling.h"
#include "tick.h"
#include "tick_probe.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <random>
#include <set>
#include <string>
#include <thread>
#include <vector>

#include <flatbuffers/flatbuffers.h>

#include "afps_protocol_generated.h"

// Runs the real tick loop against a real peer on the loopback interface.
namespace {
namespace fbs = afps::protocol;

constexpr int kTickRate = 60;
constexpr double kPi = 3.14159265358979323846;
constexpr int kLockoutTicks = 6;
constexpr int kRocketLauncherSlot = 12;
constexpr uint32_t kLoadoutExtendedMag = 1u << 3;

template <typename Predicate>
bool WaitUntil(Predicate predicate, std::chrono::milliseconds timeout = std::chrono::seconds(10)) {
  const auto deadline = std::chrono::steady_clock::now() + timeout;
  while (!predicate()) {
    if (std::chrono::steady_clock::now() >= deadline) {
      return false;
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(5));
  }
  return true;
}

rtc::binary ToRtcBinary(const std::vector<uint8_t> &message) {
  rtc::binary out;
  for (uint8_t byte : message) {
    out.push_back(static_cast<std::byte>(byte));
  }
  return out;
}

struct Shot {
  int slot = 0;
  int server_tick = 0;
  int client_shot_seq = 0;
};

struct Position {
  double x = 0.0;
  double y = 0.0;
  double z = 0.0;
};

struct Hurt {
  double damage = 0.0;
  int direction = 0;
  bool shielded = false;
};

struct Seen {
  Position position;
  bool grappling = false;
  Position anchor;
};

struct Ability {
  std::string player_id;
  fbs::AbilityKind kind = fbs::AbilityKind::None;
  Position position;
  double yaw = 0.0;
};

class Player {
public:
  explicit Player(SignalingStore &store, const std::string &resume_nonce = {})
      : store_(store), peer_(Config(), false) {
    const auto token = store_.CreateSession().token;
    const auto offer = store_.CreateConnection(token, std::chrono::milliseconds(5000));
    if (!offer.ok) {
      return;
    }
    id_ = offer.value->connection_id;
    std::optional<rtc::Description> answer;
    std::vector<rtc::Candidate> candidates;
    peer_.SetCallbacks({[&](const rtc::Description &description) {
                          std::scoped_lock lock(mutex_);
                          answer = description;
                        },
                        [&](const rtc::Candidate &candidate) {
                          std::scoped_lock lock(mutex_);
                          candidates.push_back(candidate);
                        },
                        nullptr, nullptr, nullptr,
                        [this](const std::string &, const rtc::binary &message) { Read(message); }});
    peer_.SetRemoteDescription(offer.value->offer);
    peer_.SetLocalDescription();
    WaitUntil([&] {
      std::scoped_lock lock(mutex_);
      return answer.has_value();
    });
    if (!answer) {
      return;
    }
    store_.ApplyAnswer(token, id_, std::string(*answer), answer->typeString());
    bool hello_sent = false;
    joined_ = WaitUntil([&] {
      const auto local = store_.DrainLocalCandidates(token, id_);
      if (local.ok) {
        for (const auto &candidate : *local.value) {
          peer_.AddRemoteCandidate(rtc::Candidate(candidate.candidate, candidate.mid));
        }
      }
      std::vector<rtc::Candidate> remote;
      {
        std::scoped_lock lock(mutex_);
        remote.swap(candidates);
      }
      for (const auto &candidate : remote) {
        store_.AddRemoteCandidate(token, id_, candidate.candidate(), candidate.mid());
      }
      if (!hello_sent) {
        flatbuffers::FlatBufferBuilder builder;
        const auto session = builder.CreateString(token);
        const auto connection = builder.CreateString(id_);
        const auto build = builder.CreateString("test");
        const auto resume = builder.CreateString(resume_nonce);
        builder.Finish(fbs::CreateClientHello(builder, kProtocolVersion, session, connection, build,
                                              0, 0, resume));
        hello_sent = Send(kReliableChannelLabel, MessageType::ClientHello, builder);
      }
      std::scoped_lock lock(mutex_);
      return snapshots_ > 0;
    });
    // The callbacks above use locals of this constructor.
    peer_.SetCallbacks({nullptr, nullptr, nullptr, nullptr, nullptr,
                        [this](const std::string &, const rtc::binary &message) { Read(message); }});
  }
  ~Player() {
    peer_.SetCallbacks({});
    peer_.Close();
  }

  bool joined() const { return joined_; }
  const std::string &id() const { return id_; }
  std::string nonce() {
    std::scoped_lock lock(mutex_);
    return nonce_;
  }
  int deaths() {
    std::scoped_lock lock(mutex_);
    return deaths_;
  }
  fbs::MatchStateT match() {
    std::scoped_lock lock(mutex_);
    return match_;
  }
  // Names by client id, as sent in PlayerProfile messages.
  std::map<std::string, std::string> names() {
    std::scoped_lock lock(mutex_);
    return names_;
  }
  // Everyone with a snapshot from the last half second.
  std::set<std::string> present() {
    std::scoped_lock lock(mutex_);
    std::set<std::string> ids;
    for (const auto &[id, tick] : last_snapshot_ticks_) {
      if (tick > newest_tick_ - kTickRate / 2) {
        ids.insert(id);
      }
    }
    return ids;
  }
  bool WaitForPhase(fbs::MatchPhase phase) {
    return WaitUntil([&] { return match().phase == phase; });
  }
  // Fires rockets at their own feet until dead.
  bool Suicide() {
    const int before = deaths();
    return WaitUntil([&] {
      Fire(kRocketLauncherSlot, -1.0);
      std::this_thread::sleep_for(std::chrono::milliseconds(50));
      return deaths() > before;
    });
  }
  // The first own snapshot from this tick on.
  std::optional<fbs::StateSnapshotT> SnapshotFrom(int tick) {
    std::scoped_lock lock(mutex_);
    const auto iter = own_snapshots_.lower_bound(tick);
    return iter == own_snapshots_.end() ? std::nullopt : std::optional(iter->second);
  }

  void Fire(int slot, double dir_z = 1.0, bool debug = false, double render_tick = -1.0,
            uint32_t server_seq_ack = 0) {
    flatbuffers::FlatBufferBuilder builder;
    fbs::FireWeaponRequestBuilder request(builder);
    request.add_client_shot_seq(++shot_seq_);
    request.add_weapon_slot(slot);
    request.add_dir_z(dir_z);
    request.add_debug_enabled(debug);
    request.add_render_tick(render_tick);
    builder.Finish(request.Finish());
    Send(kUnreliableChannelLabel, MessageType::FireWeaponRequest, builder, server_seq_ack);
  }
  // Fires along dir from the eye of a player standing at feet.
  void FireFrom(int slot, const Position &feet, const Position &dir) {
    flatbuffers::FlatBufferBuilder builder;
    fbs::FireWeaponRequestBuilder request(builder);
    request.add_client_shot_seq(++shot_seq_);
    request.add_weapon_slot(slot);
    request.add_origin_x(feet.x);
    request.add_origin_y(feet.y);
    request.add_origin_z(feet.z + afps::sim::ResolveEyeHeight(afps::sim::kDefaultSimConfig, false));
    request.add_dir_x(dir.x);
    request.add_dir_y(dir.y);
    request.add_dir_z(dir.z);
    builder.Finish(request.Finish());
    Send(kUnreliableChannelLabel, MessageType::FireWeaponRequest, builder);
  }
  void InputWith(const std::function<void(fbs::InputCmdBuilder &)> &fill) {
    flatbuffers::FlatBufferBuilder builder;
    fbs::InputCmdBuilder input(builder);
    input.add_input_seq(++input_seq_);
    fill(input);
    builder.Finish(input.Finish());
    Send(kUnreliableChannelLabel, MessageType::InputCmd, builder);
  }
  void Input(int slot, bool decal_report = false, double move_x = 0.0, double move_y = 0.0,
             bool reload = false) {
    flatbuffers::FlatBufferBuilder builder;
    fbs::InputCmdBuilder input(builder);
    input.add_input_seq(++input_seq_);
    input.add_weapon_slot(slot);
    input.add_debug_decal_report_present(decal_report);
    input.add_move_x(move_x);
    input.add_move_y(move_y);
    input.add_reload(reload);
    builder.Finish(input.Finish());
    Send(kUnreliableChannelLabel, MessageType::InputCmd, builder);
  }
  void Loadout(uint32_t bits) {
    flatbuffers::FlatBufferBuilder builder;
    builder.Finish(fbs::CreateSetLoadoutRequest(builder, bits));
    Send(kUnreliableChannelLabel, MessageType::SetLoadoutRequest, builder);
  }

  std::vector<Shot> shots() {
    std::scoped_lock lock(mutex_);
    return shots_;
  }
  int reloads() {
    std::scoped_lock lock(mutex_);
    return reloads_;
  }
  int hit_confirms() {
    std::scoped_lock lock(mutex_);
    return hit_confirms_;
  }
  std::vector<Hurt> hurts() {
    std::scoped_lock lock(mutex_);
    return hurts_;
  }
  int shielded_hits() {
    std::scoped_lock lock(mutex_);
    return shielded_hits_;
  }
  std::vector<Ability> abilities() {
    std::scoped_lock lock(mutex_);
    return abilities_;
  }
  std::vector<std::string> left() {
    std::scoped_lock lock(mutex_);
    return left_;
  }
  std::vector<Position> projectiles() {
    std::scoped_lock lock(mutex_);
    return projectiles_;
  }
  std::optional<Seen> seen(const std::string &player_id) {
    std::scoped_lock lock(mutex_);
    const auto iter = seen_.find(player_id);
    return iter == seen_.end() ? std::nullopt : std::optional<Seen>(iter->second);
  }
  double health() {
    std::scoped_lock lock(mutex_);
    return health_;
  }
  int ammo() {
    std::scoped_lock lock(mutex_);
    return ammo_;
  }
  double speed() {
    std::scoped_lock lock(mutex_);
    return speed_;
  }
  // The newest snapshot that is at least this many ticks older than the latest: {tick, message seq}.
  std::pair<int, uint32_t> SnapshotFromAgo(int ticks) {
    std::scoped_lock lock(mutex_);
    if (snapshot_seqs_.empty()) {
      return {0, 0};
    }
    auto iter = snapshot_seqs_.upper_bound(snapshot_seqs_.rbegin()->first - ticks);
    return iter == snapshot_seqs_.begin() ? std::pair<int, uint32_t>{0, 0}
                                          : std::pair<int, uint32_t>(*std::prev(iter));
  }
  // Message seq of the last own snapshot before this tick.
  uint32_t SnapshotSeqBefore(int tick) {
    std::scoped_lock lock(mutex_);
    const auto iter = snapshot_seqs_.lower_bound(tick);
    return iter == snapshot_seqs_.begin() ? 0 : std::prev(iter)->second;
  }
  afps::spawn::Point position() {
    std::scoped_lock lock(mutex_);
    return position_;
  }
  uint32_t loadout() {
    std::scoped_lock lock(mutex_);
    return loadout_;
  }

  struct SnapshotStats {
    int messages = 0;
    size_t largest_message = 0;
    int deltas = 0;
    int orphan_deltas = 0;           // their keyframe never arrived
    std::map<int, std::vector<std::string>> players_by_tick;
  };
  SnapshotStats snapshot_stats() {
    std::scoped_lock lock(mutex_);
    return {snapshot_messages_, largest_snapshot_message_, deltas_, orphan_deltas_, seen_by_tick_};
  }

private:
  static rtc::Configuration Config() {
    rtc::Configuration config;
    config.bindAddress = "127.0.0.1";
    return config;
  }

  bool Send(const char *label, MessageType type, flatbuffers::FlatBufferBuilder &builder,
            uint32_t server_seq_ack = 0) {
    const auto message = EncodeEnvelope(type, builder.GetBufferPointer(), builder.GetSize(),
                                        msg_seq_ + 1, server_seq_ack);
    if (!peer_.SendOn(label, ToRtcBinary(message))) {
      return false;
    }
    msg_seq_ += 1;
    return true;
  }

  void Read(const rtc::binary &message) {
    std::vector<uint8_t> bytes;
    for (std::byte byte : message) {
      bytes.push_back(static_cast<uint8_t>(byte));
    }
    DecodedEnvelope envelope;
    std::string error;
    if (!DecodeEnvelope(bytes, envelope, error)) {
      return;
    }
    std::scoped_lock lock(mutex_);
    if (envelope.header.msg_type == MessageType::SnapshotBatch) {
      const auto *batch = flatbuffers::GetRoot<fbs::SnapshotBatch>(envelope.payload.data());
      snapshot_messages_ += 1;
      largest_snapshot_message_ = std::max(largest_snapshot_message_, bytes.size());
      for (unsigned i = 0; batch->keyframes() && i < batch->keyframes()->size(); ++i) {
        const auto *snapshot = batch->keyframes()->Get(i);
        const std::string id = snapshot->client_id()->str();
        keyframe_ticks_[id].insert(snapshot->server_tick());
        seen_by_tick_[snapshot->server_tick()].push_back(id);
        last_snapshot_ticks_[id] = snapshot->server_tick();
        newest_tick_ = std::max(newest_tick_, snapshot->server_tick());
        auto &seen = seen_[id];
        seen.position = {snapshot->pos_x(), snapshot->pos_y(), snapshot->pos_z()};
        seen.grappling = (snapshot->player_flags() & (1 << 6)) != 0;
        seen.anchor = {snapshot->grapple_x_q() * 0.01, snapshot->grapple_y_q() * 0.01,
                       snapshot->grapple_z_q() * 0.01};
        if (id == id_) {
          snapshots_ += 1;
          health_ = snapshot->health();
          ammo_ = snapshot->ammo_in_mag();
          deaths_ = snapshot->deaths();
          snapshot->UnPackTo(&own_snapshots_[snapshot->server_tick()]);
          position_ = {snapshot->pos_x(), snapshot->pos_y()};
          loadout_ = snapshot->loadout_bits();
          speed_ = std::hypot(snapshot->vel_x(), snapshot->vel_y());
          snapshot_seqs_[snapshot->server_tick()] = envelope.header.msg_seq;
        }
      }
      for (unsigned i = 0; batch->deltas() && i < batch->deltas()->size(); ++i) {
        const auto *delta = batch->deltas()->Get(i);
        const std::string id = delta->client_id()->str();
        seen_by_tick_[delta->server_tick()].push_back(id);
        deltas_ += 1;
        orphan_deltas_ += keyframe_ticks_[id].count(delta->base_tick()) == 0 ? 1 : 0;
      }
    } else if (envelope.header.msg_type == MessageType::PlayerProfile) {
      const auto *profile = flatbuffers::GetRoot<fbs::PlayerProfile>(envelope.payload.data());
      names_[profile->client_id()->str()] = profile->nickname()->str();
    } else if (envelope.header.msg_type == MessageType::ServerHello) {
      nonce_ = flatbuffers::GetRoot<fbs::ServerHello>(envelope.payload.data())
                   ->connection_nonce()
                   ->str();
    } else if (envelope.header.msg_type == MessageType::MatchState) {
      match_ = {};
      flatbuffers::GetRoot<fbs::MatchState>(envelope.payload.data())->UnPackTo(&match_);
    } else if (envelope.header.msg_type == MessageType::PlayerLeft) {
      left_.push_back(
          flatbuffers::GetRoot<fbs::PlayerLeft>(envelope.payload.data())->client_id()->str());
    } else if (envelope.header.msg_type == MessageType::GameEvent) {
      const auto *batch = flatbuffers::GetRoot<fbs::GameEvent>(envelope.payload.data());
      for (unsigned i = 0; batch->events_type() && i < batch->events_type()->size(); ++i) {
        const auto type = batch->events_type()->Get(i);
        if (type == fbs::FxEvent::ShotFiredFx) {
          const auto *shot = static_cast<const fbs::ShotFiredFx *>(batch->events()->Get(i));
          shots_.push_back({shot->weapon_slot(), batch->server_tick(), shot->client_shot_seq()});
        } else if (type == fbs::FxEvent::HitConfirmedFx) {
          hit_confirms_ += 1;
          shielded_hits_ +=
              static_cast<const fbs::HitConfirmedFx *>(batch->events()->Get(i))->shielded();
        } else if (type == fbs::FxEvent::DamageTakenFx) {
          const auto *hurt = static_cast<const fbs::DamageTakenFx *>(batch->events()->Get(i));
          hurts_.push_back({hurt->damage(), hurt->direction(), hurt->shielded()});
        } else if (type == fbs::FxEvent::AbilityUsedFx) {
          const auto *used = static_cast<const fbs::AbilityUsedFx *>(batch->events()->Get(i));
          abilities_.push_back(
              {used->player_id()->str(), used->ability(),
               {used->pos_x_q() * 0.01, used->pos_y_q() * 0.01, used->pos_z_q() * 0.01},
               used->dir_yaw_q() / 32767.0 * kPi});
        } else if (type == fbs::FxEvent::ProjectileSpawnFx) {
          const auto *spawn = static_cast<const fbs::ProjectileSpawnFx *>(batch->events()->Get(i));
          projectiles_.push_back(
              {spawn->pos_x_q() * 0.01, spawn->pos_y_q() * 0.01, spawn->pos_z_q() * 0.01});
        } else if (type == fbs::FxEvent::ReloadFx) {
          reloads_ += 1;
        }
      }
    }
  }

  SignalingStore &store_;
  std::mutex mutex_;
  std::string id_;
  std::vector<Shot> shots_;
  int snapshots_ = 0;
  int snapshot_messages_ = 0;
  size_t largest_snapshot_message_ = 0;
  int deltas_ = 0;
  int orphan_deltas_ = 0;
  std::map<std::string, std::set<int>> keyframe_ticks_;
  std::map<int, std::vector<std::string>> seen_by_tick_;
  int hit_confirms_ = 0;
  int reloads_ = 0;
  int shielded_hits_ = 0;
  std::vector<Hurt> hurts_;
  std::vector<Ability> abilities_;
  std::vector<std::string> left_;
  std::vector<Position> projectiles_;
  std::map<std::string, Seen> seen_;
  double health_ = 0.0;
  int deaths_ = 0;
  std::string nonce_;
  std::map<std::string, std::string> names_;
  std::map<std::string, int> last_snapshot_ticks_;
  int newest_tick_ = 0;
  fbs::MatchStateT match_;
  std::map<int, fbs::StateSnapshotT> own_snapshots_;
  int ammo_ = 0;
  double speed_ = 0.0;
  afps::spawn::Point position_;
  std::map<int, uint32_t> snapshot_seqs_;
  uint32_t loadout_ = 0;
  uint32_t msg_seq_ = 0;
  int shot_seq_ = 0;
  int input_seq_ = 0;
  bool joined_ = false;
  RtcEchoPeer peer_;
};

// A map with its only building far outside the arena, so nothing stands between players.
struct OpenMap {
  OpenMap() {
    path = std::filesystem::temp_directory_path() /
           ("afps_open_map_" + std::to_string(std::random_device{}()) + ".json");
    std::ofstream(path)
        << R"({"placements":[{"file":"building-type-a.glb","position":[900,0,900]}]})";
    options.mode = afps::world::MapWorldMode::Static;
    options.static_manifest_path = path.string();
  }
  ~OpenMap() { std::filesystem::remove(path); }

  std::filesystem::path path;
  afps::world::MapWorldOptions options;
};

Position Towards(const Position &from, const Position &to) {
  const double length = std::hypot(to.x - from.x, to.y - from.y);
  return {(to.x - from.x) / length, (to.y - from.y) / length, 0.0};
}

double YawOf(const Position &direction) { return std::atan2(direction.x, -direction.y); }

struct Game {
  // Test players only send what a test asks for, so silence does not mean they are gone.
  static SignalingConfig PatientConfig() {
    SignalingConfig config;
    config.silence_timeout = std::chrono::minutes(1);
    return config;
  }
  explicit Game(const afps::match::Config &match = {}, const afps::world::MapWorldOptions &map = {},
                int keyframe_interval = 0, const afps::bots::Config &bots = {})
      : store(PatientConfig()), loop(store, kTickRate, keyframe_interval, 0, map, match, bots) {
    rtc::InitLogger(rtc::LogLevel::None);
    loop.Start();
  }
  ~Game() { loop.Stop(); }

  SignalingStore store;
  TickLoop loop;
};
} // namespace

TEST_CASE("TickLoop starts players out of sight of everyone already playing") {
  Game game;
  const auto &config = afps::sim::kDefaultSimConfig;
  const auto world = afps::world::GenerateMapWorld(config, 0, kTickRate).collision_world;
  std::vector<std::unique_ptr<Player>> players;
  std::vector<afps::sim::PlayerState> earlier;
  for (int i = 0; i < 5; ++i) {
    players.push_back(std::make_unique<Player>(game.store));
    REQUIRE(players.back()->joined());
    const auto spot = players.back()->position();
    CHECK(afps::spawn::IsWalkable(world, config, spot.x, spot.y));
    for (const auto &other : earlier) {
      CHECK_FALSE(afps::spawn::IsVisibleTo(world, config, other, spot));
      CHECK(std::hypot(other.x - spot.x, other.y - spot.y) > 8.0);
    }
    afps::sim::PlayerState state;
    state.x = spot.x;
    state.y = spot.y;
    earlier.push_back(state);
  }
}

TEST_CASE("TickLoop does not fire several weapons at once") {
  Game game;
  Player player(game.store);
  REQUIRE(player.joined());

  for (int slot = 0; slot < 14; ++slot) {
    player.Fire(slot);
  }
  REQUIRE(WaitUntil([&] { return player.shots().size() >= 2; }));
  std::this_thread::sleep_for(std::chrono::milliseconds(500));

  const auto shots = player.shots();
  for (size_t i = 1; i < shots.size(); ++i) {
    CHECK(shots[i].server_tick - shots[i - 1].server_tick >= kLockoutTicks);
  }
  // The weapon selected last still fires.
  CHECK(shots.back().slot == 13);
}

TEST_CASE("TickLoop fires a weapon selected right after a shot, before its input arrives") {
  Game game;
  Player player(game.store);
  REQUIRE(player.joined());

  player.Input(0);
  player.Fire(0);
  player.Fire(2);
  REQUIRE(WaitUntil([&] { return player.shots().size() >= 2; }));
  player.Input(2);

  const auto shots = player.shots();
  CHECK(shots[0].slot == 0);
  CHECK(shots[1].slot == 2);
}

TEST_CASE("TickLoop does not refill magazines when the loadout changes") {
  Game game;
  Player player(game.store);
  REQUIRE(player.joined());
  player.Input(0);
  const int base = player.ammo();
  REQUIRE(base > 0);

  // The client sends its loadout just after it spawns, and still gets the full larger magazine.
  player.Loadout(kLoadoutExtendedMag);
  REQUIRE(WaitUntil([&] { return player.loadout() == kLoadoutExtendedMag; }));
  const int extended = player.ammo();
  CHECK(extended > base);

  player.Fire(0);
  REQUIRE(WaitUntil([&] { return player.ammo() == extended - 1; }));
  player.Loadout(0);
  REQUIRE(WaitUntil([&] { return player.loadout() == 0; }));
  CHECK(player.ammo() == base);
  player.Loadout(kLoadoutExtendedMag);
  REQUIRE(WaitUntil([&] { return player.loadout() == kLoadoutExtendedMag; }));
  CHECK(player.ammo() == base);
}

TEST_CASE("TickLoop reloads once when asked, and only a used magazine") {
  Game game;
  Player player(game.store);
  REQUIRE(player.joined());
  player.Input(0);
  const int full = player.ammo();
  const auto pause = [] { std::this_thread::sleep_for(std::chrono::milliseconds(150)); };

  // A full magazine has nothing to reload.
  player.Input(0, false, 0.0, 0.0, true);
  pause();
  CHECK(player.reloads() == 0);

  player.Input(0);
  player.Fire(0);
  REQUIRE(WaitUntil([&] { return player.ammo() == full - 1; }));
  // The key is held from here on. The server also repeats the last input while none arrives.
  player.Input(0, false, 0.0, 0.0, true);
  REQUIRE(WaitUntil([&] { return player.reloads() == 1; }));
  player.Input(0, false, 0.0, 0.0, true);
  // Pressing again during the reload does not start over.
  player.Input(0);
  player.Input(0, false, 0.0, 0.0, true);
  // Nothing fires until it is done.
  player.Fire(0);
  pause();
  CHECK(player.shots().size() == 1);
  REQUIRE(WaitUntil([&] { return player.ammo() == full; }));

  // Still held: the next shot must not trigger another reload.
  player.Fire(0);
  REQUIRE(WaitUntil([&] { return player.ammo() == full - 1; }));
  player.Input(0, false, 0.0, 0.0, true);
  pause();
  CHECK(player.reloads() == 1);
}

TEST_CASE("TickLoop fires a shot sent just before the reload key") {
  Game game;
  Player player(game.store);
  REQUIRE(player.joined());
  player.Input(0);
  player.Fire(0);
  REQUIRE(WaitUntil([&] { return player.shots().size() == 1; }));
  // The second weapon's shot is held for the switch lockout, and the reload waits for it.
  player.Fire(0);
  player.Fire(2);
  player.Input(2, false, 0.0, 0.0, true);
  REQUIRE(WaitUntil([&] { return player.reloads() == 1; }));
  const auto shots = player.shots();
  CHECK(shots.back().slot == 2);
}

TEST_CASE("TickLoop does not confirm hits on the shooter") {
  Game game;
  Player player(game.store);
  REQUIRE(player.joined());

  player.Fire(kRocketLauncherSlot, -1.0);
  REQUIRE(WaitUntil([&] { return player.health() < 100.0; }));
  std::this_thread::sleep_for(std::chrono::milliseconds(200));
  CHECK(player.hit_confirms() == 0);
}

TEST_CASE("TickLoop ignores client debug flags unless shot logging is enabled") {
  if (std::getenv("AFPS_LOG_SHOTS")) {
    MESSAGE("skipped: AFPS_LOG_SHOTS is set");
    return;
  }
  const auto path = std::filesystem::temp_directory_path() /
                    ("afps_shot_log_test_" + std::to_string(std::random_device{}()) + ".log");
  setenv("AFPS_SHOT_LOG_PATH", path.string().c_str(), 1);
  {
    Game game;
    Player player(game.store);
    REQUIRE(player.joined());
    player.Input(0, true);
    player.Fire(0, 1.0, true);
    REQUIRE(WaitUntil([&] { return !player.shots().empty(); }));
  }
  unsetenv("AFPS_SHOT_LOG_PATH");
  CHECK_FALSE(std::filesystem::exists(path));
  std::filesystem::remove(path);
}

TEST_CASE("TickLoop aims a shot held for a weapon switch as it was fired") {
  if (std::getenv("AFPS_LOG_SHOTS")) {
    MESSAGE("skipped: AFPS_LOG_SHOTS is set");
    return;
  }
  // The shot log is the only place that shows which tick the server rewound to.
  const auto path = std::filesystem::temp_directory_path() /
                    ("afps_held_shot_test_" + std::to_string(std::random_device{}()) + ".log");
  constexpr size_t kPairs = 5;
  setenv("AFPS_SHOT_LOG_PATH", path.string().c_str(), 1);
  setenv("AFPS_LOG_SHOTS", "1", 1);
  {
    Game game;
    Player player(game.store);
    REQUIRE(player.joined());
    int step = 0;
    // Several pairs, because a busy machine can deliver the two shots of one several ticks apart.
    for (size_t pair = 1; pair <= kPairs; ++pair) {
      // Run until up to speed, changing direction whenever a wall is in the way.
      REQUIRE(WaitUntil([&] {
        if (step++ % 3 == 0) { // about 60 inputs per second, which stays within the rate limit
          const double angle = static_cast<double>(step / 200) * 1.3;
          player.Input(0, false, std::cos(angle), std::sin(angle));
        }
        return player.speed() > 4.0 && player.SnapshotFromAgo(13).second > 0;
      }));
      // Nearly as old as the server allows, so waiting for the switch would pass the limit.
      const auto [seen_tick, seen_seq] = player.SnapshotFromAgo(13);
      player.Fire(0, 1.0, false, seen_tick, seen_seq);
      player.Fire(2, 1.0, false, seen_tick, seen_seq);
      CHECK(WaitUntil([&] { return player.shots().size() >= pair * 2; }));
      std::this_thread::sleep_for(std::chrono::milliseconds(250));
    }
  }
  unsetenv("AFPS_LOG_SHOTS");
  unsetenv("AFPS_SHOT_LOG_PATH");

  struct LoggedShot {
    double server_tick, rewind_tick, x, y;
  };
  std::vector<LoggedShot> shots;
  std::ifstream log(path);
  for (std::string line; std::getline(log, line);) {
    auto number_after = [&](const std::string &key, size_t from = 0) {
      const size_t at = line.find(key, from);
      return at == std::string::npos ? std::nan("") : std::stod(line.substr(at + key.size()));
    };
    const size_t origin = line.find("\"origin\":");
    if (line.find("\"shot_debug\"") != std::string::npos && origin != std::string::npos) {
      shots.push_back({number_after("\"server_tick\":"), number_after("\"estimated_tick\":"),
                       number_after("\"x\":", origin), number_after("\"y\":", origin)});
    }
  }
  std::filesystem::remove(path);
  REQUIRE(shots.size() == kPairs * 2);
  int unmoved = 0;
  for (size_t i = 0; i < shots.size(); i += 2) {
    const auto &first = shots[i];
    const auto &held = shots[i + 1];
    CHECK(held.server_tick - first.server_tick >= kLockoutTicks);
    // The two requests can arrive a tick apart.
    unmoved += held.rewind_tick - first.rewind_tick <= 1.0 &&
               std::hypot(held.x - first.x, held.y - first.y) < 0.2;
  }
  CHECK(unmoved >= 1);
}

namespace {
afps::match::Config ShortMatch(int time_limit_seconds = 60) {
  afps::match::Config config;
  config.mode = afps::match::Mode::FreeForAll;
  config.time_limit_seconds = time_limit_seconds;
  config.warmup_seconds = 1;
  config.results_seconds = 3;
  return config;
}
} // namespace

TEST_CASE("TickLoop plays a match to its results and resets everyone for the next") {
  Game game(ShortMatch(8));
  Player loser(game.store);
  REQUIRE(loser.joined());
  REQUIRE(loser.WaitForPhase(fbs::MatchPhase::Waiting));
  // Practice does not count.
  loser.Fire(kRocketLauncherSlot, -1.0);
  REQUIRE(WaitUntil([&] { return loser.health() < 100.0; }));

  Player winner(game.store);
  REQUIRE(winner.joined());
  REQUIRE(loser.WaitForPhase(fbs::MatchPhase::Warmup));
  const int start = loser.match().reset_tick;
  CHECK(start == loser.match().phase_end_tick);
  REQUIRE(loser.WaitForPhase(fbs::MatchPhase::Live));
  CHECK(loser.match().reset_tick == start);
  REQUIRE(WaitUntil([&] { return loser.SnapshotFrom(start).has_value(); }));
  CHECK(loser.SnapshotFrom(start)->health == 100.0);
  CHECK(loser.SnapshotFrom(start)->deaths == 0);
  const int full_magazine = loser.SnapshotFrom(start)->ammo_in_mag;

  // Fired before the shooter saw the reset: not from the new spawn.
  const size_t shots_before = loser.shots().size();
  loser.Fire(0, 1.0, false, -1.0, loser.SnapshotSeqBefore(start));
  std::this_thread::sleep_for(std::chrono::milliseconds(200));
  CHECK(loser.shots().size() == shots_before);

  CHECK(loser.Suicide());
  REQUIRE(WaitUntil([&] { return loser.health() == 100.0; }));
  loser.Fire(0);
  CHECK(WaitUntil([&] { return loser.ammo() < full_magazine; }));

  REQUIRE(loser.WaitForPhase(fbs::MatchPhase::Results));
  const auto results = loser.match();
  CHECK(results.end_reason == fbs::MatchEndReason::TimeLimit);
  REQUIRE(results.standings.size() == 2);
  CHECK(results.standings[0]->client_id == winner.id());
  CHECK(results.standings[0]->place == 1);
  CHECK_FALSE(results.standings[0]->nickname.empty());
  CHECK(results.standings[1]->client_id == loser.id());
  CHECK(results.standings[1]->place == 2);
  CHECK(results.standings[1]->deaths == 1);

  // No weapons and no damage while the results are up.
  const size_t shots = loser.shots().size();
  loser.Fire(kRocketLauncherSlot, -1.0);
  std::this_thread::sleep_for(std::chrono::milliseconds(500));
  CHECK(loser.shots().size() == shots);
  CHECK(loser.health() == 100.0);

  REQUIRE(loser.WaitForPhase(fbs::MatchPhase::Warmup));
  REQUIRE(WaitUntil([&] { return loser.SnapshotFrom(results.reset_tick).has_value(); }));
  const auto after = *loser.SnapshotFrom(results.reset_tick);
  CHECK(after.deaths == 0);
  CHECK(after.health == 100.0);
  CHECK(after.ammo_in_mag == full_magazine);
}

TEST_CASE("TickLoop tells a late joiner about the match and carries on without a player who left") {
  Game game(ShortMatch());
  Player first(game.store);
  auto second = std::make_unique<Player>(game.store);
  REQUIRE(first.joined());
  REQUIRE(second->joined());
  REQUIRE(first.WaitForPhase(fbs::MatchPhase::Live));

  Player late(game.store);
  REQUIRE(late.joined());
  REQUIRE(late.WaitForPhase(fbs::MatchPhase::Live));
  CHECK(late.match().phase_end_tick == first.match().phase_end_tick);
  CHECK(late.match().kill_limit == 20);
  CHECK(late.match().server_tick > first.match().server_tick);

  second.reset();
  std::this_thread::sleep_for(std::chrono::milliseconds(500));
  CHECK_FALSE(first.match().short_handed);
}

TEST_CASE("TickLoop gives a reconnecting player their score back") {
  Game game(ShortMatch());
  Player other(game.store);
  auto player = std::make_unique<Player>(game.store);
  REQUIRE(other.joined());
  REQUIRE(player->joined());
  REQUIRE(player->WaitForPhase(fbs::MatchPhase::Live));
  REQUIRE(player->Suicide());
  const auto nonce = player->nonce();

  SUBCASE("after the server saw them leave") {
    player.reset();
    REQUIRE(WaitUntil([&] { return other.match().short_handed; }));
    Player stranger(game.store, "not-a-nonce");
    REQUIRE(stranger.joined());
    CHECK(stranger.deaths() == 0);
    Player back(game.store, nonce);
    REQUIRE(back.joined());
    CHECK(back.deaths() == 1);
    CHECK(WaitUntil([&] { return !other.match().short_handed; }));
    // Only once.
    Player again(game.store, nonce);
    REQUIRE(again.joined());
    CHECK(again.deaths() == 0);
  }
  SUBCASE("while the old connection is still there") {
    Player back(game.store, nonce);
    REQUIRE(back.joined());
    CHECK(back.deaths() == 1);
    CHECK(WaitUntil([&] { return player->deaths() == 0; }));
  }
}

TEST_CASE("TickLoop tells a victim how much and roughly from where, and nothing about who") {
  OpenMap map;
  Game game({}, map.options);
  Player shooter(game.store);
  Player victim(game.store);
  REQUIRE(shooter.joined());
  REQUIRE(victim.joined());
  REQUIRE(WaitUntil([&] { return shooter.seen(victim.id()) && shooter.seen(shooter.id()); }));
  const Position from = shooter.seen(shooter.id())->position;
  const Position to = shooter.seen(victim.id())->position;
  const Position aim = Towards(from, to);
  auto fire_until = [&](auto done) {
    return WaitUntil([&] {
      shooter.FireFrom(0, from, aim);
      std::this_thread::sleep_for(std::chrono::milliseconds(130));
      return done();
    });
  };

  REQUIRE(fire_until([&] { return !victim.hurts().empty(); }));
  const Hurt hurt = victim.hurts().front();
  CHECK(hurt.damage == doctest::Approx(12.0));
  CHECK_FALSE(hurt.shielded);
  const double error = std::remainder(hurt.direction * (kPi / 4.0) - YawOf(Towards(to, from)), 2.0 * kPi);
  CHECK(std::abs(error) <= kPi / 8.0 + 0.05);
  CHECK(shooter.hurts().empty());
  CHECK(shooter.shielded_hits() == 0);

  // The same shot against a raised shield says so to both players.
  victim.InputWith([&](fbs::InputCmdBuilder &input) {
    input.add_shield(true);
    input.add_view_yaw(YawOf(Towards(to, from)));
  });
  REQUIRE(fire_until([&] { return victim.hurts().back().shielded; }));
  CHECK(victim.hurts().back().damage < 12.0);
  CHECK(WaitUntil([&] { return shooter.shielded_hits() > 0; }));
}

TEST_CASE("TickLoop reports damage from underfoot without a direction") {
  Game game;
  Player player(game.store);
  REQUIRE(player.joined());
  player.Fire(kRocketLauncherSlot, -1.0);
  REQUIRE(WaitUntil([&] { return !player.hurts().empty(); }));
  CHECK(player.hurts().front().damage > 0.0);
  CHECK(player.hurts().front().direction == kDamageDirectionUnknown);
}

TEST_CASE("TickLoop echoes the client's own shot number") {
  Game game;
  Player player(game.store);
  REQUIRE(player.joined());
  player.Fire(0);
  REQUIRE(WaitUntil([&] { return !player.shots().empty(); }));
  CHECK(player.shots().front().client_shot_seq == 1);
}

TEST_CASE("TickLoop announces a player who leaves") {
  Game game;
  Player stays(game.store);
  REQUIRE(stays.joined());
  std::string leaver_id;
  {
    Player leaver(game.store);
    REQUIRE(leaver.joined());
    leaver_id = leaver.id();
    REQUIRE(WaitUntil([&] { return stays.seen(leaver_id).has_value(); }));
    CHECK(stays.left().empty());
  }
  REQUIRE(WaitUntil([&] { return !stays.left().empty(); }));
  CHECK(stays.left() == std::vector<std::string>{leaver_id});
}

TEST_CASE("TickLoop shows other players a grapple rope, a dash and a shockwave") {
  OpenMap map;
  Game game({}, map.options);
  Player player(game.store);
  Player watcher(game.store);
  REQUIRE(player.joined());
  REQUIRE(watcher.joined());
  REQUIRE(WaitUntil([&] { return watcher.seen(player.id()).has_value(); }));
  const Position start = watcher.seen(player.id())->position;
  const Position inward = Towards(start, {0.0, 0.0, 0.0});

  player.InputWith([&](fbs::InputCmdBuilder &input) {
    input.add_dash(true);
    input.add_move_x(inward.x);
    input.add_move_y(inward.y);
  });
  REQUIRE(WaitUntil([&] { return !watcher.abilities().empty(); }));
  const Ability dash = watcher.abilities().front();
  CHECK(dash.kind == fbs::AbilityKind::Dash);
  CHECK(dash.player_id == player.id());
  CHECK(std::abs(std::remainder(dash.yaw - YawOf(inward), 2.0 * kPi)) < 0.05);
  CHECK(std::hypot(dash.position.x - start.x, dash.position.y - start.y) < 1.0);

  // The last input repeats, so stop dashing first.
  player.InputWith([](fbs::InputCmdBuilder &input) { input.add_shockwave(true); });
  REQUIRE(WaitUntil([&] { return watcher.abilities().back().kind == fbs::AbilityKind::Shockwave; }));

  // Grapple the ground ahead.
  CHECK_FALSE(watcher.seen(player.id())->grappling);
  player.InputWith([&](fbs::InputCmdBuilder &input) {
    input.add_grapple(true);
    input.add_view_yaw(YawOf(inward));
    input.add_view_pitch(0.3);
  });
  REQUIRE(WaitUntil([&] { return watcher.seen(player.id())->grappling; }));
  const Seen seen = *watcher.seen(player.id());
  CHECK(seen.anchor.z == doctest::Approx(0.0).epsilon(0.02));
  CHECK(std::hypot(seen.anchor.x - start.x, seen.anchor.y - start.y) > 1.0);
  player.InputWith([](fbs::InputCmdBuilder &) {});
  REQUIRE(WaitUntil([&] { return !watcher.seen(player.id())->grappling; }));
}

TEST_CASE("TickLoop starts a held projectile where it was fired") {
  OpenMap map;
  Game game({}, map.options);
  Player player(game.store);
  REQUIRE(player.joined());
  REQUIRE(WaitUntil([&] { return player.seen(player.id()).has_value(); }));
  const Position inward = Towards(player.seen(player.id())->position, {0.0, 0.0, 0.0});
  player.InputWith([&](fbs::InputCmdBuilder &input) {
    input.add_move_x(inward.x);
    input.add_move_y(inward.y);
  });
  REQUIRE(WaitUntil([&] { return player.speed() > 4.5; }));

  const Position fired_at = player.seen(player.id())->position;
  player.FireFrom(0, fired_at, {0.0, 0.0, 1.0});
  player.FireFrom(kRocketLauncherSlot, fired_at, {0.0, 0.0, 1.0});
  REQUIRE(WaitUntil([&] { return !player.projectiles().empty(); }));
  const auto shots = player.shots();
  REQUIRE(shots.size() == 2);
  REQUIRE(shots[1].server_tick - shots[0].server_tick >= kLockoutTicks);
  const Position spawn = player.projectiles().front();
  // It was held for at least 0.1 s, about half a metre of running.
  CHECK(std::hypot(spawn.x - fired_at.x, spawn.y - fired_at.y) < 0.15);
}

TEST_CASE("DamageDirection gives a compass sector and no more") {
  using afps::combat::DamageDirection;
  CHECK(DamageDirection(0.0, 0.0, {0.0, -10.0, 1.0}) == 0);
  CHECK(DamageDirection(0.0, 0.0, {10.0, 0.0, 1.0}) == 2);
  CHECK(DamageDirection(0.0, 0.0, {0.0, 10.0, 1.0}) == 4);
  CHECK(DamageDirection(0.0, 0.0, {-10.0, 0.0, 1.0}) == 6);
  CHECK(DamageDirection(5.0, 5.0, {6.0, 4.0, 1.0}) == 1);
  CHECK(DamageDirection(0.0, 0.0, {3.0, -10.0, 1.0}) == DamageDirection(0.0, 0.0, {-3.0, -10.0, 9.0}));
  CHECK(DamageDirection(1.0, 1.0, {1.1, 1.0, 0.0}) == kDamageDirectionUnknown);
}

TEST_CASE("TickLoop sends every player in few messages that fit in a packet") {
  Game game({}, {}, kSnapshotKeyframeInterval);
  std::vector<std::unique_ptr<Player>> players;
  for (int i = 0; i < 10; ++i) {
    players.push_back(std::make_unique<Player>(game.store));
    REQUIRE(players.back()->joined());
  }
  const int last_join_tick = players[0]->snapshot_stats().players_by_tick.rbegin()->first;
  REQUIRE(WaitUntil([&] {
    return players[0]->snapshot_stats().players_by_tick.rbegin()->first > last_join_tick + 90;
  }));

  const auto stats = players[0]->snapshot_stats();
  CHECK(stats.largest_message <= kMaxSnapshotMessageBytes);
  CHECK(stats.deltas > 0);
  // Each delta builds on a keyframe that was sent before it.
  CHECK(stats.orphan_deltas <= 9 * kSnapshotKeyframeInterval);
  size_t complete = 0;
  size_t ticks = 0;
  for (auto [tick, ids] : stats.players_by_tick) {
    if (tick <= last_join_tick) {
      continue;
    }
    ++ticks;
    std::sort(ids.begin(), ids.end());
    CHECK(std::adjacent_find(ids.begin(), ids.end()) == ids.end());
    complete += ids.size() == players.size() ? 1 : 0;
  }
  // The newest tick may still be arriving, and the loopback interface can drop a packet.
  CHECK(complete + 3 >= ticks);
  // Ten players used to take ten messages per snapshot tick.
  CHECK(static_cast<size_t>(stats.messages) < stats.players_by_tick.size() * 3);
}

TEST_CASE("TickLoop reports its ticks and queues") {
  Game game;
  Player player(game.store);
  REQUIRE(player.joined());
  auto &metrics = game.store.tick_metrics();
  const uint64_t run = metrics.run;
  CHECK(WaitUntil([&] { return metrics.run >= run + 30; }));
  CHECK(metrics.due == metrics.run + metrics.dropped);
  CHECK(metrics.players == 1);
  const auto duration = metrics.duration_seconds.Summarize();
  CHECK(duration.count > 0);
  CHECK(duration.max > 0.0);
  CHECK(duration.p50 <= duration.max);
}

TEST_CASE("TickLoop gives a lone player bots to play a match with, and makes room for people") {
  afps::bots::Config bots;
  bots.fill = 3;
  bots.seed = 1;
  auto match = ShortMatch(8);
  Game game(match, {}, 0, bots);
  const auto count_bots = [](const std::set<std::string> &ids) {
    return std::count_if(ids.begin(), ids.end(), [](const std::string &id) {
      return id.rfind(afps::bots::kIdPrefix, 0) == 0;
    });
  };
  Player first(game.store);
  REQUIRE(first.joined());
  CHECK(WaitUntil([&] { return first.present().size() == 3; }));
  CHECK(count_bots(first.present()) == 2);
  REQUIRE(first.WaitForPhase(fbs::MatchPhase::Live));

  // Someone who comes later is told who the bots are, and takes the place of one.
  Player late(game.store);
  REQUIRE(late.joined());
  CHECK(WaitUntil([&] {
    const auto ids = late.present();
    return ids.size() == 3 && count_bots(ids) == 1 && ids.count(first.id()) == 1;
  }));
  for (const auto &id : late.present()) {
    CHECK(late.names().count(id) == 1);
    CHECK((late.names()[id].find("(bot)") != std::string::npos) == (id != first.id() && id != late.id()));
    CHECK(game.store.HasConnection(id) == (id == first.id() || id == late.id()));
  }

  REQUIRE(late.WaitForPhase(fbs::MatchPhase::Results));
  const auto standings = late.match().standings;
  REQUIRE(standings.size() == 3);
  CHECK(std::count_if(standings.begin(), standings.end(), [](const auto &standing) {
          return standing->nickname.find("(bot)") != std::string::npos;
        }) == 1);
}

TEST_CASE("TickLoop does not let a client claim to be a bot") {
  afps::bots::Config bots;
  bots.fill = 2;
  bots.seed = 1;
  Game game(ShortMatch(), {}, 0, bots);
  Player first(game.store);
  REQUIRE(first.joined());
  std::string bot_id;
  REQUIRE(WaitUntil([&] {
    for (const auto &id : first.present()) {
      bot_id = id == first.id() ? bot_id : id;
    }
    return !bot_id.empty();
  }));
  const auto token = game.store.CreateSession().token;
  CHECK(game.store.ApplyAnswer(token, bot_id, "", "answer") == SignalingError::ConnectionNotFound);
  CHECK_FALSE(game.store.DrainInputs(token, bot_id).ok);
  CHECK_FALSE(game.store.SendReliable(bot_id, {1}));
  // Resuming as the bot gets nobody's score.
  REQUIRE(first.WaitForPhase(fbs::MatchPhase::Live));
  Player impostor(game.store, bot_id);
  REQUIRE(impostor.joined());
  CHECK(impostor.id() != bot_id);
  CHECK(impostor.deaths() == 0);
}

// Not a test: the numbers in docs/GAMEPLAY_FEATURES.md, with somebody there to send everything to.
TEST_CASE("Bot report: tick time with one person connected" * doctest::skip()) {
  const std::vector<int> counts = {0, 3, 7, 15};
  std::vector<std::unique_ptr<Game>> games;
  std::vector<std::unique_ptr<Player>> players;
  std::vector<std::vector<double>> times(counts.size());
  for (int count : counts) {
    afps::bots::Config bots;
    bots.fill = count + 1;
    bots.seed = 7;
    games.push_back(std::make_unique<Game>(afps::match::Config{}, afps::world::MapWorldOptions{}, 0, bots));
    players.push_back(std::make_unique<Player>(games.back()->store));
    REQUIRE(players.back()->joined());
    games.back()->loop.Stop();
  }
  auto next = std::chrono::steady_clock::now();
  for (int i = 0; i < 40 * kTickRate; ++i) {
    for (size_t game = 0; game < games.size(); ++game) {
      players[game]->Input(0);
      const double start = tick_probe::CpuMicroseconds();
      TickLoopProbe{games[game]->loop}.Step();
      times[game].push_back(tick_probe::CpuMicroseconds() - start);
    }
    next += std::chrono::microseconds(1000000 / kTickRate);
    std::this_thread::sleep_until(next);
  }
  for (size_t game = 0; game < games.size(); ++game) {
    using tick_probe::Quantile;
    CHECK(TickLoopProbe{games[game]->loop}.players().size() == static_cast<size_t>(counts[game]) + 1);
    std::cout << counts[game] << " bots and a person: median " << Quantile(times[game], 0.5)
              << " us, p99 " << Quantile(times[game], 0.99) << " us, longest "
              << Quantile(times[game], 1.0) << " us\n";
  }
}
