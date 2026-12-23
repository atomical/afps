#include "doctest.h"

#include "input_queue.h"
#include "protocol.h"
#include "sim/sim.h"

#include <algorithm>
#include <cmath>
#include <map>
#include <random>

#include <flatbuffers/flatbuffers.h>

#include "afps_protocol_generated.h"

namespace {
std::vector<uint8_t> BuildClientHelloMessage(const std::string &session, const std::string &connection) {
  flatbuffers::FlatBufferBuilder builder(256);
  const auto session_token = builder.CreateString(session);
  const auto connection_id = builder.CreateString(connection);
  const auto build = builder.CreateString("dev");
  const auto nickname = builder.CreateString("Ada");
  const auto character_id = builder.CreateString("casual-a");
  const auto offset = afps::protocol::CreateClientHello(
      builder, kProtocolVersion, session_token, connection_id, build, nickname, character_id);
  builder.Finish(offset);
  return EncodeEnvelope(MessageType::ClientHello, builder.GetBufferPointer(), builder.GetSize(), 1, 0);
}
}  // namespace

TEST_CASE("ParseClientHelloPayload reads required fields") {
  const auto message = BuildClientHelloMessage("sess", "conn");
  DecodedEnvelope envelope;
  std::string error;
  REQUIRE(DecodeEnvelope(message, envelope, error));

  ClientHello hello;
  CHECK(ParseClientHelloPayload(envelope.payload, hello, error));
  CHECK(error.empty());
  CHECK(hello.protocol_version == kProtocolVersion);
  CHECK(hello.session_token == "sess");
  CHECK(hello.connection_id == "conn");
  CHECK(hello.build == "dev");
  CHECK(hello.nickname == "Ada");
  CHECK(hello.character_id == "casual-a");
}

TEST_CASE("DecodeEnvelope rejects invalid headers") {
  std::vector<uint8_t> message(kProtocolHeaderBytes, 0);
  DecodedEnvelope envelope;
  std::string error;
  CHECK_FALSE(DecodeEnvelope(message, envelope, error));
  CHECK(!error.empty());

  message = EncodeEnvelope(MessageType::ClientHello, nullptr, 0, 1, 0);
  message[0] = 0;
  error.clear();
  CHECK_FALSE(DecodeEnvelope(message, envelope, error));
  CHECK(error == "invalid_magic");
}

TEST_CASE("BuildServerHello emits expected fields") {
  ServerHello hello;
  hello.protocol_version = kProtocolVersion;
  hello.connection_id = "conn";
  hello.client_id = "client";
  hello.server_tick_rate = 60;
  hello.snapshot_rate = 20;
  hello.snapshot_keyframe_interval = 5;
  hello.motd = "hi";
  hello.connection_nonce = "nonce";
  hello.map_seed = 4242u;

  const auto payload = BuildServerHello(hello, 7, 3);
  DecodedEnvelope envelope;
  std::string error;
  REQUIRE(DecodeEnvelope(payload, envelope, error));
  CHECK(envelope.header.msg_type == MessageType::ServerHello);
  CHECK(envelope.header.msg_seq == 7);
  CHECK(envelope.header.server_seq_ack == 3);

  flatbuffers::Verifier verifier(envelope.payload.data(), envelope.payload.size());
  const auto *parsed = flatbuffers::GetRoot<afps::protocol::ServerHello>(envelope.payload.data());
  CHECK(parsed->Verify(verifier));
  CHECK(parsed->protocol_version() == kProtocolVersion);
  CHECK(parsed->connection_id()->str() == "conn");
  CHECK(parsed->client_id()->str() == "client");
  CHECK(parsed->server_tick_rate() == 60);
  CHECK(parsed->snapshot_rate() == 20);
  CHECK(parsed->snapshot_keyframe_interval() == 5);
  CHECK(parsed->motd()->str() == "hi");
  CHECK(parsed->connection_nonce()->str() == "nonce");
  CHECK(static_cast<uint32_t>(parsed->map_seed()) == 4242u);
}

TEST_CASE("BuildProtocolError emits code and message") {
  const auto payload = BuildProtocolError("protocol_mismatch", "bad version", 9, 2);
  DecodedEnvelope envelope;
  std::string error;
  REQUIRE(DecodeEnvelope(payload, envelope, error));
  CHECK(envelope.header.msg_type == MessageType::Error);
  CHECK(envelope.header.msg_seq == 9);

  flatbuffers::Verifier verifier(envelope.payload.data(), envelope.payload.size());
  const auto *parsed = flatbuffers::GetRoot<afps::protocol::Error>(envelope.payload.data());
  CHECK(parsed->Verify(verifier));
  CHECK(parsed->code()->str() == "protocol_mismatch");
  CHECK(parsed->message()->str() == "bad version");
}

