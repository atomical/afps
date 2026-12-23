#include "doctest.h"

#include "signaling.h"
#include "tick.h"
#include "tick_probe.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <filesystem>
#include <fstream>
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
    if (envelope.header.msg_type == MessageType::StateSnapshot) {
      const auto *snapshot = flatbuffers::GetRoot<fbs::StateSnapshot>(envelope.payload.data());
      last_snapshot_ticks_[snapshot->client_id()->str()] = snapshot->server_tick();
      newest_tick_ = std::max(newest_tick_, snapshot->server_tick());
      if (snapshot->client_id()->str() == id_) {
        snapshots_ += 1;
        health_ = snapshot->health();
        ammo_ = snapshot->ammo_in_mag();
        deaths_ = snapshot->deaths();
        snapshot->UnPackTo(&own_snapshots_[snapshot->server_tick()]);
        loadout_ = snapshot->loadout_bits();
        speed_ = std::hypot(snapshot->vel_x(), snapshot->vel_y());
        position_ = {snapshot->pos_x(), snapshot->pos_y()};
        snapshot_seqs_[snapshot->server_tick()] = envelope.header.msg_seq;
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
    } else if (envelope.header.msg_type == MessageType::GameEvent) {
      const auto *batch = flatbuffers::GetRoot<fbs::GameEvent>(envelope.payload.data());
      for (unsigned i = 0; batch->events_type() && i < batch->events_type()->size(); ++i) {
        const auto type = batch->events_type()->Get(i);
        if (type == fbs::FxEvent::ShotFiredFx) {
          const auto *shot = static_cast<const fbs::ShotFiredFx *>(batch->events()->Get(i));
          shots_.push_back({shot->weapon_slot(), batch->server_tick()});
        } else if (type == fbs::FxEvent::HitConfirmedFx) {
          hit_confirms_ += 1;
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
  int hit_confirms_ = 0;
  int reloads_ = 0;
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

struct Game {
  explicit Game(const afps::match::Config &match = {}, const afps::bots::Config &bots = {})
      : store(SignalingConfig{}), loop(store, kTickRate, 0, 0, {}, match, bots) {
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

TEST_CASE("TickLoop gives a lone player bots to play a match with, and makes room for people") {
  afps::bots::Config bots;
  bots.fill = 3;
  bots.seed = 1;
  auto match = ShortMatch(8);
  Game game(match, bots);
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
  Game game(ShortMatch(), bots);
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
    games.push_back(std::make_unique<Game>(afps::match::Config{}, bots));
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
