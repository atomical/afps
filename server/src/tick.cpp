#include "tick.h"

#include "thread_priority.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstdlib>
#include <iterator>
#include <limits>
#include <type_traits>
#include <unordered_set>
#include <utility>
#include <vector>

TickAccumulator::TickAccumulator(int tick_rate) {
  tick_rate_ = tick_rate <= 0 ? 1 : tick_rate;
  const auto seconds_per_tick = std::chrono::duration<double>(1.0 / tick_rate_);
  tick_duration_ = std::chrono::duration_cast<Clock::duration>(seconds_per_tick);
  if (tick_duration_.count() <= 0) {
    tick_duration_ = Clock::duration{1};
  }
}

int TickAccumulator::Advance(Clock::time_point now) {
  if (!initialized_) {
    initialized_ = true;
    next_tick_time_ = now + tick_duration_;
    return 0;
  }
  if (now < next_tick_time_) {
    return 0;
  }
  const auto elapsed = now - next_tick_time_;
  const auto ticks_due = 1 + elapsed / tick_duration_;
  last_delay_ = elapsed;
  last_dropped_ = std::max<int64_t>(0, static_cast<int64_t>(ticks_due) - max_catch_up_ticks());
  if (ticks_due > max_catch_up_ticks()) {
    next_tick_time_ = now + tick_duration_;
    return max_catch_up_ticks();
  }
  next_tick_time_ += tick_duration_ * ticks_due;
  return static_cast<int>(ticks_due);
}

int TickAccumulator::max_catch_up_ticks() const {
  return std::max(1, tick_rate_ / 2);
}

int TickAccumulator::tick_rate() const {
  return tick_rate_;
}

TickAccumulator::Clock::duration TickAccumulator::tick_duration() const {
  return tick_duration_;
}

TickAccumulator::Clock::time_point TickAccumulator::next_tick_time() const {
  return next_tick_time_;
}

bool TickAccumulator::initialized() const {
  return initialized_;
}

#ifdef AFPS_ENABLE_WEBRTC
#include "damage_direction.h"
#include "protocol.h"
#include "weapon_config.h"
#include "world_hit.h"

#include <chrono>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>

namespace {
using afps::server::ResolveDetailedWorldRaycast;
using afps::server::ResolveWorldHitBackendMode;
using afps::server::ResolveWorldRaycast;
using afps::server::ToSurfaceType;
using afps::server::WorldHitBackendMode;
using afps::server::WorldHitBackendModeName;
using afps::server::WorldHitBackendName;
using afps::server::WorldHitResult;

constexpr double kPi = 3.14159265358979323846;
constexpr double kProjectileTtlSeconds = 3.0;
constexpr double kProjectileRadius = 0.15;
constexpr double kHitDistanceStepMeters = 0.01;
constexpr double kShotTracePositionStepMeters = 0.01;
constexpr double kProjectilePositionStepMeters = 0.01;
constexpr double kProjectileVelocityStepMetersPerSecond = 0.01;
constexpr double kProjectileTtlStepSeconds = 0.01;
constexpr double kNearMissExtraRadius = 0.75;
constexpr double kEnergyHeatPerShot = 0.06;
constexpr double kEnergyCoolPerSecond = 0.25;
constexpr double kEnergyVentCoolPerSecond = 0.6;
constexpr double kEnergyVentSeconds = 1.5;
constexpr double kTraceCullDistanceMeters = 85.0;
constexpr double kShotMuzzleOffsetMeters = 0.2;
constexpr double kShotNearMuzzleGraceMeters = 0.22;
constexpr double kShotRetraceEpsilonMeters = 0.02;

// Longer than InputQueue ever holds an input back.
constexpr int kMaxFireHoldTicks = 10;
constexpr uint8_t kPlayerFlagAds = 1 << 0;
constexpr uint8_t kPlayerFlagSprint = 1 << 1;
constexpr uint8_t kPlayerFlagReloading = 1 << 2;
constexpr uint8_t kPlayerFlagShieldActive = 1 << 3;
constexpr uint8_t kPlayerFlagOverheated = 1 << 4;
constexpr uint8_t kPlayerFlagCrouched = 1 << 5;
constexpr uint8_t kPlayerFlagGrappling = 1 << 6;
constexpr double kGrapplePositionStepMeters = 0.01;

constexpr uint32_t kLoadoutSuppressor = 1u << 0;
constexpr uint32_t kLoadoutCompensator = 1u << 1;
constexpr uint32_t kLoadoutOptic = 1u << 2;
constexpr uint32_t kLoadoutExtendedMag = 1u << 3;
constexpr uint32_t kLoadoutGrip = 1u << 4;

bool IsEnergyWeapon(const afps::weapons::WeaponDef *weapon) {
  if (!weapon) {
    return false;
  }
  if (weapon->id.rfind("ENERGY", 0) == 0) {
    return true;
  }
  return weapon->sfx_profile.rfind("ENERGY", 0) == 0;
}

uint16_t QuantizeU16(double value, double step) {
  if (!std::isfinite(value) || !std::isfinite(step) || step <= 0.0) {
    return 0;
  }
  const double clamped = std::max(0.0, value);
  const uint64_t q = static_cast<uint64_t>(std::llround(clamped / step));
  return static_cast<uint16_t>(std::min<uint64_t>(q, std::numeric_limits<uint16_t>::max()));
}

int16_t QuantizeI16(double value, double step) {
  if (!std::isfinite(value) || !std::isfinite(step) || step <= 0.0) {
    return 0;
  }
  const int64_t q = static_cast<int64_t>(std::llround(value / step));
  const int64_t clamped =
      std::max<int64_t>(std::numeric_limits<int16_t>::min(),
                        std::min<int64_t>(std::numeric_limits<int16_t>::max(), q));
  return static_cast<int16_t>(clamped);
}

int16_t QuantizeYaw(double yaw_rad) {
  if (!std::isfinite(yaw_rad)) {
    return 0;
  }
  const double wrapped = std::fmod(yaw_rad + kPi, 2.0 * kPi);
  const double normalized = (wrapped < 0.0 ? wrapped + 2.0 * kPi : wrapped) - kPi;
  const double q = normalized / kPi;
  return static_cast<int16_t>(std::llround(std::max(-1.0, std::min(1.0, q)) * 32767.0));
}

int16_t QuantizePitch(double pitch_rad) {
  if (!std::isfinite(pitch_rad)) {
    return 0;
  }
  const double max_pitch = (kPi / 2.0) - 0.01;
  const double clamped = std::max(-max_pitch, std::min(max_pitch, pitch_rad));
  const double q = clamped / max_pitch;
  return static_cast<int16_t>(std::llround(std::max(-1.0, std::min(1.0, q)) * 32767.0));
}

struct OctEncoded16 {
  int16_t x = 0;
  int16_t y = 0;
};

double SignNotZero(double value) {
  return value < 0.0 ? -1.0 : 1.0;
}

OctEncoded16 EncodeOct16(double x, double y, double z) {
  if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(z)) {
    return {};
  }
  const double l1 = std::abs(x) + std::abs(y) + std::abs(z);
  if (l1 <= 1e-12) {
    return {};
  }
  x /= l1;
  y /= l1;
  z /= l1;
  if (z < 0.0) {
    const double ox = (1.0 - std::abs(y)) * SignNotZero(x);
    const double oy = (1.0 - std::abs(x)) * SignNotZero(y);
    x = ox;
    y = oy;
  }
  x = std::max(-1.0, std::min(1.0, x));
  y = std::max(-1.0, std::min(1.0, y));
  return {static_cast<int16_t>(std::llround(x * 32767.0)),
          static_cast<int16_t>(std::llround(y * 32767.0))};
}

double RaycastAabb2D(double origin_x, double origin_y, double dir_x, double dir_y, double min_x,
                     double max_x, double min_y, double max_y) {
  const double inf = std::numeric_limits<double>::infinity();
  const double epsilon = 1e-8;
  double t_min = -inf;
  double t_max = inf;

  auto update_axis = [&](double origin, double dir, double min_bound, double max_bound) -> bool {
    if (std::abs(dir) < epsilon) {
      return origin >= min_bound && origin <= max_bound;
    }
    double t1 = (min_bound - origin) / dir;
    double t2 = (max_bound - origin) / dir;
    if (t1 > t2) {
      std::swap(t1, t2);
    }
    t_min = std::max(t_min, t1);
    t_max = std::min(t_max, t2);
    return t_min <= t_max;
  };

  if (!update_axis(origin_x, dir_x, min_x, max_x)) {
    return inf;
  }
  if (!update_axis(origin_y, dir_y, min_y, max_y)) {
    return inf;
  }
  if (t_max < 0.0) {
    return inf;
  }
  if (t_min >= 0.0) {
    return t_min;
  }
  return t_max;
}

struct ShadowDetailedWorldHit {
  bool hit = false;
  double distance = 0.0;
  afps::combat::Vec3 position{};
  afps::combat::Vec3 normal{};
  std::string prefab_id;
  uint32_t instance_id = 0;
  int face_id = -1;
};

std::string EscapeJsonText(const std::string &value) {
  std::string out;
  out.reserve(value.size());
  for (unsigned char ch : value) {
    switch (ch) {
    case '"':
      out += "\\\"";
      break;
    case '\\':
      out += "\\\\";
      break;
    case '\b':
      out += "\\b";
      break;
    case '\f':
      out += "\\f";
      break;
    case '\n':
      out += "\\n";
      break;
    case '\r':
      out += "\\r";
      break;
    case '\t':
      out += "\\t";
      break;
    default:
      if (ch < 0x20) {
        out += '?';
      } else {
        out.push_back(static_cast<char>(ch));
      }
      break;
    }
  }
  return out;
}

bool EnvFlagEnabled(const char *raw) {
  if (!raw) {
    return false;
  }
  std::string value(raw);
  value.erase(std::remove_if(value.begin(), value.end(),
                             [](unsigned char ch) { return std::isspace(ch) != 0; }),
              value.end());
  std::transform(value.begin(), value.end(), value.begin(),
                 [](unsigned char ch) { return static_cast<char>(std::tolower(ch)); });
  return value == "1" || value == "true" || value == "yes" || value == "on";
}

bool ShouldLogShotDebug() {
  return EnvFlagEnabled(std::getenv("AFPS_LOG_SHOTS"));
}

std::string ShotDebugLogPath() {
  const char *raw = std::getenv("AFPS_SHOT_LOG_PATH");
  if (raw && raw[0] != '\0') {
    return raw;
  }
  return "tmp/shot_debug.log";
}

void WriteShotDebugLine(const std::string &line) {
  std::cout << line << "\n";

  static std::string path;
  static bool warned = false;
  static std::ofstream stream;
  if (std::string wanted = ShotDebugLogPath(); !stream.is_open() || wanted != path) {
    path = std::move(wanted);
    stream.close();
    stream.clear();
    std::error_code ec;
    const std::filesystem::path fs_path(path);
    if (fs_path.has_parent_path()) {
      std::filesystem::create_directories(fs_path.parent_path(), ec);
      if (ec && !warned) {
        std::cerr << "[warn] failed to create shot log directory: " << ec.message() << "\n";
        warned = true;
      }
    }
    stream.open(path, std::ios::out | std::ios::app);
    if (!stream.good() && !warned) {
      std::cerr << "[warn] failed to open shot log file: " << path << "\n";
      warned = true;
    }
  }
  if (!stream.good()) {
    return;
  }
  stream << line << "\n";
  stream.flush();
}

const char *HitKindName(HitKind hit_kind) {
  switch (hit_kind) {
  case HitKind::World:
    return "world";
  case HitKind::Player:
    return "player";
  case HitKind::None:
  default:
    return "none";
  }
}

const char *SurfaceTypeName(SurfaceType surface) {
  switch (surface) {
  case SurfaceType::Metal:
    return "metal";
  case SurfaceType::Dirt:
    return "dirt";
  case SurfaceType::Energy:
    return "energy";
  case SurfaceType::Stone:
  default:
    return "stone";
  }
}

void WriteVec3Json(std::ostream &out, const afps::combat::Vec3 &value) {
  out << "{\"x\":" << value.x << ",\"y\":" << value.y << ",\"z\":" << value.z << "}";
}

void WriteWorldHitJson(std::ostream &out, const WorldHitResult &hit) {
  out << "{\"hit\":" << (hit.hit ? "true" : "false")
      << ",\"distance\":" << (std::isfinite(hit.distance) ? hit.distance : -1.0)
      << ",\"collider_id\":" << hit.collider_id << ",\"backend\":\""
      << WorldHitBackendName(hit.backend) << "\""
      << ",\"instance_id\":" << hit.instance_id << ",\"prefab_id\":\""
      << EscapeJsonText(hit.prefab_id) << "\""
      << ",\"face_id\":" << hit.face_id << ",\"surface\":\"" << SurfaceTypeName(hit.surface) << "\""
      << ",\"position\":";
  WriteVec3Json(out, hit.position);
  out << ",\"normal\":";
  WriteVec3Json(out, hit.normal);
  out << "}";
}

void WriteShadowWorldHitJson(std::ostream &out, const ShadowDetailedWorldHit &hit) {
  out << "{\"hit\":" << (hit.hit ? "true" : "false")
      << ",\"distance\":" << (std::isfinite(hit.distance) ? hit.distance : -1.0)
      << ",\"instance_id\":" << hit.instance_id << ",\"prefab_id\":\""
      << EscapeJsonText(hit.prefab_id) << "\""
      << ",\"face_id\":" << hit.face_id << ",\"position\":";
  WriteVec3Json(out, hit.position);
  out << ",\"normal\":";
  WriteVec3Json(out, hit.normal);
  out << "}";
}