TEST_CASE("ParsePingPayload reads client time") {
  flatbuffers::FlatBufferBuilder builder(32);
  const auto offset = afps::protocol::CreatePing(builder, 123.5);
  builder.Finish(offset);
  const std::vector<uint8_t> payload(builder.GetBufferPointer(),
                                     builder.GetBufferPointer() + builder.GetSize());
  Ping ping;
  std::string error;
  CHECK(ParsePingPayload(payload, ping, error));
  CHECK(ping.client_time_ms == doctest::Approx(123.5));
}

TEST_CASE("BuildPong echoes client time") {
  Pong pong;
  pong.client_time_ms = 55.25;

  const auto payload = BuildPong(pong, 4, 1);
  DecodedEnvelope envelope;
  std::string error;
  REQUIRE(DecodeEnvelope(payload, envelope, error));
  CHECK(envelope.header.msg_type == MessageType::Pong);

  flatbuffers::Verifier verifier(envelope.payload.data(), envelope.payload.size());
  const auto *parsed = flatbuffers::GetRoot<afps::protocol::Pong>(envelope.payload.data());
  CHECK(parsed->Verify(verifier));
  CHECK(parsed->client_time_ms() == doctest::Approx(55.25));
}

TEST_CASE("ParseFireWeaponRequestPayload reads origin and direction") {
  flatbuffers::FlatBufferBuilder builder(128);
  const auto weapon_id = builder.CreateString("PLASMA_RIFLE");
  const auto offset = afps::protocol::CreateFireWeaponRequest(
      builder, 17, weapon_id, 2, 1.25, -2.5, 3.75, 0.33, -0.66, 0.11,
      true, 4.5, -6.25, 0.0, 0.9, -0.2, true, 812.25, 55);
  builder.Finish(offset);
  const std::vector<uint8_t> payload(builder.GetBufferPointer(),
                                     builder.GetBufferPointer() + builder.GetSize());

  FireWeaponRequest request;
  std::string error;
  CHECK(ParseFireWeaponRequestPayload(payload, request, error));
  CHECK(error.empty());
  CHECK(request.client_shot_seq == 17);
  CHECK(request.weapon_id == "PLASMA_RIFLE");
  CHECK(request.weapon_slot == 2);
  CHECK(request.origin_x == doctest::Approx(1.25));
  CHECK(request.origin_y == doctest::Approx(-2.5));
  CHECK(request.origin_z == doctest::Approx(3.75));
  CHECK(request.dir_x == doctest::Approx(0.33));
  CHECK(request.dir_y == doctest::Approx(-0.66));
  CHECK(request.dir_z == doctest::Approx(0.11));
  CHECK(request.debug_enabled);
  CHECK(request.debug_player_pos_x == doctest::Approx(4.5));
  CHECK(request.debug_player_pos_y == doctest::Approx(-6.25));
  CHECK(request.debug_player_pos_z == doctest::Approx(0.0));
  CHECK(request.debug_view_yaw == doctest::Approx(0.9));
  CHECK(request.debug_view_pitch == doctest::Approx(-0.2));
  CHECK(request.debug_projection_telemetry_enabled);
  CHECK(request.render_tick == doctest::Approx(812.25));
  CHECK(request.input_seq == 55);
}

TEST_CASE("ParseInputCmdPayload reads decal debug telemetry") {
  flatbuffers::FlatBufferBuilder builder(256);
  const auto offset = afps::protocol::CreateInputCmd(
      builder,
      21,
      0.1,
      -0.2,
      0.3,
      -0.4,
      1.5,
      -0.6,
      2,
      false,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      true,
      true,
      777,
      55,
      1,
      2,
      true,
      true,
      false,
      true,
      true,
      3.25,
      11.0,
      12.0,
      13.0,
      0.0,
      1.0,
      0.0,
      21.0,
      22.0,
      23.0,
      0.2,
      0.3,
      0.4);
  builder.Finish(offset);
  const std::vector<uint8_t> payload(builder.GetBufferPointer(),
                                     builder.GetBufferPointer() + builder.GetSize());

  InputCmd cmd;
  std::string error;
  CHECK(ParseInputCmdPayload(payload, cmd, error));
  CHECK(error.empty());
  CHECK(cmd.input_seq == 21);
  CHECK(cmd.fire);
  CHECK(cmd.crouch);
  CHECK(cmd.debug_decal_report_present);
  CHECK(cmd.debug_decal_server_tick == 777);
  CHECK(cmd.debug_decal_shot_seq == 55);
  CHECK(static_cast<int>(cmd.debug_decal_hit_kind) == 1);
  CHECK(static_cast<int>(cmd.debug_decal_surface_type) == 2);
  CHECK(cmd.debug_decal_authoritative_world_hit);
  CHECK(cmd.debug_decal_used_projected_hit);
  CHECK_FALSE(cmd.debug_decal_used_impact_projection);
  CHECK(cmd.debug_decal_spawned);
  CHECK(cmd.debug_decal_in_frustum);
  CHECK(cmd.debug_decal_distance == doctest::Approx(3.25));
  CHECK(cmd.debug_decal_position_x == doctest::Approx(11.0));
  CHECK(cmd.debug_decal_position_y == doctest::Approx(12.0));
  CHECK(cmd.debug_decal_position_z == doctest::Approx(13.0));
  CHECK(cmd.debug_decal_normal_y == doctest::Approx(1.0));
  CHECK(cmd.debug_trace_hit_position_x == doctest::Approx(21.0));
  CHECK(cmd.debug_trace_hit_position_y == doctest::Approx(22.0));
  CHECK(cmd.debug_trace_hit_position_z == doctest::Approx(23.0));
  CHECK(cmd.debug_trace_hit_normal_x == doctest::Approx(0.2));
  CHECK(cmd.debug_trace_hit_normal_y == doctest::Approx(0.3));
  CHECK(cmd.debug_trace_hit_normal_z == doctest::Approx(0.4));
}

