#include "doctest.h"

#include <fstream>
#include <nlohmann/json.hpp>

#include "protocol.h"

TEST_CASE("Snapshot bandwidth stays within budget") {
  std::ifstream file("../../client/perf/budgets.json");
  REQUIRE(file.is_open());
  nlohmann::json payload;
  file >> payload;

  REQUIRE(payload.contains("snapshotBandwidth"));
  const double max_kbps = payload.at("snapshotBandwidth").at("maxKbps").get<double>();
  REQUIRE(max_kbps > 0.0);

  StateSnapshot snapshot;
  snapshot.server_tick = 120;
  snapshot.last_processed_input_seq = 118;
  snapshot.client_id = "player";
  snapshot.pos_x = 10.0;
  snapshot.pos_y = -2.5;
  snapshot.pos_z = 0.5;
  snapshot.vel_x = 2.0;
  snapshot.vel_y = 0.0;
  snapshot.vel_z = 0.0;
  snapshot.weapon_slot = 1;
  snapshot.ammo_in_mag = 30;
  snapshot.dash_cooldown = 0.2;
  snapshot.health = 85.0;
  snapshot.kills = 2;
  snapshot.deaths = 1;
  snapshot.grapple_x_q = 1000;
  snapshot.grapple_y_q = -1200;
  snapshot.grapple_z_q = 600;

  StateSnapshotDelta delta;
  delta.server_tick = 121;
  delta.base_tick = 120;
  delta.last_processed_input_seq = 118;
  delta.mask = kSnapshotMaskAll;
  delta.client_id = "player";
  delta.pos_x = 10.1;
  delta.pos_y = -2.4;
  delta.pos_z = 0.6;
  delta.vel_x = 2.1;
  delta.vel_y = 0.1;
  delta.vel_z = 0.0;
  delta.weapon_slot = 1;
  delta.ammo_in_mag = 28;
  delta.dash_cooldown = 0.1;
  delta.health = 85.0;
  delta.kills = 2;
  delta.deaths = 1;
  delta.grapple_x_q = 1000;
  delta.grapple_y_q = -1200;
  delta.grapple_z_q = 600;

  const size_t keyframe_bytes = BuildStateSnapshot(snapshot, 1, 0).size();
  const size_t delta_bytes = BuildStateSnapshotDelta(delta, 2, 0).size();
  const int interval = kSnapshotKeyframeInterval > 0 ? kSnapshotKeyframeInterval : 1;

  const double avg_bytes = (static_cast<double>(keyframe_bytes) +
                            static_cast<double>(interval - 1) * static_cast<double>(delta_bytes)) /
                           static_cast<double>(interval);
  const double kbps = (avg_bytes * static_cast<double>(kSnapshotRate) * 8.0) / 1000.0;

  CHECK(kbps <= max_kbps);
}

TEST_CASE("Snapshots of a full server stay within budget") {
  std::ifstream file("../../client/perf/budgets.json");
  REQUIRE(file.is_open());
  nlohmann::json payload;
  file >> payload;
  const double max_kbps = payload.at("snapshotBandwidth").at("maxKbpsFullServer").get<double>();

  std::vector<StateSnapshot> keyframes(16);
  std::vector<StateSnapshotDelta> deltas(16);
  for (size_t i = 0; i < 16; ++i) {
    keyframes[i].client_id = deltas[i].client_id = std::string(24, static_cast<char>('a' + i));
    keyframes[i].server_tick = deltas[i].server_tick = 120;
    deltas[i].base_tick = 117;
    deltas[i].last_processed_input_seq = keyframes[i].last_processed_input_seq = 118;
    // What changes for a player who runs, turns and shoots.
    deltas[i].mask = kSnapshotMaskPosX | kSnapshotMaskPosY | kSnapshotMaskVelX |
                     kSnapshotMaskVelY | kSnapshotMaskViewYawQ | kSnapshotMaskAmmoInMag;
    keyframes[i].pos_x = deltas[i].pos_x = 10.1;
    keyframes[i].pos_y = deltas[i].pos_y = -2.4;
    keyframes[i].vel_x = deltas[i].vel_x = 2.1;
    keyframes[i].vel_y = deltas[i].vel_y = 0.1;
    keyframes[i].view_yaw_q = deltas[i].view_yaw_q = 1000;
    keyframes[i].ammo_in_mag = deltas[i].ammo_in_mag = 12;
    keyframes[i].health = 85.0;
  }
  const auto bytes = [](const std::vector<std::vector<uint8_t>> &payloads) {
    size_t total = 0;
    for (const auto &entry : payloads) {
      total += entry.size() + kProtocolHeaderBytes;
    }
    return static_cast<double>(total);
  };
  const double per_tick = (bytes(BuildSnapshotBatchPayloads(keyframes, {})) +
                           (kSnapshotKeyframeInterval - 1) *
                               bytes(BuildSnapshotBatchPayloads({}, deltas))) /
                          kSnapshotKeyframeInterval;
  const double kbps = per_tick * kSnapshotRate * 8.0 / 1000.0;
  CHECK(kbps <= max_kbps);
  MESSAGE("16 players: " << kbps << " kbit/s per client");
}