void LogHitscanShotDebug(int server_tick, const std::string &shooter_id,
                         const std::string &weapon_id, int weapon_slot, int shot_seq,
                         double estimated_tick, const FireWeaponRequest &request,
                         const afps::combat::Vec3 &origin, const afps::combat::Vec3 &muzzle,
                         const afps::combat::Vec3 &dir, double max_range, double intended_distance,
                         const afps::combat::HitResult &player_hit,
                         const WorldHitResult &eye_world_hit, bool muzzle_block_checked,
                         const WorldHitResult &muzzle_block_hit, bool retry_attempted,
                         bool retry_suppressed, bool retry_hit,
                         const WorldHitResult &retry_world_hit, const char *world_hit_source,
                         WorldHitBackendMode world_hit_backend_mode,
                         const WorldHitResult &final_world_hit, bool shadow_world_checked,
                         const ShadowDetailedWorldHit &shadow_world_hit, HitKind final_hit_kind,
                         const std::string &final_hit_target, double final_hit_distance,
                         const afps::combat::Vec3 &final_hit_position,
                         const afps::combat::Vec3 &final_hit_normal, SurfaceType final_surface) {
  // Clients can only label a line, not turn logging on: it writes to disk on every shot.
  if (!ShouldLogShotDebug()) {
    return;
  }

  std::ostringstream out;
  out << "{\"event\":\"shot_debug\""
      << ",\"server_tick\":" << server_tick << ",\"shooter_id\":\"" << EscapeJsonText(shooter_id)
      << "\""
      << ",\"shot_seq\":" << shot_seq << ",\"client_shot_seq\":" << request.client_shot_seq
      << ",\"estimated_tick\":" << estimated_tick << ",\"weapon_slot\":" << weapon_slot
      << ",\"weapon_id\":\"" << EscapeJsonText(weapon_id) << "\""
      << ",\"log_mode\":\"" << (request.debug_enabled ? "client_debug" : "env") << "\""
      << ",\"max_range\":" << (std::isfinite(max_range) ? max_range : -1.0)
      << ",\"intended_distance\":" << (std::isfinite(intended_distance) ? intended_distance : -1.0)
      << ",\"client_debug\":{\"enabled\":" << (request.debug_enabled ? "true" : "false")
      << ",\"player_pos\":{\"x\":" << request.debug_player_pos_x
      << ",\"y\":" << request.debug_player_pos_y << ",\"z\":" << request.debug_player_pos_z << "}"
      << ",\"view\":{\"yaw\":" << request.debug_view_yaw
      << ",\"pitch\":" << request.debug_view_pitch << "}"
      << ",\"projection_telemetry_enabled\":"
      << (request.debug_projection_telemetry_enabled ? "true" : "false") << "}"
      << ",\"origin\":";
  WriteVec3Json(out, origin);
  out << ",\"muzzle\":";
  WriteVec3Json(out, muzzle);
  out << ",\"dir\":";
  WriteVec3Json(out, dir);
  out << ",\"player_hit\":{\"hit\":" << (player_hit.hit ? "true" : "false") << ",\"target_id\":\""
      << EscapeJsonText(player_hit.target_id) << "\""
      << ",\"distance\":" << (std::isfinite(player_hit.distance) ? player_hit.distance : -1.0)
      << ",\"position\":";
  WriteVec3Json(out, player_hit.position);
  out << "}"
      << ",\"world_hit_backend_mode\":\"" << WorldHitBackendModeName(world_hit_backend_mode) << "\""
      << ",\"world_hit_source\":\"" << (world_hit_source ? world_hit_source : "unknown") << "\""
      << ",\"world_eye\":";
  WriteWorldHitJson(out, eye_world_hit);
  out << ",\"world_muzzle_checked\":" << (muzzle_block_checked ? "true" : "false")
      << ",\"world_muzzle\":";
  WriteWorldHitJson(out, muzzle_block_hit);
  out << ",\"world_retry_attempted\":" << (retry_attempted ? "true" : "false")
      << ",\"world_retry_suppressed\":" << (retry_suppressed ? "true" : "false")
      << ",\"world_retry_hit\":" << (retry_hit ? "true" : "false") << ",\"world_retry\":";
  WriteWorldHitJson(out, retry_world_hit);
  out << ",\"world_shadow_checked\":" << (shadow_world_checked ? "true" : "false")
      << ",\"world_shadow\":";
  WriteShadowWorldHitJson(out, shadow_world_hit);
  out << ",\"world_final\":";
  WriteWorldHitJson(out, final_world_hit);
  out << ",\"final\":{\"kind\":\"" << HitKindName(final_hit_kind) << "\""
      << ",\"target_id\":\"" << EscapeJsonText(final_hit_target) << "\""
      << ",\"distance\":" << (std::isfinite(final_hit_distance) ? final_hit_distance : -1.0)
      << ",\"surface\":\"" << SurfaceTypeName(final_surface) << "\""
      << ",\"position\":";
  WriteVec3Json(out, final_hit_position);
  out << ",\"normal\":";
  WriteVec3Json(out, final_hit_normal);
  out << "}}";
  WriteShotDebugLine(out.str());
}

void LogClientDecalDebug(int server_tick, const std::string &connection_id, const InputCmd &cmd,
                         const afps::sim::PlayerState *player_state) {
  if (!cmd.debug_decal_report_present || !ShouldLogShotDebug()) {
    return;
  }

  std::ostringstream out;
  out << "{\"event\":\"client_decal_debug\""
      << ",\"server_tick\":" << server_tick << ",\"connection_id\":\""
      << EscapeJsonText(connection_id) << "\""
      << ",\"input_seq\":" << cmd.input_seq
      << ",\"client_report\":{\"server_tick\":" << cmd.debug_decal_server_tick
      << ",\"shot_seq\":" << cmd.debug_decal_shot_seq
      << ",\"hit_kind\":" << static_cast<int>(cmd.debug_decal_hit_kind)
      << ",\"surface_type\":" << static_cast<int>(cmd.debug_decal_surface_type)
      << ",\"authoritative_world_hit\":"
      << (cmd.debug_decal_authoritative_world_hit ? "true" : "false")
      << ",\"used_projected_hit\":" << (cmd.debug_decal_used_projected_hit ? "true" : "false")
      << ",\"used_impact_projection\":"
      << (cmd.debug_decal_used_impact_projection ? "true" : "false")
      << ",\"decal_spawned\":" << (cmd.debug_decal_spawned ? "true" : "false")
      << ",\"decal_in_frustum\":" << (cmd.debug_decal_in_frustum ? "true" : "false")
      << ",\"decal_distance\":" << cmd.debug_decal_distance
      << ",\"decal_position\":{\"x\":" << cmd.debug_decal_position_x
      << ",\"y\":" << cmd.debug_decal_position_y << ",\"z\":" << cmd.debug_decal_position_z << "}"
      << ",\"decal_normal\":{\"x\":" << cmd.debug_decal_normal_x
      << ",\"y\":" << cmd.debug_decal_normal_y << ",\"z\":" << cmd.debug_decal_normal_z << "}"
      << ",\"trace_hit_position\":{\"x\":" << cmd.debug_trace_hit_position_x
      << ",\"y\":" << cmd.debug_trace_hit_position_y << ",\"z\":" << cmd.debug_trace_hit_position_z
      << "}"
      << ",\"trace_hit_normal\":{\"x\":" << cmd.debug_trace_hit_normal_x
      << ",\"y\":" << cmd.debug_trace_hit_normal_y << ",\"z\":" << cmd.debug_trace_hit_normal_z
      << "}"
      << "}"
      << ",\"server_view\":{\"yaw\":" << cmd.view_yaw << ",\"pitch\":" << cmd.view_pitch << "}";
  if (player_state) {
    out << ",\"server_player\":{\"x\":" << player_state->x << ",\"y\":" << player_state->y
        << ",\"z\":" << player_state->z << "}";
  } else {
    out << ",\"server_player\":null";
  }
  out << "}";
  WriteShotDebugLine(out.str());
}

double Clamp01(double value) {
  if (!std::isfinite(value)) {
    return 0.0;
  }
  return std::max(0.0, std::min(1.0, value));
}

afps::combat::Vec3 Add(const afps::combat::Vec3 &a, const afps::combat::Vec3 &b) {
  return {a.x + b.x, a.y + b.y, a.z + b.z};
}

afps::combat::Vec3 Sub(const afps::combat::Vec3 &a, const afps::combat::Vec3 &b) {
  return {a.x - b.x, a.y - b.y, a.z - b.z};
}

afps::combat::Vec3 Mul(const afps::combat::Vec3 &v, double s) {
  return {v.x * s, v.y * s, v.z * s};
}

double Dot(const afps::combat::Vec3 &a, const afps::combat::Vec3 &b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

afps::combat::Vec3 Cross(const afps::combat::Vec3 &a, const afps::combat::Vec3 &b) {
  return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x};
}

afps::combat::Vec3 Normalize(const afps::combat::Vec3 &v) {
  const double len = std::sqrt(Dot(v, v));
  if (!std::isfinite(len) || len <= 1e-8) {
    return {0.0, -1.0, 0.0};
  }
  return {v.x / len, v.y / len, v.z / len};
}

double Clamp(double value, double min_value, double max_value);

ShadowDetailedWorldHit
ResolveShadowDetailedWorldHitscan(const afps::combat::Vec3 &origin, const afps::combat::Vec3 &dir,
                                  double max_distance,
                                  const std::vector<afps::world::StaticMeshInstance> &instances,
                                  const afps::world::CollisionMeshRegistry &registry,
                                  const std::unordered_map<std::string, size_t> &prefab_lookup) {
  ShadowDetailedWorldHit out;
  const WorldHitResult hit =
      ResolveDetailedWorldRaycast(origin, dir, max_distance, instances, registry, prefab_lookup);
  if (!hit.hit) {
    return out;
  }
  out.hit = true;
  out.distance = hit.distance;
  out.position = hit.position;
  out.normal = hit.normal;
  out.prefab_id = hit.prefab_id;
  out.instance_id = hit.instance_id;
  out.face_id = hit.face_id;
  return out;
}

afps::combat::ViewAngles ViewFromDirection(const afps::combat::Vec3 &dir) {
  const afps::combat::Vec3 safe_dir = Normalize(dir);
  const double clamped_z = Clamp(safe_dir.z, -1.0, 1.0);
  const double pitch = -std::asin(clamped_z); // Inverse of ViewDirection: positive looks down.
  const double yaw = std::atan2(safe_dir.x, -safe_dir.y);
  return afps::combat::SanitizeViewAngles(yaw, pitch);
}

afps::combat::Vec3 ApplySpread(const afps::combat::Vec3 &dir, double spread_deg,
                               const afps::spread::Sample &sample) {
  const afps::combat::Vec3 forward = Normalize(dir);
  if (!std::isfinite(spread_deg) || spread_deg <= 0.0) {
    return forward;
  }
  double spread_rad = spread_deg * (kPi / 180.0);
  spread_rad = std::max(0.0, std::min(spread_rad, kPi * 0.5));
  const double cos_max = std::cos(spread_rad);
  // Bias shots modestly toward the cone center so close-range fire does not
  // feel excessively wild while preserving the configured max spread angle.
  const double radial = std::pow(sample.radius, 1.85);
  const double cos_theta = 1.0 - radial * (1.0 - cos_max);
  const double sin_theta = std::sqrt(std::max(0.0, 1.0 - cos_theta * cos_theta));
  const double phi = 2.0 * kPi * sample.angle;
  afps::combat::Vec3 up{0.0, 0.0, 1.0};
  afps::combat::Vec3 right = Cross(up, forward);
  if (Dot(right, right) < 1e-6) {
    right = {1.0, 0.0, 0.0};
  }
  right = Normalize(right);
  const afps::combat::Vec3 true_up = Normalize(Cross(forward, right));
  const afps::combat::Vec3 spread_dir =
      Add(Add(Mul(forward, cos_theta), Mul(right, sin_theta * std::cos(phi))),
          Mul(true_up, sin_theta * std::sin(phi)));
  return Normalize(spread_dir);
}

double Clamp(double value, double min_value, double max_value) {
  if (!std::isfinite(value)) {
    return min_value;
  }
  return std::max(min_value, std::min(max_value, value));
}

double SegmentSegmentDistanceSquared(const afps::combat::Vec3 &p1, const afps::combat::Vec3 &q1,
                                     const afps::combat::Vec3 &p2, const afps::combat::Vec3 &q2) {
  const double kEps = 1e-12;
  const afps::combat::Vec3 d1 = Sub(q1, p1);
  const afps::combat::Vec3 d2 = Sub(q2, p2);
  const afps::combat::Vec3 r = Sub(p1, p2);
  const double a = Dot(d1, d1);
  const double e = Dot(d2, d2);
  const double f = Dot(d2, r);

  double s = 0.0;
  double t = 0.0;

  if (a <= kEps && e <= kEps) {
    return Dot(r, r);
  }
  if (a <= kEps) {
    s = 0.0;
    t = Clamp(f / e, 0.0, 1.0);
  } else {
    const double c = Dot(d1, r);
    if (e <= kEps) {
      t = 0.0;
      s = Clamp(-c / a, 0.0, 1.0);
    } else {
      const double b = Dot(d1, d2);
      const double denom = a * e - b * b;
      if (std::abs(denom) > kEps) {
        s = Clamp((b * f - c * e) / denom, 0.0, 1.0);
      } else {
        s = 0.0;
      }
      t = (b * s + f) / e;
      if (t < 0.0) {
        t = 0.0;
        s = Clamp(-c / a, 0.0, 1.0);
      } else if (t > 1.0) {
        t = 1.0;
        s = Clamp((b - c) / a, 0.0, 1.0);
      }
    }
  }

  const afps::combat::Vec3 c1 = Add(p1, Mul(d1, s));
  const afps::combat::Vec3 c2 = Add(p2, Mul(d2, t));
  const afps::combat::Vec3 diff = Sub(c1, c2);
  return Dot(diff, diff);
}

void LogSpawnState(const std::string &connection_id, const afps::sim::PlayerState &state,
                   const char *reason) {
  std::cout << "{\"event\":\"spawn\",\"connection_id\":\"" << connection_id << "\",\"reason\":\""
            << (reason ? reason : "unknown") << "\",\"x\":" << state.x << ",\"y\":" << state.y
            << ",\"z\":" << state.z << "}\n";
}
} // namespace