TEST_CASE("BuildGameEventBatch emits projectile spawn fields") {
  GameEventBatch batch;
  batch.server_tick = 77;
  ProjectileSpawnFx spawn;
  spawn.shooter_id = "owner-1";
  spawn.weapon_slot = 1;
  spawn.shot_seq = 7;
  spawn.projectile_id = 9;
  spawn.pos_x_q = 101;
  spawn.pos_y_q = -202;
  spawn.pos_z_q = 303;
  spawn.vel_x_q = 404;
  spawn.vel_y_q = -505;
  spawn.vel_z_q = 606;
  spawn.ttl_q = 707;
  batch.events.push_back(spawn);

  const auto payload = BuildGameEventBatch(batch, 3, 1);
  DecodedEnvelope envelope;
  std::string error;
  REQUIRE(DecodeEnvelope(payload, envelope, error));
  CHECK(envelope.header.msg_type == MessageType::GameEvent);

  flatbuffers::Verifier verifier(envelope.payload.data(), envelope.payload.size());
  const auto *parsed = flatbuffers::GetRoot<afps::protocol::GameEvent>(envelope.payload.data());
  CHECK(parsed->Verify(verifier));
  CHECK(parsed->server_tick() == 77);
  REQUIRE(parsed->events_type());
  REQUIRE(parsed->events());
  REQUIRE(parsed->events_type()->size() == 1);
  REQUIRE(parsed->events()->size() == 1);
  CHECK(parsed->events_type()->Get(0) == afps::protocol::FxEvent::ProjectileSpawnFx);
  const auto *payload_spawn = parsed->events()->GetAs<afps::protocol::ProjectileSpawnFx>(0);
  REQUIRE(payload_spawn);
  CHECK(payload_spawn->shooter_id()->str() == "owner-1");
  CHECK(payload_spawn->weapon_slot() == 1);
  CHECK(payload_spawn->shot_seq() == 7);
  CHECK(payload_spawn->projectile_id() == 9);
  CHECK(payload_spawn->pos_x_q() == 101);
  CHECK(payload_spawn->pos_y_q() == -202);
  CHECK(payload_spawn->pos_z_q() == 303);
  CHECK(payload_spawn->vel_x_q() == 404);
  CHECK(payload_spawn->vel_y_q() == -505);
  CHECK(payload_spawn->vel_z_q() == 606);
  CHECK(payload_spawn->ttl_q() == 707);
}