TickLoop::TickLoop(SignalingStore &store, int tick_rate, int snapshot_keyframe_interval,
                   uint32_t map_seed, const afps::world::MapWorldOptions &map_options,
                   const afps::match::Config &match_config,
                   const afps::bots::Config &bot_config)
    : store_(store), accumulator_(tick_rate), match_(match_config, tick_rate),
      snapshot_keyframe_interval_(snapshot_keyframe_interval), map_seed_(map_seed),
      map_options_(map_options) {
  pose_history_limit_ = std::max(1, accumulator_.tick_rate() * 2);
  std::string weapon_error;
  weapon_config_ =
      afps::weapons::LoadWeaponConfig(afps::weapons::ResolveWeaponConfigPath(), weapon_error);
  if (!weapon_error.empty()) {
    std::cerr << "[warn] " << weapon_error << "\n";
  }
  const auto generated =
      afps::world::GenerateMapWorld(sim_config_, map_seed_, accumulator_.tick_rate(), map_options_);
  collision_world_ = generated.collision_world;
  walkable_area_ = afps::spawn::WalkableArea(collision_world_, sim_config_);
  static_mesh_instances_ = generated.static_mesh_instances;
  collider_instance_lookup_.clear();
  for (const auto &instance : static_mesh_instances_) {
    if (instance.first_collider_id <= 0 || instance.last_collider_id < instance.first_collider_id) {
      continue;
    }
    for (int collider_id = instance.first_collider_id; collider_id <= instance.last_collider_id;
         ++collider_id) {
      collider_instance_lookup_[collider_id] = instance.instance_id;
    }
  }
  std::string collision_mesh_error;
  collision_mesh_registry_loaded_ =
      afps::world::LoadCollisionMeshRegistry(collision_mesh_registry_, collision_mesh_error);
  collision_mesh_prefab_lookup_.clear();
  if (!collision_mesh_registry_loaded_) {
    if (!collision_mesh_error.empty()) {
      std::cerr << "[warn] " << collision_mesh_error << "\n";
    }
  } else {
    collision_mesh_prefab_lookup_.reserve(collision_mesh_registry_.prefabs.size());
    for (size_t i = 0; i < collision_mesh_registry_.prefabs.size(); ++i) {
      const std::string &id = collision_mesh_registry_.prefabs[i].id;
      if (!id.empty()) {
        collision_mesh_prefab_lookup_[id] = i;
      }
    }
  }
  std::cout << "{\"event\":\"world_hit_backend_mode\",\"mode\":\""
            << WorldHitBackendModeName(ResolveWorldHitBackendMode())
            << "\",\"collision_mesh_enabled\":"
            << ((collision_mesh_registry_loaded_ && !static_mesh_instances_.empty()) ? "true"
                                                                                     : "false")
            << "}\n";
  pickups_.clear();
  pickups_.reserve(generated.pickups.size());
  for (const auto &pickup : generated.pickups) {
    pickups_.push_back({pickup, true, -1});
  }
  bots_ = std::make_unique<afps::bots::Bots>(bot_config, collision_world_, sim_config_,
                                             walkable_area_, weapon_config_,
                                             accumulator_.tick_rate());
}

TickLoop::~TickLoop() {
  Stop();
}

void TickLoop::Start() {
  if (running_.exchange(true)) {
    return;
  }
  thread_ = std::thread(&TickLoop::Run, this);
}

void TickLoop::Stop() {
  if (!running_.exchange(false)) {
    return;
  }
  if (thread_.joinable()) {
    thread_.join();
  }
}

afps::sim::PlayerState TickLoop::MakeSpawnState(const std::string &connection_id) {
  afps::spawn::Situation situation;
  for (const auto &[id, state] : players_) {
    const auto combat_iter = combat_states_.find(id);
    if (id != connection_id && combat_iter != combat_states_.end() && combat_iter->second.alive) {
      situation.enemies.push_back(state);
    }
  }
  const double tick_rate = std::max(1, accumulator_.tick_rate());
  recent_deaths_.erase(std::remove_if(recent_deaths_.begin(), recent_deaths_.end(),
                                      [&](const RecentDeath &death) {
                                        return server_tick_ - death.tick >
                                               afps::spawn::kDeathMemorySeconds * tick_rate;
                                      }),
                       recent_deaths_.end());
  for (const auto &death : recent_deaths_) {
    situation.deaths.push_back({death.position, (server_tick_ - death.tick) / tick_rate});
  }
  const afps::spawn::Point point = afps::spawn::ChooseSpawn(
      walkable_area_, collision_world_, sim_config_, situation, spawn_rng_);
  afps::sim::PlayerState state;
  state.x = point.x;
  state.y = point.y;
  return state;
}

void TickLoop::Run() {
  if (!RaisePeriodicThreadPriority(accumulator_.tick_duration())) {
    std::cout << "[tick] running at normal priority, so other programs can delay ticks\n";
  }
  last_log_time_ = TickAccumulator::Clock::now();
  while (running_.load()) {
    auto now = TickAccumulator::Clock::now();
    const int ticks = accumulator_.Advance(now);
    if (ticks == 0) {
      std::this_thread::sleep_until(accumulator_.next_tick_time());
      continue;
    }
    RecordAdvance(ticks);
    auto &metrics = store_.tick_metrics();
    for (int i = 0; i < ticks; ++i) {
      const auto step_start = TickAccumulator::Clock::now();
      const double cpu_start = ThreadCpuSeconds();
      Step();
      ++tick_count_;
      metrics.cpu_seconds.Add(ThreadCpuSeconds() - cpu_start);
      metrics.duration_seconds.Add(
          std::chrono::duration<double>(TickAccumulator::Clock::now() - step_start).count());
      metrics.run.fetch_add(1, std::memory_order_relaxed);
    }
    RecordInputQueues();
    now = TickAccumulator::Clock::now();
    if (now - last_log_time_ >= std::chrono::seconds(1)) {
      const auto connections = store_.ConnectionCount();
      std::cout << "[tick] rate=" << accumulator_.tick_rate() << " ticks=" << tick_count_
                << " conns=" << connections << " batches=" << batch_count_
                << " inputs=" << input_count_ << " snapshots=" << snapshot_count_ << "\n";
      tick_count_ = 0;
      batch_count_ = 0;
      input_count_ = 0;
      snapshot_count_ = 0;
      last_log_time_ = now;
    }
  }
}

void TickLoop::RecordAdvance(int ticks) {
  auto &metrics = store_.tick_metrics();
  const auto delay = accumulator_.last_delay();
  const int64_t dropped = accumulator_.last_dropped();
  metrics.start_delay_seconds.Add(std::chrono::duration<double>(delay).count());
  metrics.due.fetch_add(static_cast<uint64_t>(ticks + dropped), std::memory_order_relaxed);
  metrics.dropped.fetch_add(static_cast<uint64_t>(dropped), std::memory_order_relaxed);
  // Every tick but the last was due at least one interval ago.
  metrics.late.fetch_add(static_cast<uint64_t>(dropped > 0 ? ticks : ticks - 1),
                         std::memory_order_relaxed);
}

void TickLoop::RecordInputQueues() {
  size_t total = 0;
  size_t longest = 0;
  for (const auto &entry : input_queues_) {
    total += entry.second.size();
    longest = std::max(longest, entry.second.size());
  }
  auto &metrics = store_.tick_metrics();
  metrics.players.store(players_.size(), std::memory_order_relaxed);
  metrics.queued_inputs.store(total, std::memory_order_relaxed);
  metrics.queued_inputs_max.store(longest, std::memory_order_relaxed);
}