TEST_CASE("BuildGameEventBatch emits shot trace hit position fields") {
  GameEventBatch batch;
  batch.server_tick = 18;
  ShotTraceFx trace;
  trace.shooter_id = "owner-2";
  trace.weapon_slot = 2;
  trace.shot_seq = 14;
  trace.dir_oct_x = 321;
  trace.dir_oct_y = -654;
  trace.hit_dist_q = 4321;
  trace.hit_kind = HitKind::World;
  trace.surface_type = SurfaceType::Metal;
  trace.normal_oct_x = -111;
  trace.normal_oct_y = 222;
  trace.show_tracer = true;
  trace.hit_pos_x_q = 123;
  trace.hit_pos_y_q = -234;
  trace.hit_pos_z_q = 345;
  batch.events.push_back(trace);

  const auto payload = BuildGameEventBatch(batch, 4, 2);
  DecodedEnvelope envelope;
  std::string error;
  REQUIRE(DecodeEnvelope(payload, envelope, error));
  CHECK(envelope.header.msg_type == MessageType::GameEvent);

  flatbuffers::Verifier verifier(envelope.payload.data(), envelope.payload.size());
  const auto *parsed = flatbuffers::GetRoot<afps::protocol::GameEvent>(envelope.payload.data());
  CHECK(parsed->Verify(verifier));
  CHECK(parsed->server_tick() == 18);
  REQUIRE(parsed->events_type());
  REQUIRE(parsed->events());
  REQUIRE(parsed->events_type()->size() == 1);
  REQUIRE(parsed->events()->size() == 1);
  CHECK(parsed->events_type()->Get(0) == afps::protocol::FxEvent::ShotTraceFx);
  const auto *payload_trace = parsed->events()->GetAs<afps::protocol::ShotTraceFx>(0);
  REQUIRE(payload_trace);
  CHECK(payload_trace->shooter_id()->str() == "owner-2");
  CHECK(payload_trace->weapon_slot() == 2);
  CHECK(payload_trace->shot_seq() == 14);
  CHECK(payload_trace->dir_oct_x() == 321);
  CHECK(payload_trace->dir_oct_y() == -654);
  CHECK(payload_trace->hit_dist_q() == 4321);
  CHECK(payload_trace->hit_kind() == afps::protocol::HitKind::World);
  CHECK(payload_trace->surface_type() == afps::protocol::SurfaceType::Metal);
  CHECK(payload_trace->normal_oct_x() == -111);
  CHECK(payload_trace->normal_oct_y() == 222);
  CHECK(payload_trace->show_tracer() == true);
  CHECK(payload_trace->hit_pos_x_q() == 123);
  CHECK(payload_trace->hit_pos_y_q() == -234);
  CHECK(payload_trace->hit_pos_z_q() == 345);
}

TEST_CASE("BuildGameEventBatch emits kill feed fields") {
  GameEventBatch batch;
  batch.server_tick = 91;
  KillFeedFx feed;
  feed.killer_id = "killer-1";
  feed.victim_id = "victim-2";
  feed.cause = KillCause::Explosion;
  feed.weapon_slot = 12;
  batch.events.push_back(feed);

  const auto payload = BuildGameEventBatch(batch, 6, 2);
  DecodedEnvelope envelope;
  std::string error;
  REQUIRE(DecodeEnvelope(payload, envelope, error));
  CHECK(envelope.header.msg_type == MessageType::GameEvent);

  flatbuffers::Verifier verifier(envelope.payload.data(), envelope.payload.size());
  const auto *parsed = flatbuffers::GetRoot<afps::protocol::GameEvent>(envelope.payload.data());
  CHECK(parsed->Verify(verifier));
  CHECK(parsed->server_tick() == 91);
  REQUIRE(parsed->events_type());
  REQUIRE(parsed->events());
  REQUIRE(parsed->events_type()->size() == 1);
  REQUIRE(parsed->events()->size() == 1);
  CHECK(parsed->events_type()->Get(0) == afps::protocol::FxEvent::KillFeedFx);
  const auto *payload_feed = parsed->events()->GetAs<afps::protocol::KillFeedFx>(0);
  REQUIRE(payload_feed);
  CHECK(payload_feed->killer_id()->str() == "killer-1");
  CHECK(payload_feed->victim_id()->str() == "victim-2");
  CHECK(payload_feed->cause() == afps::protocol::KillCause::Explosion);
  CHECK(payload_feed->weapon_slot() == 12);
}

TEST_CASE("BuildStateSnapshot emits expected fields") {
  StateSnapshot snapshot;
  snapshot.server_tick = 42;
  snapshot.last_processed_input_seq = 7;
  snapshot.client_id = "client-1";
  snapshot.pos_x = 1.5;
  snapshot.pos_y = -2.0;
  snapshot.pos_z = 3.25;
  snapshot.vel_x = 0.75;
  snapshot.vel_y = -1.25;
  snapshot.vel_z = 0.5;
  snapshot.weapon_slot = 1;
  snapshot.ammo_in_mag = 24;
  snapshot.dash_cooldown = 0.4;
  snapshot.health = 75.0;
  snapshot.kills = 2;
  snapshot.deaths = 1;
  snapshot.view_yaw_q = 1234;
  snapshot.view_pitch_q = -2345;
  snapshot.player_flags = 0x2;
  snapshot.weapon_heat_q = 3456;
  snapshot.loadout_bits = 0xDEADBEEFu;
  snapshot.grapple_x_q = -1500;
  snapshot.grapple_y_q = 250;
  snapshot.grapple_z_q = 900;

  const auto payload = BuildStateSnapshot(snapshot, 5, 2);
  DecodedEnvelope envelope;
  std::string error;
  REQUIRE(DecodeEnvelope(payload, envelope, error));
  CHECK(envelope.header.msg_type == MessageType::StateSnapshot);

  flatbuffers::Verifier verifier(envelope.payload.data(), envelope.payload.size());
  const auto *parsed = flatbuffers::GetRoot<afps::protocol::StateSnapshot>(envelope.payload.data());
  CHECK(parsed->Verify(verifier));
  CHECK(parsed->server_tick() == 42);
  CHECK(parsed->last_processed_input_seq() == 7);
  CHECK(parsed->client_id()->str() == "client-1");
  CHECK(parsed->pos_x() == doctest::Approx(1.5));
  CHECK(parsed->pos_y() == doctest::Approx(-2.0));
  CHECK(parsed->pos_z() == doctest::Approx(3.25));
  CHECK(parsed->vel_x() == doctest::Approx(0.75));
  CHECK(parsed->vel_y() == doctest::Approx(-1.25));
  CHECK(parsed->vel_z() == doctest::Approx(0.5));
  CHECK(parsed->ammo_in_mag() == 24);
  CHECK(parsed->dash_cooldown() == doctest::Approx(0.4));
  CHECK(parsed->health() == doctest::Approx(75.0));
  CHECK(parsed->kills() == 2);
  CHECK(parsed->deaths() == 1);
  CHECK(parsed->view_yaw_q() == 1234);
  CHECK(parsed->view_pitch_q() == -2345);
  CHECK(parsed->player_flags() == 0x2);
  CHECK(parsed->weapon_heat_q() == 3456);
  CHECK(parsed->loadout_bits() == 0xDEADBEEFu);
  CHECK(parsed->grapple_x_q() == -1500);
  CHECK(parsed->grapple_y_q() == 250);
  CHECK(parsed->grapple_z_q() == 900);
}