void TickLoop::Step() {
  server_tick_ += 1;

  // Everyone playing. Only connection_ids can be sent anything: the rest are bots.
  const auto connection_ids = store_.ReadyConnectionIds();
  const auto active_ids = AddBots(connection_ids);
  std::unordered_set<std::string> active_set(active_ids.begin(), active_ids.end());
  auto prune = [&active_set](auto &map) {
    for (auto iter = map.begin(); iter != map.end();) {
      if (active_set.find(iter->first) == active_set.end()) {
        iter = map.erase(iter);
      } else {
        ++iter;
      }
    }
  };
  KeepDepartedScores(active_set);
  prune(identities_);
  // Every player simulated last tick is in players_, so those missing now have left.
  for (const auto &entry : players_) {
    if (active_set.find(entry.first) != active_set.end()) {
      continue;
    }
    for (const auto &recipient_id : connection_ids) {
      store_.SendReliable(recipient_id,
                          BuildPlayerLeft(entry.first, store_.NextServerMessageSeq(recipient_id),
                                          store_.LastClientMessageSeq(recipient_id)));
    }
  }
  prune(input_queues_);
  prune(last_inputs_);
  prune(players_);
  prune(last_input_seq_);
  prune(snapshot_acks_);
  prune(last_full_snapshots_);
  prune(snapshot_sequence_);
  prune(weapon_states_);
  prune(loadout_bits_);
  prune(pose_histories_);
  prune(combat_states_);
  for (auto iter = match_state_sent_.begin(); iter != match_state_sent_.end();) {
    iter = active_set.count(*iter) == 0 ? match_state_sent_.erase(iter) : std::next(iter);
  }
  for (auto iter = pickup_sync_sent_.begin(); iter != pickup_sync_sent_.end();) {
    if (active_set.find(*iter) == active_set.end()) {
      iter = pickup_sync_sent_.erase(iter);
    } else {
      ++iter;
    }
  }

  struct FireEvent {
    std::string connection_id;
    FireWeaponRequest request;
    double rewind_tick = 0.0;
    double waited = 0.0; // seconds held back by the weapon switch lockout
    std::optional<double> shooter_tick; // set once the shot has been held back
  };
  std::vector<FireEvent> fire_events;
  struct ShockwaveEvent {
    std::string connection_id;
    afps::combat::Vec3 origin{};
  };
  std::vector<ShockwaveEvent> shockwave_events;

  std::unordered_map<std::string, std::vector<FxEventData>> fx_events;
  fx_events.reserve(active_ids.size());
  std::unordered_map<std::string, std::vector<FxEventData>> reliable_decal_events;
  reliable_decal_events.reserve(active_ids.size());
  for (const auto &connection_id : connection_ids) {
    fx_events.emplace(connection_id, std::vector<FxEventData>{});
    reliable_decal_events.emplace(connection_id, std::vector<FxEventData>{});
  }
  auto emit_fx_all = [&](const FxEventData &event) {
    for (auto &entry : fx_events) {
      entry.second.push_back(event);
    }
  };
  auto emit_fx_to = [&](const std::string &connection_id, const FxEventData &event) {
    auto iter = fx_events.find(connection_id);
    if (iter != fx_events.end()) {
      iter->second.push_back(event);
    }
  };
  auto emit_damage = [&](const std::string &attacker_id, const std::string &target_id,
                                const afps::combat::DamageResult &dealt, bool shielded,
                                const afps::combat::Vec3 &source) {
    if (!match_.CanDamage()) {
      return;
    }
    const auto target_state = players_.find(target_id);
    if (dealt.applied > 0.0 && target_state != players_.end()) {
      DamageTakenFx taken;
      taken.damage = dealt.applied;
      taken.direction = afps::combat::DamageDirection(target_state->second.x,
                                                      target_state->second.y, source);
      taken.shielded = shielded;
      emit_fx_to(target_id, taken);
    }
    if (attacker_id == target_id) {
      return; // splash damage to yourself is not a hit
    }
    HitConfirmedFx hit;
    hit.target_id = target_id;
    hit.damage = dealt.applied;
    hit.killed = dealt.killed;
    hit.shielded = shielded;
    emit_fx_to(attacker_id, hit);
  };
  auto emit_ability = [&](const std::string &player_id, AbilityKind ability,
                          const afps::combat::Vec3 &position, double yaw) {
    AbilityUsedFx used;
    used.player_id = player_id;
    used.ability = ability;
    used.pos_x_q = QuantizeI16(position.x, kProjectilePositionStepMeters);
    used.pos_y_q = QuantizeI16(position.y, kProjectilePositionStepMeters);
    used.pos_z_q = QuantizeI16(position.z, kProjectilePositionStepMeters);
    used.dir_yaw_q = QuantizeYaw(yaw);
    emit_fx_all(used);
  };
  auto emit_reliable_decal_to = [&](const std::string &connection_id, const FxEventData &event) {
    auto iter = reliable_decal_events.find(connection_id);
    if (iter != reliable_decal_events.end()) {
      iter->second.push_back(event);
    }
  };
  auto emit_reliable_decal_all = [&](const FxEventData &event) {
    for (auto &entry : reliable_decal_events) {
      entry.second.push_back(event);
    }
  };
  auto emit_kill_feed_all = [&](const std::string &killer_id, const std::string &victim_id, KillCause cause,
                                int weapon_slot) {
    if (killer_id.empty() || victim_id.empty()) {
      return;
    }
    if (const auto victim_iter = players_.find(victim_id); victim_iter != players_.end()) {
      recent_deaths_.push_back({{victim_iter->second.x, victim_iter->second.y}, server_tick_});
    }
    KillFeedFx kill_event;
    kill_event.killer_id = killer_id;
    kill_event.victim_id = victim_id;
    kill_event.cause = cause;
    kill_event.weapon_slot = static_cast<uint8_t>(std::max(0, weapon_slot));
    emit_reliable_decal_all(kill_event);
  };
  auto to_spawn_fx = [](const TickLoop::PickupState &pickup) {
    PickupSpawnedFx fx;
    fx.pickup_id = pickup.definition.id;
    fx.kind = pickup.definition.kind == afps::world::PickupKind::Weapon ? PickupKind::Weapon
                                                                        : PickupKind::Health;
    fx.pos_x_q = QuantizeI16(pickup.definition.position.x, 1.0 / 16.0);
    fx.pos_y_q = QuantizeI16(pickup.definition.position.y, 1.0 / 16.0);
    fx.pos_z_q = QuantizeI16(pickup.definition.position.z, 1.0 / 16.0);
    fx.weapon_slot = static_cast<uint8_t>(std::max(0, pickup.definition.weapon_slot));
    fx.amount = static_cast<uint16_t>(std::max(0, pickup.definition.amount));
    return fx;
  };

  SendBotProfiles(connection_ids);
  for (const auto &connection_id : connection_ids) {
    if (pickup_sync_sent_.find(connection_id) != pickup_sync_sent_.end()) {
      continue;
    }
    std::vector<FxEventData> active_pickups;
    active_pickups.reserve(pickups_.size());
    for (const auto &pickup : pickups_) {
      if (!pickup.active) {
        continue;
      }
      active_pickups.push_back(to_spawn_fx(pickup));
    }
    if (!active_pickups.empty()) {
      constexpr size_t kMaxEventsPerMessage = 24;
      size_t index = 0;
      while (index < active_pickups.size()) {
        const size_t end = std::min(active_pickups.size(), index + kMaxEventsPerMessage);
        GameEventBatch batch;
        batch.server_tick = server_tick_;
        batch.events.insert(batch.events.end(), active_pickups.begin() + static_cast<long>(index),
                            active_pickups.begin() + static_cast<long>(end));
        const auto payload = BuildGameEventBatch(batch, store_.NextServerMessageSeq(connection_id),
                                                 store_.LastClientMessageSeq(connection_id));
        store_.SendReliable(connection_id, payload);
        index = end;
      }
    }
    pickup_sync_sent_.insert(connection_id);
  }

  auto resolve_view = [&](const std::string &connection_id) {
    auto input_iter = last_inputs_.find(connection_id);
    if (input_iter == last_inputs_.end()) {
      return afps::combat::SanitizeViewAngles(0.0, 0.0);
    }
    return afps::combat::SanitizeViewAngles(input_iter->second.view_yaw,
                                            input_iter->second.view_pitch);
  };
  auto resolve_fire_view = [&](const std::string &connection_id, const FireWeaponRequest &request) {
    const auto fallback_view = resolve_view(connection_id);
    const afps::combat::Vec3 fallback_dir = afps::combat::ViewDirection(fallback_view);
    const afps::combat::Vec3 request_dir{request.dir_x, request.dir_y, request.dir_z};
    const double request_len_sq = request_dir.x * request_dir.x + request_dir.y * request_dir.y +
                                  request_dir.z * request_dir.z;
    if (!std::isfinite(request_len_sq) || request_len_sq <= 1e-12) {
      return fallback_view;
    }
    const afps::combat::Vec3 safe_request_dir = Normalize(request_dir);
    return ViewFromDirection(safe_request_dir);
  };

  auto resolve_shield_facing = [&](const std::string &target_id,
                                   const afps::combat::Vec3 &source_pos) {
    auto state_iter = players_.find(target_id);
    if (state_iter == players_.end()) {
      return false;
    }
    const auto view = resolve_view(target_id);
    const double target_height =
        afps::sim::ResolveCollisionPlayerHeight(sim_config_, &state_iter->second);
    const afps::combat::Vec3 target_pos{state_iter->second.x, state_iter->second.y,
                                        state_iter->second.z + (target_height * 0.5)};
    return afps::combat::IsShieldFacing(target_pos, view, source_pos);
  };

  auto resolve_loadout_bits = [&](const std::string &connection_id) -> uint32_t {
    auto iter = loadout_bits_.find(connection_id);
    return iter == loadout_bits_.end() ? 0u : iter->second;
  };

  auto resolve_max_ammo = [&](const afps::weapons::WeaponDef *weapon,
                              uint32_t loadout_bits) -> int {
    if (!weapon) {
      return 0;
    }
    double max_ammo = static_cast<double>(weapon->max_ammo_in_mag);
    if (loadout_bits & kLoadoutExtendedMag) {
      max_ammo *= 1.25;
    }
    if (!std::isfinite(max_ammo) || max_ammo <= 0.0) {
      return 0;
    }
    return std::max(1, static_cast<int>(std::llround(max_ammo)));
  };

  auto resolve_reload_seconds = [&](const afps::weapons::WeaponDef *weapon,
                                    uint32_t loadout_bits) -> double {
    if (!weapon || !std::isfinite(weapon->reload_seconds) || weapon->reload_seconds <= 0.0) {
      return 0.0;
    }
    double multiplier = 1.0;
    if (loadout_bits & kLoadoutExtendedMag) {
      multiplier *= 1.12;
    }
    return weapon->reload_seconds * multiplier;
  };

  auto resolve_spread_deg = [&](const afps::weapons::WeaponDef *weapon,
                                const WeaponSlotState &slot_state, const InputCmd &input,
                                const afps::sim::PlayerState &state,
                                uint32_t loadout_bits) -> double {
    if (!weapon || !std::isfinite(weapon->spread_deg) || weapon->spread_deg <= 0.0) {
      return 0.0;
    }
    double multiplier = 1.0;
    const double speed = std::hypot(state.vel_x, state.vel_y);
    if (input.sprint) {
      multiplier *= 1.5;
    } else if (speed > 0.4) {
      multiplier *= 1.2;
    }
    if (input.ads) {
      multiplier *= (loadout_bits & kLoadoutOptic) ? 0.45 : 0.6;
    }
    if (loadout_bits & kLoadoutSuppressor) {
      multiplier *= 1.12;
    }
    if (loadout_bits & kLoadoutCompensator) {
      multiplier *= 0.85;
    }
    if (loadout_bits & kLoadoutGrip) {
      multiplier *= 0.9;
    }
    if (IsEnergyWeapon(weapon)) {
      multiplier *= (1.0 + slot_state.heat * 0.6);
    }
    const double spread = weapon->spread_deg * multiplier;
    return std::max(0.0, spread);
  };

  const size_t slot_count = weapon_config_.slots.empty() ? 1 : weapon_config_.slots.size();
  auto init_weapon_state = [&](PlayerWeaponState &state, const std::string &connection_id) {
    state.slots.clear();
    state.slots.resize(slot_count);
    const uint32_t loadout_bits = resolve_loadout_bits(connection_id);
    for (size_t i = 0; i < slot_count; ++i) {
      const auto *weapon = afps::weapons::ResolveWeaponSlot(weapon_config_, static_cast<int>(i));
      if (weapon) {
        state.slots[i].ammo_in_mag = resolve_max_ammo(weapon, loadout_bits);
      } else {
        state.slots[i].ammo_in_mag = 0;
      }
      state.slots[i].cooldown = 0.0;
      state.slots[i].reload_timer = 0.0;
      state.slots[i].heat = 0.0;
      state.slots[i].overheat_timer = 0.0;
    }
    state.fired_since_spawn = false;
    state.switch_lockout = {};
    state.delayed_shot.reset();
    state.reload_slot = -1;
    // shot_seq keeps counting across respawns: clients drop repeated shooter/shot_seq pairs.
  };

  for (const auto &connection_id : active_ids) {
    if (combat_states_.find(connection_id) == combat_states_.end()) {
      combat_states_[connection_id] = afps::combat::CreateCombatState();
      players_[connection_id] = MakeSpawnState(connection_id);
      LogSpawnState(connection_id, players_[connection_id], "join");
      RestoreScore(connection_id);
    } else if (players_.find(connection_id) == players_.end()) {
      players_[connection_id] = MakeSpawnState(connection_id);
      LogSpawnState(connection_id, players_[connection_id], "restore");
    }
    auto weapon_iter = weapon_states_.find(connection_id);
    if (weapon_iter == weapon_states_.end()) {
      PlayerWeaponState state;
      init_weapon_state(state, connection_id);
      weapon_states_[connection_id] = std::move(state);
    } else if (weapon_iter->second.slots.size() != slot_count) {
      init_weapon_state(weapon_iter->second, connection_id);
    }
  }

  auto batches = store_.DrainAllInputs();
  ThinkBots(batches);
  for (const auto &batch : batches) {
    ++batch_count_;
    input_count_ += batch.inputs.size();
    auto &queue = input_queues_[batch.connection_id];
    for (const auto &cmd : batch.inputs) {
      queue.Push(cmd, server_tick_);
      const auto player_iter = players_.find(batch.connection_id);
      const afps::sim::PlayerState *player_state =
          (player_iter == players_.end()) ? nullptr : &player_iter->second;
      LogClientDecalDebug(server_tick_, batch.connection_id, cmd, player_state);
    }
  }
  for (auto &entry : input_queues_) {
    if (const auto next = entry.second.Next(server_tick_)) {
      last_input_seq_[entry.first] = next->input_seq;
      // Only a new press counts: the last input repeats while none is waiting, and keys are held.
      const auto weapon_iter = weapon_states_.find(entry.first);
      if (next->reload && !last_inputs_[entry.first].reload && weapon_iter != weapon_states_.end()) {
        weapon_iter->second.reload_slot = next->weapon_slot;
      }
      last_inputs_[entry.first] = *next;
    }
  }

  auto fire_batches = store_.DrainAllFireRequests();
  std::move(bot_fires_.begin(), bot_fires_.end(), std::back_inserter(fire_batches));
  bot_fires_.clear();
  for (auto &batch : fire_batches) {
    const auto ack_iter = snapshot_acks_.find(batch.connection_id);
    for (auto &request : batch.requests) {
      const auto seen_tick = ack_iter == snapshot_acks_.end()
                                 ? std::nullopt
                                 : ack_iter->second.TickForAck(request.server_seq_ack);
      if (!match_.CanFire() || (seen_tick && *seen_tick < match_.last_reset_tick())) {
        continue; // the match is over, or it was fired before the shooter saw the reset
      }
      // Targets are rewound to the tick the client was drawing, as far as the snapshot it acked
      // bears that out. Settled on arrival, so a shot that has to wait still hits what was aimed at.
      const double rewind_tick = afps::combat::ResolveRewindTick(
          ack_iter == snapshot_acks_.end() ? nullptr : &ack_iter->second, request.server_seq_ack,
          server_tick_, accumulator_.tick_rate(), request.render_tick);
      pending_fires_.push_back(
          {batch.connection_id, std::move(request), server_tick_, rewind_tick});
    }
  }
  for (auto &entry : weapon_states_) {
    if (entry.second.delayed_shot) {
      const auto &delayed = *entry.second.delayed_shot;
      fire_events.push_back({entry.first, delayed.request, delayed.rewind_tick, delayed.waited,
                             delayed.shooter_tick});
      entry.second.delayed_shot.reset();
    }
  }
  // Inputs wait in the queue, so a shot waits too: it is fired once the shooter stands where they
  // stood when they pulled the trigger.
  for (auto iter = pending_fires_.begin(); iter != pending_fires_.end();) {
    const auto seq_iter = last_input_seq_.find(iter->connection_id);
    const int simulated_seq = seq_iter == last_input_seq_.end() ? -1 : seq_iter->second;
    if (iter->request.input_seq > simulated_seq &&
        server_tick_ - iter->received_tick < kMaxFireHoldTicks) {
      ++iter;
      continue;
    }
    fire_events.push_back({iter->connection_id, std::move(iter->request), iter->rewind_tick});
    iter = pending_fires_.erase(iter);
  }

  auto loadout_batches = store_.DrainAllLoadoutRequests();
  for (const auto &batch : loadout_batches) {
    if (batch.requests.empty()) {
      continue;
    }
    const uint32_t previous_bits = resolve_loadout_bits(batch.connection_id);
    const uint32_t next_bits = batch.requests.back().loadout_bits;
    loadout_bits_[batch.connection_id] = next_bits;
    if (previous_bits == next_bits) {
      continue;
    }
    auto weapon_iter = weapon_states_.find(batch.connection_id);
    if (weapon_iter == weapon_states_.end()) {
      continue;
    }
    auto &weapon_state = weapon_iter->second;
    for (size_t i = 0; i < weapon_state.slots.size(); ++i) {
      auto &slot_state = weapon_state.slots[i];
      const auto *weapon = afps::weapons::ResolveWeaponSlot(weapon_config_, static_cast<int>(i));
      if (!weapon) {
        slot_state.ammo_in_mag = 0;
        continue;
      }
      slot_state.ammo_in_mag = afps::combat::MagazineAfterLoadoutChange(
          slot_state.ammo_in_mag, resolve_max_ammo(weapon, next_bits),
          weapon_state.fired_since_spawn);
    }
  }

  const double dt = std::chrono::duration<double>(accumulator_.tick_duration()).count();
  for (const auto &connection_id : active_ids) {
    const auto input_iter = last_inputs_.find(connection_id);
    InputCmd input;
    if (input_iter != last_inputs_.end()) {
      input = input_iter->second;
    }
    auto &state = players_[connection_id];
    auto &combat_state = combat_states_[connection_id];
    if (combat_state.alive) {
      const auto sim_input = afps::sim::MakeInput(
          input.move_x, input.move_y, input.sprint, input.jump, input.dash, input.grapple,
          input.shield, input.shockwave, input.view_yaw, input.view_pitch, input.crouch);
      const afps::sim::PlayerState before = state;
      afps::sim::StepPlayer(state, sim_input, sim_config_, dt, &collision_world_);
      if (state.dash_cooldown > before.dash_cooldown) {
        emit_ability(connection_id, AbilityKind::Dash, {state.x, state.y, state.z},
                     std::atan2(state.vel_x - before.vel_x, before.vel_y - state.vel_y));
      }
      if (state.shockwave_triggered) {
        const double shockwave_height =
            afps::sim::ResolveCollisionPlayerHeight(sim_config_, &state);
        shockwave_events.push_back(
            {connection_id, {state.x, state.y, state.z + (shockwave_height * 0.5)}});
        emit_ability(connection_id, AbilityKind::Shockwave, shockwave_events.back().origin,
                     input.view_yaw);
      }
    } else {
      state.vel_x = 0.0;
      state.vel_y = 0.0;
      state.vel_z = 0.0;
      state.dash_cooldown = 0.0;
      state.grapple_cooldown = 0.0;
      state.grapple_active = false;
      state.grapple_input = false;
      state.grapple_length = 0.0;
      state.grapple_anchor_x = 0.0;
      state.grapple_anchor_y = 0.0;
      state.grapple_anchor_z = 0.0;
      state.grapple_anchor_nx = 0.0;
      state.grapple_anchor_ny = 0.0;
      state.grapple_anchor_nz = 0.0;
      state.shield_timer = 0.0;
      state.shield_cooldown = 0.0;
      state.shield_active = false;
      state.shield_input = false;
      state.shockwave_cooldown = 0.0;
      state.shockwave_input = false;
      state.shockwave_triggered = false;
      state.crouched = false;
    }

    const int safe_tick_rate = std::max(1, accumulator_.tick_rate());
    if ((server_tick_ % safe_tick_rate) == 0) {
      std::cout << "{\"event\":\"player_tick\",\"connection_id\":\"" << connection_id
                << "\",\"x\":" << state.x << ",\"y\":" << state.y << ",\"z\":" << state.z
                << ",\"move_x\":" << input.move_x << ",\"move_y\":" << input.move_y
                << ",\"alive\":" << (combat_state.alive ? "true" : "false") << "}\n";
    }

    if (afps::combat::UpdateRespawn(combat_state, dt)) {
      state = MakeSpawnState(connection_id);
      LogSpawnState(connection_id, state, "respawn");
      auto weapon_iter = weapon_states_.find(connection_id);
      if (weapon_iter != weapon_states_.end()) {
        init_weapon_state(weapon_iter->second, connection_id);
      }
    }
  }

  const double player_height =
      (std::isfinite(sim_config_.player_height) && sim_config_.player_height > 0.0)
          ? sim_config_.player_height
          : 1.7;
  for (auto &pickup : pickups_) {
    if (!pickup.active) {
      if (pickup.respawn_tick >= 0 && server_tick_ >= pickup.respawn_tick) {
        pickup.active = true;
        pickup.respawn_tick = -1;
        emit_reliable_decal_all(to_spawn_fx(pickup));
      }
      continue;
    }

    std::string taker_id;
    for (const auto &connection_id : active_ids) {
      auto combat_iter = combat_states_.find(connection_id);
      auto state_iter = players_.find(connection_id);
      if (combat_iter == combat_states_.end() || state_iter == players_.end()) {
        continue;
      }
      if (!combat_iter->second.alive) {
        continue;
      }
      const double dx = state_iter->second.x - pickup.definition.position.x;
      const double dy = state_iter->second.y - pickup.definition.position.y;
      const double radius = std::max(0.0, pickup.definition.radius);
      if ((dx * dx + dy * dy) > (radius * radius)) {
        continue;
      }
      const double player_min_z = state_iter->second.z;
      const double player_max_z = state_iter->second.z + player_height;
      if (pickup.definition.position.z < player_min_z - 0.5 ||
          pickup.definition.position.z > player_max_z + 0.5) {
        continue;
      }
      if (pickup.definition.kind == afps::world::PickupKind::Health &&
          combat_iter->second.health >= afps::combat::kMaxHealth - 1e-6) {
        continue;
      }
      taker_id = connection_id;
      break;
    }

    if (taker_id.empty()) {
      continue;
    }

    if (pickup.definition.kind == afps::world::PickupKind::Health) {
      auto combat_iter = combat_states_.find(taker_id);
      if (combat_iter != combat_states_.end()) {
        const double amount =
            pickup.definition.amount > 0 ? static_cast<double>(pickup.definition.amount) : 25.0;
        combat_iter->second.health =
            std::min(afps::combat::kMaxHealth, combat_iter->second.health + amount);
      }
    } else if (pickup.definition.kind == afps::world::PickupKind::Weapon) {
      auto weapon_iter = weapon_states_.find(taker_id);
      if (weapon_iter != weapon_states_.end() && !weapon_iter->second.slots.empty()) {
        const int max_slot = static_cast<int>(weapon_iter->second.slots.size() - 1);
        const int slot = std::max(0, std::min(max_slot, pickup.definition.weapon_slot));
        const auto *weapon = afps::weapons::ResolveWeaponSlot(weapon_config_, slot);
        const int max_ammo = resolve_max_ammo(weapon, resolve_loadout_bits(taker_id));
        auto &slot_state = weapon_iter->second.slots[static_cast<size_t>(slot)];
        afps::combat::ApplyAmmoPickup(slot_state.ammo_in_mag, slot_state.reload_timer,
                                      pickup.definition.amount, max_ammo);
      }
    }

    pickup.active = false;
    pickup.respawn_tick = server_tick_ + std::max(1, pickup.definition.respawn_ticks);
    PickupTakenFx taken;
    taken.pickup_id = pickup.definition.id;
    taken.taker_id = taker_id;
    taken.server_tick = server_tick_;
    emit_reliable_decal_all(taken);
  }

  for (auto &entry : weapon_states_) {
    const uint32_t loadout_bits = resolve_loadout_bits(entry.first);
    auto &state = entry.second;
    afps::combat::UpdateSwitchLockout(state.switch_lockout, dt);
    for (size_t i = 0; i < state.slots.size(); ++i) {
      auto &slot_state = state.slots[i];
      if (slot_state.cooldown > 0.0) {
        slot_state.cooldown = std::max(0.0, slot_state.cooldown - dt);
      }
      if (slot_state.reload_timer > 0.0) {
        slot_state.reload_timer = std::max(0.0, slot_state.reload_timer - dt);
        if (slot_state.reload_timer <= 0.0) {
          const auto *weapon =
              afps::weapons::ResolveWeaponSlot(weapon_config_, static_cast<int>(i));
          slot_state.ammo_in_mag = resolve_max_ammo(weapon, loadout_bits);
        }
      }

      const auto *weapon = afps::weapons::ResolveWeaponSlot(weapon_config_, static_cast<int>(i));
      if (!IsEnergyWeapon(weapon)) {
        slot_state.heat = 0.0;
        slot_state.overheat_timer = 0.0;
        continue;
      }

      if (slot_state.overheat_timer > 0.0) {
        slot_state.overheat_timer = std::max(0.0, slot_state.overheat_timer - dt);
        slot_state.heat = std::max(0.0, slot_state.heat - (kEnergyVentCoolPerSecond * dt));
      } else {
        slot_state.heat = std::max(0.0, slot_state.heat - (kEnergyCoolPerSecond * dt));
      }
      slot_state.heat = std::min(1.0, slot_state.heat);
    }
  }

  for (const auto &connection_id : active_ids) {
    auto &history = pose_histories_[connection_id];
    if (history.size() == 0) {
      history.SetMaxSamples(static_cast<size_t>(pose_history_limit_));
    }
    afps::combat::RecordPose(history, combat_states_[connection_id], server_tick_,
                             players_[connection_id]);
  }

  if (!shockwave_events.empty()) {
    std::unordered_map<std::string, afps::sim::PlayerState> alive_players;
    alive_players.reserve(players_.size());
    for (const auto &entry : players_) {
      auto combat_iter = combat_states_.find(entry.first);
      if (combat_iter != combat_states_.end() && combat_iter->second.alive) {
        alive_players.emplace(entry.first, entry.second);
      }
    }
    for (const auto &event : shockwave_events) {
      const auto hits = afps::combat::ComputeShockwaveHits(
          event.origin, sim_config_.shockwave_radius, sim_config_.shockwave_impulse,
          sim_config_.shockwave_damage, sim_config_, alive_players, event.connection_id,
          &collision_world_);
      auto attacker_iter = combat_states_.find(event.connection_id);
      afps::combat::CombatState *attacker =
          attacker_iter == combat_states_.end() ? nullptr : &attacker_iter->second;
      for (const auto &hit : hits) {
        auto target_state_iter = players_.find(hit.target_id);
        auto target_combat_iter = combat_states_.find(hit.target_id);
        if (target_state_iter == players_.end() || target_combat_iter == combat_states_.end()) {
          continue;
        }
        if (!target_combat_iter->second.alive) {
          continue;
        }
        if (std::isfinite(hit.impulse.x)) {
          target_state_iter->second.vel_x += hit.impulse.x;
        }
        if (std::isfinite(hit.impulse.y)) {
          target_state_iter->second.vel_y += hit.impulse.y;
        }
        if (std::isfinite(hit.impulse.z)) {
          target_state_iter->second.vel_z += hit.impulse.z;
        }
        afps::combat::DamageResult dealt;
        if (hit.damage > 0.0) {
          const bool shield_active = target_state_iter->second.shield_active;
          const bool shield_facing =
              shield_active ? resolve_shield_facing(hit.target_id, event.origin) : true;
          dealt = afps::combat::DealDamage(target_combat_iter->second, attacker, hit.damage,
                                           shield_active && shield_facing,
                                           sim_config_.shield_damage_multiplier);
          emit_damage(event.connection_id, hit.target_id, dealt,
                             shield_active && shield_facing, event.origin);
        }
        if (dealt.killed) {
          emit_kill_feed_all(event.connection_id, hit.target_id, KillCause::Shockwave, 0);
          target_state_iter->second.vel_x = 0.0;
          target_state_iter->second.vel_y = 0.0;
          target_state_iter->second.vel_z = 0.0;
          target_state_iter->second.dash_cooldown = 0.0;
          pose_histories_[hit.target_id].Clear();
          alive_players.erase(hit.target_id);
        }
      }
    }
  }

  // The request names the slot it was fired from; the matching InputCmd is sent after it and may
  // not have arrived yet.
  auto resolve_active_slot = [&](int requested_slot) -> int {
    const int slot = std::max(0, requested_slot);
    if (weapon_config_.slots.empty()) {
      return 0;
    }
    const int max_slot = static_cast<int>(weapon_config_.slots.size() - 1);
    return std::min(slot, max_slot);
  };

  auto should_show_tracer = [&](const afps::weapons::WeaponDef *weapon, int shot_seq,
                                uint32_t loadout_bits) {
    if (!weapon) {
      return false;
    }
    if (weapon->kind != afps::weapons::WeaponKind::kHitscan) {
      return false;
    }
    if (loadout_bits & kLoadoutSuppressor) {
      return (shot_seq % 5) == 0;
    }
    if (IsEnergyWeapon(weapon)) {
      return true;
    }
    if (weapon->fire_mode == afps::weapons::FireMode::kSemi) {
      return true;
    }
    return (shot_seq % 3) == 0;
  };

  auto quantize_unit_u16 = [&](double value) {
    const double clamped = Clamp01(value);
    return static_cast<uint16_t>(std::llround(clamped * 65535.0));
  };

  // The shooter fires from their own path, at the point their camera was.
  auto resolve_shooter_tick = [&](const FireEvent &event) {
    return event.shooter_tick.value_or(afps::combat::ResolveShooterTick(
        pose_histories_[event.connection_id],
        {event.request.origin_x, event.request.origin_y, event.request.origin_z}, server_tick_,
        sim_config_));
  };

  for (const auto &event : fire_events) {
    auto shooter_iter = combat_states_.find(event.connection_id);
    if (shooter_iter == combat_states_.end() || !shooter_iter->second.alive) {
      continue;
    }
    auto state_iter = players_.find(event.connection_id);
    if (state_iter == players_.end()) {
      continue;
    }
    auto weapon_state_iter = weapon_states_.find(event.connection_id);
    if (weapon_state_iter == weapon_states_.end()) {
      continue;
    }
    const int active_slot = resolve_active_slot(event.request.weapon_slot);
    if (active_slot < 0 || weapon_config_.slots.empty() ||
        static_cast<size_t>(active_slot) >= weapon_state_iter->second.slots.size()) {
      continue;
    }
    const auto *weapon = afps::weapons::ResolveWeaponSlot(weapon_config_, active_slot);
    if (!weapon) {
      continue;
    }
    auto &slot_state = weapon_state_iter->second.slots[active_slot];
    if (slot_state.reload_timer > 0.0) {
      continue;
    }
    if (!afps::combat::IsFireCooldownReady(slot_state.cooldown, dt)) {
      continue;
    }
    if (slot_state.overheat_timer > 0.0) {
      continue;
    }
    auto &weapon_state = weapon_state_iter->second;
    if (!afps::combat::CanFireFromSlot(weapon_state.switch_lockout, active_slot)) {
      // Hold the shot instead of dropping it: the client has already counted it as fired. Only one
      // is held, for the weapon selected last.
      auto &delayed = weapon_state.delayed_shot;
      if (!delayed || delayed->request.weapon_slot != event.request.weapon_slot) {
        delayed = DelayedShot{event.request, event.waited + dt, event.rewind_tick,
                              resolve_shooter_tick(event)};
      }
      continue;
    }
    afps::combat::StartSwitchLockout(weapon_state.switch_lockout, active_slot);
    weapon_state.delayed_shot.reset();
    weapon_state.fired_since_spawn = true;

    weapon_state_iter->second.shot_seq += 1;
    const int shot_seq = weapon_state_iter->second.shot_seq;
    const uint32_t loadout_bits = resolve_loadout_bits(event.connection_id);
    InputCmd input;
    auto input_iter = last_inputs_.find(event.connection_id);
    if (input_iter != last_inputs_.end()) {
      input = input_iter->second;
    }
    const auto view = resolve_fire_view(event.connection_id, event.request);
    const auto dir = afps::combat::ViewDirection(view);
    const double spread_deg =
        resolve_spread_deg(weapon, slot_state, input, state_iter->second, loadout_bits);
    const auto shot_dir = ApplySpread(
        dir, spread_deg,
        afps::spread::SampleFor(spread_key_, event.connection_id, shot_seq, active_slot));
    const auto shot_view = ViewFromDirection(shot_dir);
    OctEncoded16 dir_oct = EncodeOct16(shot_dir.x, shot_dir.y, shot_dir.z);
    // The cooldown runs from when the shot was requested, so a delayed shot does not also delay the
    // next one.
    const double weapon_cooldown = std::max(0.0, weapon->cooldown_seconds - event.waited);

    if (slot_state.ammo_in_mag <= 0) {
      afps::combat::StartFireCooldown(slot_state.cooldown, weapon_cooldown);
      ShotFiredFx fired;
      fired.shooter_id = event.connection_id;
      fired.weapon_slot = static_cast<uint8_t>(active_slot);
      fired.shot_seq = shot_seq;
      fired.dry_fire = true;
      fired.client_shot_seq = event.request.client_shot_seq;
      emit_fx_all(fired);

      const double reload_seconds = resolve_reload_seconds(weapon, loadout_bits);
      if (reload_seconds > 0.0) {
        slot_state.reload_timer = reload_seconds;
        ReloadFx reload;
        reload.shooter_id = event.connection_id;
        reload.weapon_slot = static_cast<uint8_t>(active_slot);
        emit_fx_all(reload);
      }
      continue;
    }

    slot_state.ammo_in_mag = std::max(0, slot_state.ammo_in_mag - 1);
    afps::combat::StartFireCooldown(slot_state.cooldown, weapon_cooldown);

    ShotFiredFx fired;
    fired.shooter_id = event.connection_id;
    fired.weapon_slot = static_cast<uint8_t>(active_slot);
    fired.shot_seq = shot_seq;
    fired.dry_fire = false;
    fired.client_shot_seq = event.request.client_shot_seq;
    emit_fx_all(fired);

    const bool energy_weapon = IsEnergyWeapon(weapon);
    if (energy_weapon) {
      const double prev_heat = slot_state.heat;
      slot_state.heat = Clamp01(slot_state.heat + kEnergyHeatPerShot);
      if (prev_heat < 1.0 && slot_state.heat >= 1.0) {
        slot_state.overheat_timer = kEnergyVentSeconds;
        OverheatFx overheat;
        overheat.shooter_id = event.connection_id;
        overheat.weapon_slot = static_cast<uint8_t>(active_slot);
        overheat.heat_q = quantize_unit_u16(slot_state.heat);
        emit_fx_all(overheat);
        VentFx vent;
        vent.shooter_id = event.connection_id;
        vent.weapon_slot = static_cast<uint8_t>(active_slot);
        emit_fx_all(vent);
      }
    }

    const double estimated_tick = event.rewind_tick;
    const double shooter_tick = resolve_shooter_tick(event);
    afps::sim::PlayerState shooter_pose = state_iter->second;
    pose_histories_[event.connection_id].SampleAt(shooter_tick, shooter_pose);
    if (weapon->kind == afps::weapons::WeaponKind::kHitscan) {
      const double shooter_eye_height =
          afps::sim::ResolveEyeHeight(sim_config_, shooter_pose.crouched);
      const afps::combat::Vec3 origin{shooter_pose.x, shooter_pose.y,
                                      shooter_pose.z + shooter_eye_height};
      const afps::combat::Vec3 muzzle = Add(origin, Mul(shot_dir, kShotMuzzleOffsetMeters));
      const double max_range =
          (std::isfinite(weapon->range) && weapon->range > 0.0) ? weapon->range : 0.0;
      const auto result = afps::combat::ResolveHitscan(event.connection_id, pose_histories_,
                                                       estimated_tick, shot_view, sim_config_,
                                                       weapon->range, nullptr, shooter_tick);
      const WorldHitBackendMode world_hit_backend_mode = ResolveWorldHitBackendMode();
      const bool collision_mesh_enabled =
          collision_mesh_registry_loaded_ && !static_mesh_instances_.empty();
      WorldHitResult world_hit = ResolveWorldRaycast(
          origin, shot_dir, sim_config_, &collision_world_, static_mesh_instances_,
          collision_mesh_registry_, collision_mesh_prefab_lookup_, collision_mesh_enabled,
          weapon->range, world_hit_backend_mode, &collider_instance_lookup_);
      const WorldHitResult eye_world_hit = world_hit;
      WorldHitResult muzzle_block_hit;
      bool muzzle_block_checked = false;
      bool retry_attempted = false;
      bool retry_suppressed = false;
      bool retry_hit = false;
      WorldHitResult retry_world_hit;
      std::string world_hit_source = world_hit.hit ? "eye" : "none";
      const double intended_distance = world_hit.hit ? world_hit.distance : max_range;
      if (std::isfinite(intended_distance) && intended_distance > 0.0) {
        muzzle_block_checked = true;
        afps::sim::RaycastWorldOptions muzzle_trace_options;
        muzzle_trace_options.max_t = intended_distance;
        const auto muzzle_block = ResolveWorldRaycast(
            muzzle, shot_dir, sim_config_, &collision_world_, static_mesh_instances_,
            collision_mesh_registry_, collision_mesh_prefab_lookup_, collision_mesh_enabled,
            intended_distance, world_hit_backend_mode, &collider_instance_lookup_,
            muzzle_trace_options);
        if (muzzle_block.hit) {
          muzzle_block_hit = muzzle_block;
        }
        if (muzzle_block.hit &&
            muzzle_block.distance + kShotRetraceEpsilonMeters < intended_distance) {
          bool suppressed_near_muzzle_block = false;
          const bool near_muzzle_block = muzzle_block.distance <= kShotNearMuzzleGraceMeters;
          uint32_t retry_ignore_instance_id = muzzle_block.instance_id;
          if (retry_ignore_instance_id == 0 && muzzle_block.collider_id > 0) {
            const auto collider_iter = collider_instance_lookup_.find(muzzle_block.collider_id);
            if (collider_iter != collider_instance_lookup_.end()) {
              retry_ignore_instance_id = collider_iter->second;
            }
          }
          const bool can_retry_ignore =
              (muzzle_block.collider_id > 0) || (retry_ignore_instance_id > 0);
          if (near_muzzle_block && can_retry_ignore) {
            retry_attempted = true;
            afps::sim::RaycastWorldOptions retry_options;
            retry_options.min_t = kShotNearMuzzleGraceMeters;
            retry_options.max_t = intended_distance;
            retry_options.ignore_collider_id = muzzle_block.collider_id;
            const auto retrace_hit = ResolveWorldRaycast(
                muzzle, shot_dir, sim_config_, &collision_world_, static_mesh_instances_,
                collision_mesh_registry_, collision_mesh_prefab_lookup_, collision_mesh_enabled,
                intended_distance, world_hit_backend_mode, &collider_instance_lookup_,
                retry_options, retry_ignore_instance_id);
            if (retrace_hit.hit) {
              retry_hit = true;
              retry_world_hit = retrace_hit;
            }
            if (!retrace_hit.hit ||
                retrace_hit.distance + kShotRetraceEpsilonMeters >= intended_distance) {
              suppressed_near_muzzle_block = true;
              retry_suppressed = true;
              world_hit_source = "eye_near_muzzle_suppressed";
            } else {
              world_hit = retrace_hit;
              world_hit.distance = std::min(
                  max_range, std::max(0.0, retrace_hit.distance + kShotMuzzleOffsetMeters));
              world_hit.position = Add(origin, Mul(shot_dir, world_hit.distance));
              world_hit_source = "muzzle_retry";
            }
          }
          if (!suppressed_near_muzzle_block && !(near_muzzle_block && can_retry_ignore)) {
            world_hit = muzzle_block;
            world_hit.distance =
                std::min(max_range, std::max(0.0, muzzle_block.distance + kShotMuzzleOffsetMeters));
            world_hit.position = Add(origin, Mul(shot_dir, world_hit.distance));
            world_hit_source = "muzzle_block";
          }
        }
      }

      HitKind hit_kind = HitKind::None;
      SurfaceType surface_type = SurfaceType::Stone;
      afps::combat::Vec3 hit_normal{-shot_dir.x, -shot_dir.y, -shot_dir.z};
      double hit_distance = max_range;
      std::string hit_target;
      if (world_hit.hit && world_hit.backend == WorldHitResult::Backend::Aabb &&
          world_hit.collider_id == -1 && std::abs(world_hit.normal.z) < 0.5) {
        world_hit.hit = false;
        world_hit.distance = max_range;
        world_hit.backend = WorldHitResult::Backend::None;
        world_hit.instance_id = 0;
        world_hit.face_id = -1;
        world_hit.prefab_id.clear();
        world_hit_source = "arena_side_ignored";
      }
      if (world_hit.hit && world_hit.backend == WorldHitResult::Backend::MeshBvh &&
          world_hit_source.find("mesh") == std::string::npos) {
        world_hit_source += "_mesh";
      }

      if (result.hit && (!world_hit.hit || result.distance <= world_hit.distance)) {
        hit_kind = HitKind::Player;
        hit_distance = result.distance;
        hit_target = result.target_id;
        surface_type = SurfaceType::Energy;
      } else if (world_hit.hit) {
        hit_kind = HitKind::World;
        hit_distance = world_hit.distance;
        surface_type = world_hit.surface;
        hit_normal = world_hit.normal;
      }
      const afps::combat::Vec3 hit_position = (hit_kind == HitKind::World)
                                                  ? world_hit.position
                                                  : Add(origin, Mul(shot_dir, hit_distance));
      ShadowDetailedWorldHit shadow_world_hit;
      bool shadow_world_checked = false;
      if (ShouldLogShotDebug()) {
        shadow_world_checked = collision_mesh_enabled;
        if (shadow_world_checked) {
          shadow_world_hit = ResolveShadowDetailedWorldHitscan(
              origin, shot_dir, hit_distance, static_mesh_instances_, collision_mesh_registry_,
              collision_mesh_prefab_lookup_);
        }
      }
      LogHitscanShotDebug(server_tick_, event.connection_id, weapon->id, active_slot, shot_seq,
                          estimated_tick, event.request, origin, muzzle, shot_dir, max_range,
                          intended_distance, result, eye_world_hit, muzzle_block_checked,
                          muzzle_block_hit, retry_attempted, retry_suppressed, retry_hit,
                          retry_world_hit, world_hit_source.c_str(), world_hit_backend_mode,
                          world_hit, shadow_world_checked, shadow_world_hit, hit_kind, hit_target,
                          hit_distance, hit_position, hit_normal, surface_type);

      if (hit_kind == HitKind::Player) {
        auto target_iter = combat_states_.find(hit_target);
        afps::combat::DamageResult dealt;
        bool shield_active = false;
        bool shield_facing = true;
        if (target_iter != combat_states_.end()) {
          auto target_state_iter = players_.find(hit_target);
          if (target_state_iter != players_.end()) {
            shield_active = target_state_iter->second.shield_active;
          }
          if (shield_active) {
            shield_facing = resolve_shield_facing(hit_target, muzzle);
          }
          dealt = afps::combat::DealDamage(
              target_iter->second, &shooter_iter->second, weapon->damage,
              shield_active && shield_facing, sim_config_.shield_damage_multiplier);
          if (dealt.killed) {
            emit_kill_feed_all(event.connection_id, hit_target, KillCause::Hitscan, active_slot);
            auto &target_state = players_[hit_target];
            target_state.vel_x = 0.0;
            target_state.vel_y = 0.0;
            target_state.vel_z = 0.0;
            target_state.dash_cooldown = 0.0;
            pose_histories_[hit_target].Clear();
          }
        }
        if (shield_active && shield_facing) {
          surface_type = SurfaceType::Energy;
        }
        emit_damage(event.connection_id, hit_target, dealt, shield_active && shield_facing,
                           muzzle);
      }

      if (max_range > 0.0) {
        const auto normal_oct = EncodeOct16(hit_normal.x, hit_normal.y, hit_normal.z);
        ShotTraceFx trace;
        trace.shooter_id = event.connection_id;
        trace.weapon_slot = static_cast<uint8_t>(active_slot);
        trace.shot_seq = shot_seq;
        trace.dir_oct_x = dir_oct.x;
        trace.dir_oct_y = dir_oct.y;
        trace.hit_dist_q = QuantizeU16(hit_distance, kHitDistanceStepMeters);
        trace.hit_kind = hit_kind;
        trace.surface_type = surface_type;
        trace.normal_oct_x = normal_oct.x;
        trace.normal_oct_y = normal_oct.y;
        trace.show_tracer = should_show_tracer(weapon, shot_seq, loadout_bits);
        trace.hit_pos_x_q = QuantizeI16(hit_position.x, kShotTracePositionStepMeters);
        trace.hit_pos_y_q = QuantizeI16(hit_position.y, kShotTracePositionStepMeters);
        trace.hit_pos_z_q = QuantizeI16(hit_position.z, kShotTracePositionStepMeters);

        const double cull_sq = kTraceCullDistanceMeters * kTraceCullDistanceMeters;
        for (const auto &recipient_id : connection_ids) {
          auto recipient_state_iter = players_.find(recipient_id);
          if (recipient_state_iter == players_.end()) {
            continue;
          }
          const double dx = recipient_state_iter->second.x - shooter_pose.x;
          const double dy = recipient_state_iter->second.y - shooter_pose.y;
          const double dz = recipient_state_iter->second.z - shooter_pose.z;
          const double dist_sq = dx * dx + dy * dy + dz * dz;
          ShotTraceFx recipient_trace = trace;
          // Keep world-hit data replicated for decal/impact sync, but suppress
          // long-distance tracers to control visual noise/bandwidth.
          if (dist_sq > cull_sq) {
            recipient_trace.show_tracer = false;
          }
          emit_fx_to(recipient_id, recipient_trace);
          if (hit_kind == HitKind::World) {
            // Stream world-hit traces reliably so remote decals are authoritative.
            emit_reliable_decal_to(recipient_id, recipient_trace);
          }
        }
      }

      const afps::combat::Vec3 segment_start = origin;
      const afps::combat::Vec3 segment_end = Add(origin, Mul(shot_dir, hit_distance));
      const double capsule_radius =
          (std::isfinite(sim_config_.player_radius) && sim_config_.player_radius > 0.0)
              ? sim_config_.player_radius
              : 0.4;
      const double threshold = capsule_radius + kNearMissExtraRadius;
      const double threshold_sq = threshold * threshold;
      for (const auto &entry : pose_histories_) {
        const std::string &target_id = entry.first;
        if (target_id == event.connection_id) {
          continue;
        }
        if (!hit_target.empty() && target_id == hit_target) {
          continue;
        }
        afps::sim::PlayerState pose;
        if (!entry.second.SampleAtOrBefore(estimated_tick, pose)) {
          continue;
        }
        const afps::combat::Vec3 axis_start{pose.x, pose.y, pose.z};
        const double pose_height = afps::sim::ResolveCollisionPlayerHeight(sim_config_, &pose);
        const afps::combat::Vec3 axis_end{pose.x, pose.y, pose.z + pose_height};
        const double dist_sq =
            SegmentSegmentDistanceSquared(segment_start, segment_end, axis_start, axis_end);
        if (dist_sq > threshold_sq) {
          continue;
        }
        const double dist = std::sqrt(std::max(0.0, dist_sq));
        const double closeness = Clamp01((threshold - dist) / threshold);
        const uint8_t strength = static_cast<uint8_t>(std::llround(closeness * 255.0));
        if (strength == 0) {
          continue;
        }
        NearMissFx near_miss;
        near_miss.shooter_id = event.connection_id;
        near_miss.shot_seq = shot_seq;
        near_miss.strength = strength;
        emit_fx_to(target_id, near_miss);
      }
    } else if (weapon->kind == afps::weapons::WeaponKind::kProjectile) {
      const double shooter_eye_height =
          afps::sim::ResolveEyeHeight(sim_config_, shooter_pose.crouched);
      const afps::combat::Vec3 origin{shooter_pose.x, shooter_pose.y,
                                      shooter_pose.z + shooter_eye_height};
      const afps::combat::Vec3 muzzle = Add(origin, Mul(shot_dir, 0.2));
      if (weapon->projectile_speed > 0.0 && std::isfinite(weapon->projectile_speed)) {
        afps::combat::ProjectileState projectile;
        projectile.id = next_projectile_id_++;
        projectile.owner_id = event.connection_id;
        projectile.weapon_slot = active_slot;
        projectile.position = muzzle;
        projectile.velocity = {shot_dir.x * weapon->projectile_speed,
                               shot_dir.y * weapon->projectile_speed,
                               shot_dir.z * weapon->projectile_speed};
        projectile.ttl = kProjectileTtlSeconds;
        projectile.radius = kProjectileRadius;
        projectile.damage = weapon->damage;
        projectile.explosion_radius =
            (weapon->explosion_radius > 0.0 && std::isfinite(weapon->explosion_radius))
                ? weapon->explosion_radius
                : 0.0;
        projectiles_.push_back(projectile);

        ProjectileSpawnFx spawn;
        spawn.shooter_id = event.connection_id;
        spawn.weapon_slot = static_cast<uint8_t>(active_slot);
        spawn.shot_seq = shot_seq;
        spawn.projectile_id = projectile.id;
        spawn.pos_x_q = QuantizeI16(projectile.position.x, kProjectilePositionStepMeters);
        spawn.pos_y_q = QuantizeI16(projectile.position.y, kProjectilePositionStepMeters);
        spawn.pos_z_q = QuantizeI16(projectile.position.z, kProjectilePositionStepMeters);
        spawn.vel_x_q = QuantizeI16(projectile.velocity.x, kProjectileVelocityStepMetersPerSecond);
        spawn.vel_y_q = QuantizeI16(projectile.velocity.y, kProjectileVelocityStepMetersPerSecond);
        spawn.vel_z_q = QuantizeI16(projectile.velocity.z, kProjectileVelocityStepMetersPerSecond);
        spawn.ttl_q = QuantizeU16(projectile.ttl, kProjectileTtlStepSeconds);
        emit_fx_all(spawn);
      }
    }

    if (slot_state.ammo_in_mag <= 0) {
      const double reload_seconds = resolve_reload_seconds(weapon, loadout_bits);
      if (reload_seconds <= 0.0) {
        continue;
      }
      slot_state.reload_timer = reload_seconds;
      ReloadFx reload;
      reload.shooter_id = event.connection_id;
      reload.weapon_slot = static_cast<uint8_t>(active_slot);
      emit_fx_all(reload);
    }
  }

  // After the shots, so one fired just before the reload key still leaves the magazine.
  for (auto &[connection_id, state] : weapon_states_) {
    if (state.reload_slot < 0) {
      continue;
    }
    const int slot = resolve_active_slot(state.reload_slot);
    if (state.delayed_shot && resolve_active_slot(state.delayed_shot->request.weapon_slot) == slot) {
      continue;
    }
    state.reload_slot = -1;
    const auto combat_iter = combat_states_.find(connection_id);
    const auto *weapon = afps::weapons::ResolveWeaponSlot(weapon_config_, slot);
    if (combat_iter == combat_states_.end() || !combat_iter->second.alive || !weapon ||
        static_cast<size_t>(slot) >= state.slots.size()) {
      continue;
    }
    auto &slot_state = state.slots[static_cast<size_t>(slot)];
    const uint32_t loadout_bits = resolve_loadout_bits(connection_id);
    const double reload_seconds = resolve_reload_seconds(weapon, loadout_bits);
    if (!afps::combat::CanStartReload(slot_state.ammo_in_mag, resolve_max_ammo(weapon, loadout_bits),
                                      slot_state.reload_timer, reload_seconds)) {
      continue;
    }
    slot_state.reload_timer = reload_seconds;
    ReloadFx reload;
    reload.shooter_id = connection_id;
    reload.weapon_slot = static_cast<uint8_t>(slot);
    emit_fx_all(reload);
  }

  if (!projectiles_.empty()) {
    std::unordered_map<std::string, afps::sim::PlayerState> alive_players;
    alive_players.reserve(players_.size());
    for (const auto &entry : players_) {
      auto combat_iter = combat_states_.find(entry.first);
      if (combat_iter != combat_states_.end() && combat_iter->second.alive) {
        alive_players.emplace(entry.first, entry.second);
      }
    }
    const WorldHitBackendMode projectile_world_backend_mode = ResolveWorldHitBackendMode();
    const bool projectile_collision_mesh_enabled =
        collision_mesh_registry_loaded_ && !static_mesh_instances_.empty();
    const afps::combat::ProjectileWorldImpactResolver projectile_world_resolver =
        [&](const afps::combat::ProjectileState &projectile_state,
            const afps::combat::Vec3 &projectile_delta, const afps::sim::SimConfig &config,
            const afps::sim::CollisionWorld *world) {
          afps::combat::ProjectileWorldImpact out;
          const double len_sq = Dot(projectile_delta, projectile_delta);
          const double len = std::sqrt(len_sq);
          if (!std::isfinite(len) || len <= 1e-9) {
            return out;
          }
          const afps::combat::Vec3 dir{projectile_delta.x / len, projectile_delta.y / len,
                                       projectile_delta.z / len};
          const WorldHitResult hit =
              ResolveWorldRaycast(projectile_state.position, dir, config, world,
                                  static_mesh_instances_, collision_mesh_registry_,
                                  collision_mesh_prefab_lookup_, projectile_collision_mesh_enabled,
                                  len, projectile_world_backend_mode, &collider_instance_lookup_);
          if (!hit.hit || !std::isfinite(hit.distance) || hit.distance < 0.0 ||
              hit.distance > len) {
            return out;
          }
          out.hit = true;
          out.t = hit.distance / len;
          out.position = hit.position;
          out.normal = hit.normal;
          out.surface_type = static_cast<uint8_t>(hit.surface);
          return out;
        };

    const afps::combat::LineBlockedFn explosion_blocked = [&](const afps::combat::Vec3 &from,
                                                              const afps::combat::Vec3 &to) {
      const afps::combat::Vec3 delta{to.x - from.x, to.y - from.y, to.z - from.z};
      const double len = std::sqrt(Dot(delta, delta));
      if (!std::isfinite(len) || len <= 1e-6) {
        return false;
      }
      const afps::combat::Vec3 dir{delta.x / len, delta.y / len, delta.z / len};
      const WorldHitResult hit = ResolveWorldRaycast(
          from, dir, sim_config_, &collision_world_, static_mesh_instances_,
          collision_mesh_registry_, collision_mesh_prefab_lookup_,
          projectile_collision_mesh_enabled, len, projectile_world_backend_mode,
          &collider_instance_lookup_);
      return hit.hit && hit.distance + 1e-4 < len;
    };

    std::vector<afps::combat::ProjectileState> next_projectiles;
    next_projectiles.reserve(projectiles_.size());
    for (auto &projectile : projectiles_) {
      if (!std::isfinite(projectile.ttl) || projectile.ttl <= 0.0) {
        ProjectileRemoveFx remove;
        remove.projectile_id = projectile.id;
        emit_fx_all(remove);
        continue;
      }
      projectile.ttl = std::max(0.0, projectile.ttl - dt);
      if (projectile.ttl <= 0.0) {
        ProjectileRemoveFx remove;
        remove.projectile_id = projectile.id;
        emit_fx_all(remove);
        continue;
      }
      const afps::combat::Vec3 delta{projectile.velocity.x * dt, projectile.velocity.y * dt,
                                     projectile.velocity.z * dt};
      const auto impact = afps::combat::ResolveProjectileImpact(
          projectile, delta, sim_config_, alive_players, projectile.owner_id, &collision_world_,
          projectile_world_resolver);
      if (impact.hit) {
        const auto hits = afps::combat::ComputeExplosionDamage(
            afps::combat::ExplosionOrigin(impact), projectile.explosion_radius, projectile.damage,
            sim_config_, alive_players, "", explosion_blocked);
        for (const auto &hit : hits) {
          auto target_iter = combat_states_.find(hit.target_id);
          if (target_iter == combat_states_.end() || !target_iter->second.alive) {
            continue;
          }
          auto attacker_iter = combat_states_.find(projectile.owner_id);
          afps::combat::CombatState *attacker =
              attacker_iter == combat_states_.end() ? nullptr : &attacker_iter->second;
          bool shield_active = false;
          bool shield_facing = true;
          auto state_iter = players_.find(hit.target_id);
          if (state_iter != players_.end()) {
            shield_active = state_iter->second.shield_active;
          }
          if (shield_active) {
            shield_facing = resolve_shield_facing(hit.target_id, impact.position);
          }
          const auto dealt = afps::combat::DealDamage(
              target_iter->second, attacker, hit.damage, shield_active && shield_facing,
              sim_config_.shield_damage_multiplier);
          emit_damage(projectile.owner_id, hit.target_id, dealt,
                             shield_active && shield_facing, impact.position);
          if (dealt.killed) {
            emit_kill_feed_all(projectile.owner_id, hit.target_id, KillCause::Explosion,
                               projectile.weapon_slot);
            auto &target_state = players_[hit.target_id];
            target_state.vel_x = 0.0;
            target_state.vel_y = 0.0;
            target_state.vel_z = 0.0;
            target_state.dash_cooldown = 0.0;
            pose_histories_[hit.target_id].Clear();
            alive_players.erase(hit.target_id);
          }
        }
        afps::combat::Vec3 normal = impact.normal;
        SurfaceType surface =
            impact.hit_world ? ToSurfaceType(impact.surface_type) : SurfaceType::Energy;
        const auto normal_oct = EncodeOct16(normal.x, normal.y, normal.z);
        ProjectileImpactFx impact_event;
        impact_event.projectile_id = projectile.id;
        impact_event.hit_world = impact.hit_world;
        impact_event.target_id = impact.target_id;
        impact_event.pos_x_q = QuantizeI16(impact.position.x, kProjectilePositionStepMeters);
        impact_event.pos_y_q = QuantizeI16(impact.position.y, kProjectilePositionStepMeters);
        impact_event.pos_z_q = QuantizeI16(impact.position.z, kProjectilePositionStepMeters);
        impact_event.normal_oct_x = normal_oct.x;
        impact_event.normal_oct_y = normal_oct.y;
        impact_event.surface_type = surface;
        emit_fx_all(impact_event);
        if (impact.hit_world) {
          emit_reliable_decal_all(impact_event);
        }

        ProjectileRemoveFx remove_event;
        remove_event.projectile_id = projectile.id;
        emit_fx_all(remove_event);
        continue;
      }
      projectile.position.x += delta.x;
      projectile.position.y += delta.y;
      projectile.position.z += delta.z;
      next_projectiles.push_back(projectile);
    }
    projectiles_.swap(next_projectiles);
  }

  std::vector<afps::match::Player> match_players;
  match_players.reserve(active_ids.size());
  for (const auto &connection_id : active_ids) {
    auto &combat = combat_states_[connection_id];
    if (!match_.Scoring()) {
      combat.kills = 0;
      combat.deaths = 0;
    }
    match_players.push_back({connection_id, connection_id, combat.kills, combat.deaths});
  }
  const auto match_step = match_.Step(server_tick_, match_players);
  if (match_step.reset) {
    for (const auto &projectile : projectiles_) {
      ProjectileRemoveFx remove;
      remove.projectile_id = projectile.id;
      emit_fx_all(remove);
    }
    projectiles_.clear();
    pending_fires_.clear();
    departed_scores_.clear();
    for (auto &pickup : pickups_) {
      if (!pickup.active) {
        pickup.active = true;
        pickup.respawn_tick = -1;
        emit_reliable_decal_all(to_spawn_fx(pickup));
      }
    }
    // Spawns are chosen around players already placed, not where people stood in the last match.
    players_.clear();
    recent_deaths_.clear();
    for (const auto &connection_id : active_ids) {
      combat_states_[connection_id] = afps::combat::CreateCombatState();
      players_[connection_id] = MakeSpawnState(connection_id);
      LogSpawnState(connection_id, players_[connection_id], "match");
      init_weapon_state(weapon_states_[connection_id], connection_id);
      // Nobody can be hit where they stood before the reset.
      pose_histories_[connection_id].Clear();
      afps::combat::RecordPose(pose_histories_[connection_id], combat_states_[connection_id],
                               server_tick_, players_[connection_id]);
    }
    snapshot_sequence_.clear(); // start from full snapshots
  }
  if (match_step.changed) {
    match_state_stale_ = true;
  }
  for (auto &entry : combat_states_) {
    entry.second.damage_off = !match_.CanDamage();
  }
  if (!match_.CanFire()) {
    pending_fires_.clear();
    for (auto &entry : weapon_states_) {
      entry.second.delayed_shot.reset();
    }
  }
  SendMatchState(connection_ids);

  auto fx_priority = [](const FxEventData &event) {
    return std::visit(
        [](const auto &typed) {
          using T = std::decay_t<decltype(typed)>;
          // Lower values are dropped first when an unreliable FX batch exceeds
          // packet budget. Keep world-hit traces late in this list so remote
          // clients still receive impact/decal placement data.
          if constexpr (std::is_same_v<T, NearMissFx>)
            return 0;
          if constexpr (std::is_same_v<T, PickupSpawnedFx> || std::is_same_v<T, AbilityUsedFx>)
            return 1;
          if constexpr (std::is_same_v<T, PickupTakenFx>)
            return 2;
          if constexpr (std::is_same_v<T, ReloadFx>)
            return 3;
          if constexpr (std::is_same_v<T, OverheatFx>)
            return 4;
          if constexpr (std::is_same_v<T, VentFx>)
            return 5;
          if constexpr (std::is_same_v<T, ShotFiredFx>)
            return 6;
          if constexpr (std::is_same_v<T, ProjectileSpawnFx>)
            return 7;
          if constexpr (std::is_same_v<T, ProjectileRemoveFx>)
            return 8;
          if constexpr (std::is_same_v<T, ShotTraceFx>)
            return 9;
          if constexpr (std::is_same_v<T, ProjectileImpactFx>)
            return 10;
          if constexpr (std::is_same_v<T, HitConfirmedFx> || std::is_same_v<T, DamageTakenFx>)
            return 11;
          if constexpr (std::is_same_v<T, KillFeedFx>)
            return 12;
          return 0;
        },
        event);
  };

  for (const auto &recipient_id : connection_ids) {
    auto iter = fx_events.find(recipient_id);
    if (iter == fx_events.end() || iter->second.empty()) {
      continue;
    }
    auto &events = iter->second;
    const uint32_t server_seq_ack = store_.LastClientMessageSeq(recipient_id);

    while (!events.empty()) {
      GameEventBatch batch;
      batch.server_tick = server_tick_;
      batch.events = events;
      const auto probe = BuildGameEventBatch(batch, 0, server_seq_ack);
      if (probe.size() <= kMaxClientMessageBytes) {
        const auto payload =
            BuildGameEventBatch(batch, store_.NextServerMessageSeq(recipient_id), server_seq_ack);
        store_.SendUnreliable(recipient_id, payload);
        break;
      }
      size_t drop_index = 0;
      int lowest = fx_priority(events[0]);
      for (size_t i = 1; i < events.size(); ++i) {
        const int prio = fx_priority(events[i]);
        if (prio < lowest) {
          lowest = prio;
          drop_index = i;
        }
      }
      events.erase(events.begin() + static_cast<long>(drop_index));
    }
  }

  constexpr size_t kMaxReliableDecalEventsPerMessage = 24;
  for (const auto &recipient_id : connection_ids) {
    auto iter = reliable_decal_events.find(recipient_id);
    if (iter == reliable_decal_events.end() || iter->second.empty()) {
      continue;
    }
    auto &events = iter->second;
    size_t index = 0;
    while (index < events.size()) {
      size_t count = std::min(kMaxReliableDecalEventsPerMessage, events.size() - index);
      bool sent = false;
      while (count > 0 && !sent) {
        GameEventBatch batch;
        batch.server_tick = server_tick_;
        batch.events.insert(batch.events.end(), events.begin() + static_cast<long>(index),
                            events.begin() + static_cast<long>(index + count));
        const auto payload = BuildGameEventBatch(batch, store_.NextServerMessageSeq(recipient_id),
                                                 store_.LastClientMessageSeq(recipient_id));
        if (payload.size() <= kMaxClientMessageBytes) {
          store_.SendReliable(recipient_id, payload);
          index += count;
          sent = true;
        } else {
          count /= 2;
        }
      }
      if (!sent) {
        // Skip malformed/unencodable entry to avoid stalling the stream.
        index += 1;
      }
    }
  }

  if (accumulator_.tick_rate() > 0) {
    snapshot_accumulator_ +=
        static_cast<double>(kSnapshotRate) / static_cast<double>(accumulator_.tick_rate());
  }
  if (snapshot_accumulator_ >= 1.0) {
    snapshot_accumulator_ -= 1.0;
    std::vector<StateSnapshot> keyframes;
    std::vector<StateSnapshotDelta> deltas;
    for (const auto &connection_id : active_ids) {
      StateSnapshot snapshot;
      snapshot.server_tick = server_tick_;
      snapshot.client_id = connection_id;
      auto seq_iter = last_input_seq_.find(connection_id);
      snapshot.last_processed_input_seq =
          (seq_iter == last_input_seq_.end()) ? -1 : seq_iter->second;
      auto input_iter = last_inputs_.find(connection_id);
      snapshot.weapon_slot =
          (input_iter == last_inputs_.end()) ? 0 : input_iter->second.weapon_slot;
      if (!weapon_config_.slots.empty()) {
        const int max_slot = static_cast<int>(weapon_config_.slots.size() - 1);
        snapshot.weapon_slot = std::min(snapshot.weapon_slot, max_slot);
      }
      auto weapon_state_iter = weapon_states_.find(connection_id);
      if (weapon_state_iter != weapon_states_.end() && snapshot.weapon_slot >= 0 &&
          static_cast<size_t>(snapshot.weapon_slot) < weapon_state_iter->second.slots.size()) {
        snapshot.ammo_in_mag = weapon_state_iter->second.slots[snapshot.weapon_slot].ammo_in_mag;
      }
      auto state_iter = players_.find(connection_id);
      if (state_iter != players_.end()) {
        snapshot.pos_x = state_iter->second.x;
        snapshot.pos_y = state_iter->second.y;
        snapshot.pos_z = state_iter->second.z;
        snapshot.vel_x = state_iter->second.vel_x;
        snapshot.vel_y = state_iter->second.vel_y;
        snapshot.vel_z = state_iter->second.vel_z;
        snapshot.dash_cooldown = state_iter->second.dash_cooldown;
      }
      auto combat_iter = combat_states_.find(connection_id);
      if (combat_iter != combat_states_.end()) {
        snapshot.health = combat_iter->second.health;
        snapshot.kills = combat_iter->second.kills;
        snapshot.deaths = combat_iter->second.deaths;
      }
      const auto view = resolve_view(connection_id);
      snapshot.view_yaw_q = QuantizeYaw(view.yaw);
      snapshot.view_pitch_q = QuantizePitch(view.pitch);

      uint8_t flags = 0;
      if (input_iter != last_inputs_.end()) {
        if (input_iter->second.ads) {
          flags |= kPlayerFlagAds;
        }
        if (input_iter->second.sprint) {
          flags |= kPlayerFlagSprint;
        }
      }
      bool reloading = false;
      bool overheated = false;
      if (weapon_state_iter != weapon_states_.end() && snapshot.weapon_slot >= 0 &&
          static_cast<size_t>(snapshot.weapon_slot) < weapon_state_iter->second.slots.size()) {
        const auto &slot = weapon_state_iter->second.slots[snapshot.weapon_slot];
        reloading = slot.reload_timer > 0.0;
        overheated = slot.overheat_timer > 0.0;
        snapshot.weapon_heat_q = quantize_unit_u16(slot.heat);
      } else {
        snapshot.weapon_heat_q = 0;
      }
      if (reloading) {
        flags |= kPlayerFlagReloading;
      }
      if (state_iter != players_.end() && state_iter->second.shield_active) {
        flags |= kPlayerFlagShieldActive;
      }
      if (overheated) {
        flags |= kPlayerFlagOverheated;
      }
      if (state_iter != players_.end() && state_iter->second.crouched) {
        flags |= kPlayerFlagCrouched;
      }
      if (state_iter != players_.end() && state_iter->second.grapple_active) {
        flags |= kPlayerFlagGrappling;
        snapshot.grapple_x_q =
            QuantizeI16(state_iter->second.grapple_anchor_x, kGrapplePositionStepMeters);
        snapshot.grapple_y_q =
            QuantizeI16(state_iter->second.grapple_anchor_y, kGrapplePositionStepMeters);
        snapshot.grapple_z_q =
            QuantizeI16(state_iter->second.grapple_anchor_z, kGrapplePositionStepMeters);
      }
      snapshot.player_flags = flags;
      auto loadout_iter = loadout_bits_.find(connection_id);
      snapshot.loadout_bits = (loadout_iter == loadout_bits_.end()) ? 0 : loadout_iter->second;
      auto baseline_iter = last_full_snapshots_.find(connection_id);
      int &sequence = snapshot_sequence_[connection_id];
      const bool needs_full = (baseline_iter == last_full_snapshots_.end()) ||
                              (snapshot_keyframe_interval_ <= 0) ||
                              (sequence % snapshot_keyframe_interval_ == 0);

      if (needs_full) {
        keyframes.push_back(snapshot);
        last_full_snapshots_[connection_id] = snapshot;
        sequence += 1;
        continue;
      }

      const StateSnapshot &baseline = baseline_iter->second;
      StateSnapshotDelta delta;
      delta.server_tick = snapshot.server_tick;
      delta.base_tick = baseline.server_tick;
      delta.last_processed_input_seq = snapshot.last_processed_input_seq;
      delta.client_id = snapshot.client_id;
      delta.mask = 0;
      if (snapshot.pos_x != baseline.pos_x) {
        delta.mask |= kSnapshotMaskPosX;
        delta.pos_x = snapshot.pos_x;
      }
      if (snapshot.pos_y != baseline.pos_y) {
        delta.mask |= kSnapshotMaskPosY;
        delta.pos_y = snapshot.pos_y;
      }
      if (snapshot.pos_z != baseline.pos_z) {
        delta.mask |= kSnapshotMaskPosZ;
        delta.pos_z = snapshot.pos_z;
      }
      if (snapshot.vel_x != baseline.vel_x) {
        delta.mask |= kSnapshotMaskVelX;
        delta.vel_x = snapshot.vel_x;
      }
      if (snapshot.vel_y != baseline.vel_y) {
        delta.mask |= kSnapshotMaskVelY;
        delta.vel_y = snapshot.vel_y;
      }
      if (snapshot.vel_z != baseline.vel_z) {
        delta.mask |= kSnapshotMaskVelZ;
        delta.vel_z = snapshot.vel_z;
      }
      if (snapshot.weapon_slot != baseline.weapon_slot) {
        delta.mask |= kSnapshotMaskWeaponSlot;
        delta.weapon_slot = snapshot.weapon_slot;
      }
      if (snapshot.ammo_in_mag != baseline.ammo_in_mag) {
        delta.mask |= kSnapshotMaskAmmoInMag;
        delta.ammo_in_mag = snapshot.ammo_in_mag;
      }
      if (snapshot.dash_cooldown != baseline.dash_cooldown) {
        delta.mask |= kSnapshotMaskDashCooldown;
        delta.dash_cooldown = snapshot.dash_cooldown;
      }
      if (snapshot.health != baseline.health) {
        delta.mask |= kSnapshotMaskHealth;
        delta.health = snapshot.health;
      }
      if (snapshot.kills != baseline.kills) {
        delta.mask |= kSnapshotMaskKills;
        delta.kills = snapshot.kills;
      }
      if (snapshot.deaths != baseline.deaths) {
        delta.mask |= kSnapshotMaskDeaths;
        delta.deaths = snapshot.deaths;
      }
      if (snapshot.view_yaw_q != baseline.view_yaw_q) {
        delta.mask |= kSnapshotMaskViewYawQ;
        delta.view_yaw_q = snapshot.view_yaw_q;
      }
      if (snapshot.view_pitch_q != baseline.view_pitch_q) {
        delta.mask |= kSnapshotMaskViewPitchQ;
        delta.view_pitch_q = snapshot.view_pitch_q;
      }
      if (snapshot.player_flags != baseline.player_flags) {
        delta.mask |= kSnapshotMaskPlayerFlags;
        delta.player_flags = snapshot.player_flags;
      }
      if (snapshot.weapon_heat_q != baseline.weapon_heat_q) {
        delta.mask |= kSnapshotMaskWeaponHeatQ;
        delta.weapon_heat_q = snapshot.weapon_heat_q;
      }
      if (snapshot.loadout_bits != baseline.loadout_bits) {
        delta.mask |= kSnapshotMaskLoadoutBits;
        delta.loadout_bits = snapshot.loadout_bits;
      }
      if (snapshot.grapple_x_q != baseline.grapple_x_q ||
          snapshot.grapple_y_q != baseline.grapple_y_q ||
          snapshot.grapple_z_q != baseline.grapple_z_q) {
        delta.mask |= kSnapshotMaskGrapple;
        delta.grapple_x_q = snapshot.grapple_x_q;
        delta.grapple_y_q = snapshot.grapple_y_q;
        delta.grapple_z_q = snapshot.grapple_z_q;
      }

      deltas.push_back(std::move(delta));
      sequence += 1;
    }

    const auto payloads = BuildSnapshotBatchPayloads(keyframes, deltas);
    for (const auto &recipient_id : connection_ids) {
      for (const auto &payload : payloads) {
        const uint32_t msg_seq = store_.NextServerMessageSeq(recipient_id);
        const auto message = EncodeEnvelope(MessageType::SnapshotBatch, payload.data(),
                                            payload.size(), msg_seq,
                                            store_.LastClientMessageSeq(recipient_id));
        if (store_.SendUnreliable(recipient_id, message)) {
          snapshot_acks_[recipient_id].Record(msg_seq, server_tick_);
          snapshot_count_ += 1;
        }
      }
    }
  }
}