TEST_CASE("BuildStateSnapshotDelta emits expected fields") {
  StateSnapshotDelta delta;
  delta.server_tick = 45;
  delta.base_tick = 40;
  delta.last_processed_input_seq = 9;
  delta.client_id = "client-1";
  delta.mask = kSnapshotMaskPosX | kSnapshotMaskVelY | kSnapshotMaskAmmoInMag | kSnapshotMaskDashCooldown |
               kSnapshotMaskHealth | kSnapshotMaskKills | kSnapshotMaskDeaths | kSnapshotMaskGrapple;
  delta.grapple_x_q = 700;
  delta.grapple_z_q = -20;
  delta.pos_x = 1.75;
  delta.vel_y = -0.5;
  delta.ammo_in_mag = 15;
  delta.dash_cooldown = 0.25;
  delta.health = 50.0;
  delta.kills = 3;
  delta.deaths = 2;

  const auto payload = BuildStateSnapshotDelta(delta, 6, 3);
  DecodedEnvelope envelope;
  std::string error;
  REQUIRE(DecodeEnvelope(payload, envelope, error));
  CHECK(envelope.header.msg_type == MessageType::StateSnapshotDelta);

  flatbuffers::Verifier verifier(envelope.payload.data(), envelope.payload.size());
  const auto *parsed = flatbuffers::GetRoot<afps::protocol::StateSnapshotDelta>(envelope.payload.data());
  CHECK(parsed->Verify(verifier));
  CHECK(parsed->server_tick() == 45);
  CHECK(parsed->base_tick() == 40);
  CHECK(parsed->last_processed_input_seq() == 9);
  CHECK(parsed->mask() == delta.mask);
  CHECK(parsed->client_id()->str() == "client-1");
  CHECK(parsed->pos_x() == doctest::Approx(1.75));
  CHECK(parsed->vel_y() == doctest::Approx(-0.5));
  CHECK(parsed->ammo_in_mag() == 15);
  CHECK(parsed->dash_cooldown() == doctest::Approx(0.25));
  CHECK(parsed->health() == doctest::Approx(50.0));
  CHECK(parsed->kills() == 3);
  CHECK(parsed->deaths() == 2);
  CHECK(parsed->grapple_x_q() == 700);
  CHECK(parsed->grapple_z_q() == -20);
}

TEST_CASE("BuildPlayerProfile emits expected fields") {
  PlayerProfile profile;
  profile.client_id = "client-3";
  profile.nickname = "Ada";
  profile.character_id = "casual-a";

  const auto payload = BuildPlayerProfile(profile, 11, 5);
  DecodedEnvelope envelope;
  std::string error;
  REQUIRE(DecodeEnvelope(payload, envelope, error));
  CHECK(envelope.header.msg_type == MessageType::PlayerProfile);

  flatbuffers::Verifier verifier(envelope.payload.data(), envelope.payload.size());
  const auto *parsed = flatbuffers::GetRoot<afps::protocol::PlayerProfile>(envelope.payload.data());
  CHECK(parsed->Verify(verifier));
  CHECK(parsed->client_id()->str() == "client-3");
  CHECK(parsed->nickname()->str() == "Ada");
  CHECK(parsed->character_id()->str() == "casual-a");
}