void TickLoop::KeepDepartedScores(const std::unordered_set<std::string> &active) {
  for (const auto &[id, combat] : combat_states_) {
    if (active.count(id) > 0) {
      continue;
    }
    const auto identity = identities_.find(id);
    if (match_.KeepsScores() && identity != identities_.end() &&
        !identity->second.connection_nonce.empty() && (combat.kills > 0 || combat.deaths > 0)) {
      departed_scores_[identity->second.connection_nonce] = {combat.kills, combat.deaths};
    }
  }
}

void TickLoop::RestoreScore(const std::string &connection_id) {
  const auto &identity = identities_[connection_id] = IdentityOf(connection_id);
  if (!match_.KeepsScores() || identity.resume_nonce.empty()) {
    return;
  }
  auto &combat = combat_states_[connection_id];
  const auto departed = departed_scores_.find(identity.resume_nonce);
  if (departed != departed_scores_.end()) {
    combat.kills = departed->second.kills;
    combat.deaths = departed->second.deaths;
    departed_scores_.erase(departed);
    return;
  }
  // The server may not have noticed yet that the old connection is gone.
  for (const auto &[id, other] : identities_) {
    const auto old = combat_states_.find(id);
    if (id != connection_id && other.connection_nonce == identity.resume_nonce &&
        old != combat_states_.end()) {
      combat.kills = std::exchange(old->second.kills, 0);
      combat.deaths = std::exchange(old->second.deaths, 0);
      return;
    }
  }
}