TEST_CASE("MergeTickInputs keeps presses from earlier inputs in the tick") {
  InputCmd pressed;
  pressed.input_seq = 1;
  pressed.move_x = -1.0;
  pressed.jump = true;
  pressed.dash = true;
  pressed.reload = true;
  pressed.sprint = true;
  InputCmd newest;
  newest.input_seq = 2;
  newest.move_x = 1.0;

  const InputCmd merged = MergeTickInputs({pressed, newest});
  CHECK(merged.input_seq == 2);
  CHECK(merged.move_x == doctest::Approx(1.0));
  CHECK(merged.jump);
  CHECK(merged.dash);
  CHECK(merged.reload);
  CHECK_FALSE(merged.sprint);
  CHECK_FALSE(merged.shield);
  CHECK(MergeTickInputs({}).input_seq == 0);
}

namespace {
std::vector<uint8_t> BuildInputPayload(int seq, const std::vector<int> &recent_seqs) {
  flatbuffers::FlatBufferBuilder builder(512);
  std::vector<flatbuffers::Offset<afps::protocol::InputCmd>> recent;
  for (const int recent_seq : recent_seqs) {
    afps::protocol::InputCmdBuilder entry(builder);
    entry.add_input_seq(recent_seq);
    entry.add_move_x(0.5);
    entry.add_reload(recent_seq == 7);
    recent.push_back(entry.Finish());
  }
  const auto recent_offset = builder.CreateVector(recent);
  afps::protocol::InputCmdBuilder input(builder);
  input.add_input_seq(seq);
  input.add_recent(recent_offset);
  builder.Finish(input.Finish());
  return {builder.GetBufferPointer(), builder.GetBufferPointer() + builder.GetSize()};
}

InputCmd MakeInputCmd(int seq, double move_x = 0.0) {
  InputCmd cmd;
  cmd.input_seq = seq;
  cmd.move_x = move_x;
  return cmd;
}

void StepWithInput(afps::sim::PlayerState &state, const InputCmd &cmd) {
  afps::sim::StepPlayer(state,
                        afps::sim::MakeInput(cmd.move_x, cmd.move_y, cmd.sprint, cmd.jump, false,
                                             false, false, false, 0.0, 0.0, false),
                        afps::sim::kDefaultSimConfig, 1.0 / 60.0);
}
}  // namespace

TEST_CASE("ParseInputCmdPayload reads repeated inputs") {
  InputCmd cmd;
  std::vector<InputCmd> recent;
  std::string error;
  REQUIRE(ParseInputCmdPayload(BuildInputPayload(9, {6, 7, 8}), cmd, error, &recent));
  CHECK(cmd.input_seq == 9);
  REQUIRE(recent.size() == 3);
  CHECK(recent[0].input_seq == 6);
  CHECK(recent[2].move_x == doctest::Approx(0.5));
  CHECK_FALSE(cmd.reload);
  CHECK_FALSE(recent[0].reload);
  CHECK(recent[1].reload);

  recent.clear();
  CHECK_FALSE(ParseInputCmdPayload(BuildInputPayload(9, {8, 7}), cmd, error, &recent));
  CHECK_FALSE(ParseInputCmdPayload(BuildInputPayload(9, {9}), cmd, error, &recent));
  CHECK_FALSE(
      ParseInputCmdPayload(BuildInputPayload(20, {1, 2, 3, 4, 5, 6, 7, 8, 9}), cmd, error, &recent));
}

TEST_CASE("InputQueue simulates one input per tick in order and ignores duplicates") {
  InputQueue queue;
  CHECK_FALSE(queue.Next(1).has_value());
  queue.Push(MakeInputCmd(1), 2);
  queue.Push(MakeInputCmd(2), 2);
  queue.Push(MakeInputCmd(2), 2);
  queue.Push(MakeInputCmd(1), 2);
  CHECK(queue.Next(2)->input_seq == 1);
  CHECK(queue.Next(3)->input_seq == 2);
  CHECK_FALSE(queue.Next(4).has_value());
  queue.Push(MakeInputCmd(2), 5);
  CHECK_FALSE(queue.Next(5).has_value());
}

TEST_CASE("InputQueue stands in for lost inputs without repeating presses") {
  InputQueue queue;
  queue.Push(MakeInputCmd(1), 1);
  InputCmd later = MakeInputCmd(3, 1.0);
  later.jump = true;
  later.reload = true;
  queue.Push(later, 3);
  CHECK(queue.Next(3)->input_seq == 1);
  const auto filler = queue.Next(4);
  REQUIRE(filler.has_value());
  CHECK(filler->input_seq == 2);
  CHECK(filler->move_x == doctest::Approx(1.0));
  CHECK_FALSE(filler->jump);
  CHECK_FALSE(filler->reload);
  const auto pressed = queue.Next(5);
  CHECK(pressed->jump);
  CHECK(pressed->reload);
}

TEST_CASE("InputQueue catches up after a stall and keeps presses") {
  InputQueue queue;
  int seq = 0;
  int tick = 0;
  for (; tick < 300; ++tick) {
    queue.Push(MakeInputCmd(++seq), tick);
    REQUIRE(queue.Next(tick)->input_seq == seq);
  }
  // Nothing arrives for 12 ticks, then everything at once.
  for (int i = 0; i < 12; ++i) {
    CHECK_FALSE(queue.Next(tick++).has_value());
  }
  for (int i = 0; i < 13; ++i) {
    InputCmd cmd = MakeInputCmd(++seq);
    cmd.jump = i == 4;
    queue.Push(cmd, tick);
  }
  const auto caught_up = queue.Next(tick);
  REQUIRE(caught_up.has_value());
  CHECK(caught_up->jump);
  // At most the hold limit is left waiting.
  CHECK(queue.size() <= 5);
}

TEST_CASE("InputQueue drops back to the lowest delay once jitter stops") {
  InputQueue queue;
  int next_seq = 1;
  int tick = 0;
  int simulated = 0;
  auto run = [&](int ticks, bool jitter) {
    for (int i = 0; i < ticks; ++i) {
      ++tick;
      const int arrived = jitter && tick % 4 != 0 ? tick - 3 : tick;
      while (next_seq <= arrived) {
        queue.Push(MakeInputCmd(next_seq++), tick);
      }
      if (const auto next = queue.Next(tick)) {
        CHECK(next->input_seq > simulated);
        simulated = next->input_seq;
      }
    }
  };
  run(600, true);
  CHECK(tick - simulated >= 2);
  run(900, false);
  CHECK(tick - simulated == 0);
}

TEST_CASE("InputQueue keeps the server in step with the client's prediction under jitter") {
  std::mt19937 rng(7);
  std::exponential_distribution<double> late(1.0);
  constexpr int kInputs = 60 * 60;
  constexpr double kTickMs = 1000.0 / 60.0;
  std::vector<InputCmd> inputs(kInputs + 1);
  std::multimap<double, int> arrivals;
  InputCmd current = MakeInputCmd(0, 1.0);
  current.sprint = true;
  for (int seq = 1; seq <= kInputs; ++seq) {
    if (seq % 25 == 0) {
      current.move_x = static_cast<int>(rng() % 3) - 1;
      current.move_y = static_cast<int>(rng() % 3) - 1;
    }
    current.input_seq = seq;
    inputs[static_cast<size_t>(seq)] = current;
    arrivals.emplace(seq * kTickMs + 30.0 + std::min(late(rng) * 5.0, 60.0), seq);
  }

  InputQueue queue;
  InputCmd last;
  afps::sim::PlayerState server;
  std::vector<afps::sim::PlayerState> client(inputs.size());
  int acked = 0;
  int snapshots = 0;
  int corrections = 0;
  auto arrival = arrivals.begin();
  for (int tick = 1; tick <= kInputs; ++tick) {
    client[static_cast<size_t>(tick)] = client[static_cast<size_t>(tick) - 1];
    StepWithInput(client[static_cast<size_t>(tick)], inputs[static_cast<size_t>(tick)]);
    int newest = 0;
    for (; arrival != arrivals.end() && arrival->first <= tick * kTickMs; ++arrival) {
      newest = std::max(newest, arrival->second);
    }
    // Each message repeats the three inputs before it.
    for (int seq = std::max(1, newest - 3); newest > 0 && seq <= newest; ++seq) {
      queue.Push(inputs[static_cast<size_t>(seq)], tick);
    }
    if (const auto next = queue.Next(tick)) {
      last = *next;
      acked = next->input_seq;
    }
    StepWithInput(server, last);
    if (tick % 3 != 0 || acked == 0) {
      continue;
    }
    ++snapshots;
    const auto &predicted = client[static_cast<size_t>(acked)];
    if (std::hypot(predicted.x - server.x, predicted.y - server.y) > 0.01) {
      ++corrections;
      client[static_cast<size_t>(acked)] = server;
      for (int seq = acked + 1; seq <= tick; ++seq) {
        client[static_cast<size_t>(seq)] = client[static_cast<size_t>(seq) - 1];
        StepWithInput(client[static_cast<size_t>(seq)], inputs[static_cast<size_t>(seq)]);
      }
    }
  }
  // Applying the newest input each tick instead corrects on more than a third of snapshots.
  CHECK(corrections * 100 <= snapshots * 5);
}