void TickLoop::SendMatchState(const std::vector<std::string> &active_ids) {
  constexpr size_t kMaxStandings = 24; // keeps the message well under the size limit
  if (match_state_stale_) {
    match_state_stale_ = false;
    match_state_sent_.clear();
    match_state_ = {};
    match_state_.phase = static_cast<uint8_t>(match_.phase());
    match_state_.phase_end_tick = match_.phase_end_tick();
    match_state_.reset_tick = match_.reset_tick();
    match_state_.kill_limit = match_.config().kill_limit;
    match_state_.time_limit_seconds = match_.config().time_limit_seconds;
    match_state_.short_handed = match_.short_handed();
    match_state_.end_reason = static_cast<uint8_t>(match_.end_reason());
    for (const auto &standing : match_.results()) {
      const auto identity = identities_.find(standing.player.id);
      match_state_.standings.push_back(
          {standing.player.id, identity == identities_.end() ? "" : identity->second.nickname,
           standing.place, standing.player.kills, standing.player.deaths});
    }
  }
  for (const auto &connection_id : active_ids) {
    if (match_state_sent_.count(connection_id) > 0) {
      continue;
    }
    MatchState state = match_state_;
    state.server_tick = server_tick_;
    if (state.standings.size() > kMaxStandings) {
      const auto own = std::find_if(
          state.standings.begin() + kMaxStandings, state.standings.end(),
          [&](const MatchStanding &standing) { return standing.client_id == connection_id; });
      if (own != state.standings.end()) {
        state.standings[kMaxStandings] = *own;
        state.standings.resize(kMaxStandings + 1);
      } else {
        state.standings.resize(kMaxStandings);
      }
    }
    if (store_.SendReliable(connection_id,
                            BuildMatchState(state, store_.NextServerMessageSeq(connection_id),
                                            store_.LastClientMessageSeq(connection_id)))) {
      match_state_sent_.insert(connection_id);
    }
  }
}
#endif