TEST_CASE("BuildMatchState carries the match and its standings") {
  MatchState state;
  state.phase = 4;
  state.server_tick = 100;
  state.phase_end_tick = 820;
  state.reset_tick = 820;
  state.kill_limit = 20;
  state.time_limit_seconds = 300;
  state.end_reason = 1;
  state.standings = {{"a", "Ann", 1, 20, 3}, {"b", "Bob", 2, 11, 9}};

  DecodedEnvelope envelope;
  std::string error;
  REQUIRE(DecodeEnvelope(BuildMatchState(state, 5, 4), envelope, error));
  CHECK(envelope.header.msg_type == MessageType::MatchState);
  flatbuffers::Verifier verifier(envelope.payload.data(), envelope.payload.size());
  const auto *parsed = flatbuffers::GetRoot<afps::protocol::MatchState>(envelope.payload.data());
  REQUIRE(parsed->Verify(verifier));
  CHECK(parsed->phase() == afps::protocol::MatchPhase::Results);
  CHECK(parsed->phase_end_tick() == 820);
  CHECK(parsed->reset_tick() == 820);
  CHECK(parsed->end_reason() == afps::protocol::MatchEndReason::KillLimit);
  REQUIRE(parsed->standings()->size() == 2);
  CHECK(parsed->standings()->Get(1)->nickname()->str() == "Bob");
  CHECK(parsed->standings()->Get(1)->kills() == 11);
}

TEST_CASE("BuildPlayerLeft names the player who left") {
  DecodedEnvelope envelope;
  std::string error;
  REQUIRE(DecodeEnvelope(BuildPlayerLeft("client-9", 3, 1), envelope, error));
  CHECK(envelope.header.msg_type == MessageType::PlayerLeft);
  flatbuffers::Verifier verifier(envelope.payload.data(), envelope.payload.size());
  const auto *parsed = flatbuffers::GetRoot<afps::protocol::PlayerLeft>(envelope.payload.data());
  REQUIRE(parsed->Verify(verifier));
  CHECK(parsed->client_id()->str() == "client-9");
}

namespace {
StateSnapshot MakeSnapshot(int index) {
  StateSnapshot snapshot;
  snapshot.server_tick = 300;
  snapshot.client_id = "0123456789abcdef0123456" + std::string(1, static_cast<char>('a' + index));
  snapshot.pos_x = 1.5 + index;
  snapshot.vel_x = 0.25 + index;
  snapshot.health = 100.0 - index;
  snapshot.ammo_in_mag = 30;
  snapshot.view_yaw_q = static_cast<int16_t>(100 + index);
  return snapshot;
}

StateSnapshotDelta MakeDelta(int index) {
  StateSnapshotDelta delta;
  delta.server_tick = 300;
  delta.base_tick = 297;
  delta.mask = kSnapshotMaskPosX | kSnapshotMaskHealth;
  delta.client_id = "delta0123456789abcdef012" + std::string(1, static_cast<char>('a' + index));
  delta.pos_x = 2.5 + index;
  delta.health = 50.0 - index;
  return delta;
}
} // namespace

TEST_CASE("Snapshot batches carry every player once within the size limit") {
  std::vector<StateSnapshot> keyframes;
  std::vector<StateSnapshotDelta> deltas;
  for (int i = 0; i < 12; ++i) {
    keyframes.push_back(MakeSnapshot(i));
    deltas.push_back(MakeDelta(i));
  }
  const auto payloads = BuildSnapshotBatchPayloads(keyframes, deltas);
  CHECK(payloads.size() > 1);
  CHECK(payloads.size() <= 4);
  size_t keyframe_count = 0;
  size_t delta_count = 0;
  for (const auto &payload : payloads) {
    CHECK(payload.size() + kProtocolHeaderBytes <= kMaxSnapshotMessageBytes);
    flatbuffers::Verifier verifier(payload.data(), payload.size());
    REQUIRE(verifier.VerifyBuffer<afps::protocol::SnapshotBatch>());
    const auto *batch = flatbuffers::GetRoot<afps::protocol::SnapshotBatch>(payload.data());
    for (unsigned i = 0; batch->keyframes() && i < batch->keyframes()->size(); ++i) {
      const auto *entry = batch->keyframes()->Get(i);
      const auto &expected = keyframes[keyframe_count++];
      CHECK(entry->client_id()->str() == expected.client_id);
      CHECK(entry->pos_x() == expected.pos_x);
      CHECK(entry->health() == expected.health);
      CHECK(entry->view_yaw_q() == expected.view_yaw_q);
    }
    for (unsigned i = 0; batch->deltas() && i < batch->deltas()->size(); ++i) {
      const auto *entry = batch->deltas()->Get(i);
      const auto &expected = deltas[delta_count++];
      CHECK(entry->client_id()->str() == expected.client_id);
      CHECK(entry->base_tick() == 297);
      CHECK(entry->mask() == expected.mask);
      CHECK(entry->pos_x() == expected.pos_x);
    }
  }
  CHECK(keyframe_count == keyframes.size());
  CHECK(delta_count == deltas.size());
}

TEST_CASE("Snapshot batches handle no players and a limit smaller than one") {
  CHECK(BuildSnapshotBatchPayloads({}, {}).empty());
  const auto payloads = BuildSnapshotBatchPayloads({MakeSnapshot(0), MakeSnapshot(1)}, {}, 10);
  CHECK(payloads.size() == 2);
}
