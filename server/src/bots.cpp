#include "bots.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <deque>
#include <map>

namespace afps::bots {
namespace {
constexpr double kPi = 3.14159265358979323846;

// When everyone has gone, the bots play on this long so a dropped player finds the match as it was.
constexpr double kLingerSeconds = 15.0;
// A gap left by a person is filled after this long. Reconnecting takes less.
constexpr double kRefillSeconds = 5.0;

// How often bots look, in ticks: at whom they fight as often as clients get snapshots, at everybody
// else less often. Bots take turns.
constexpr int kTrackPeriod = 3;
constexpr int kScanPeriod = 12;
constexpr int kDecidePeriod = 6;
constexpr int kPathStepsPerTick = 500;
constexpr int kCoverSamples = 24;
constexpr int kCoverSamplesPerTick = 2;

constexpr double kForgetGlimpseSeconds = 0.25;
constexpr double kStillAlertSeconds = 1.5;
constexpr double kAlertReaction = 0.6;
constexpr double kChaseSeconds = 6.0;
constexpr double kHearingMeters = 25.0;
constexpr double kSuppressedHearingMeters = 10.0;
constexpr double kHearingError = 0.15; // metres per metre of distance

constexpr double kMaxTurnRate = 7.5; // radians per second
constexpr double kCalmTurnRate = 3.5;
constexpr double kTurnAcceleration = 60.0;
constexpr double kTurnGain = 11.0;
constexpr double kMaxPitch = 1.2;

constexpr double kReachedMeters = 0.45;
constexpr double kReachedExactlyMeters = 0.2;
constexpr double kStuckSeconds = 1.0;
constexpr double kStuckMeters = 0.5;
constexpr double kTeleportMeters = 3.0;

constexpr double kLowHealth = 40.0;
constexpr double kWantsHealth = 70.0;

// Recoil exactly as the client applies it to the view of a player without attachments; see
// resolveRecoilKick and resolveRecoilRecovery in client/src/main.ts.
constexpr double kRecoilRecovery = 10.0;
constexpr double kMaxRecoil = 0.6;

double RecoilKick(const afps::weapons::WeaponDef &weapon, bool ads) {
  const double rate = std::clamp(0.18 / std::max(0.05, weapon.cooldown_seconds), 0.6, 1.4);
  double kick = 0.007 + weapon.damage * 0.00045;
  if (weapon.kind == afps::weapons::WeaponKind::kProjectile) {
    kick *= 1.5;
  }
  if (weapon.fire_mode == afps::weapons::FireMode::kSemi) {
    kick *= 1.1;
  }
  return std::min(kick * rate * (ads ? 0.75 : 1.0), 0.08);
}

constexpr std::array<const char *, 32> kNames = {
    "Alex",  "Bruno", "Carla", "Dana",  "Emil",  "Fiona", "Goran", "Hanna",
    "Igor",  "Jonas", "Karin", "Luis",  "Maya",  "Nico",  "Olga",  "Pablo",
    "Quinn", "Rosa",  "Sven",  "Tessa", "Umar",  "Vera",  "Wanda", "Xenia",
    "Yann",  "Zoe",   "Oscar", "Lena",  "Marta", "Felix", "Irene", "Tom"};
static_assert(kNames.size() >= kMaxPlayers);

double Distance(const Point &a, const Point &b) {
  return std::hypot(a.x - b.x, a.y - b.y);
}

double YawTo(const Point &from, const Point &to) {
  return std::atan2(to.x - from.x, from.y - to.y);
}

double Approach(double value, double target, double max_step) {
  return value + std::clamp(target - value, -max_step, max_step);
}
} // namespace

std::optional<Difficulty> ParseDifficulty(const std::string &name) {
  if (name == "easy") {
    return Difficulty::Easy;
  }
  if (name == "normal") {
    return Difficulty::Normal;
  }
  if (name == "hard") {
    return Difficulty::Hard;
  }
  return std::nullopt;
}

const Skill &SkillFor(Difficulty difficulty) {
  static const Skill easy{0.55, 0.95, 0.30, 0.105, 0.80, 0.26, 0.30, 0.25};
  static const Skill normal{0.32, 0.60, 0.20, 0.066, 0.55, 0.19, 0.55, 0.55};
  static const Skill hard{0.20, 0.36, 0.14, 0.036, 0.40, 0.13, 0.80, 0.85};
  switch (difficulty) {
  case Difficulty::Easy:
    return easy;
  case Difficulty::Hard:
    return hard;
  case Difficulty::Normal:
    break;
  }
  return normal;
}

std::optional<afps::sim::Vec3> FindVisiblePart(const afps::sim::CollisionWorld &world,
                                               const afps::sim::SimConfig &config,
                                               const afps::sim::PlayerState &observer,
                                               const afps::sim::PlayerState &target) {
  constexpr double kShoulder = 0.3;
  const afps::sim::Vec3 eye{observer.x, observer.y,
                            observer.z + afps::sim::ResolveEyeHeight(config, observer.crouched)};
  const double height = afps::sim::ResolveCollisionPlayerHeight(config, &target);
  const double chest = target.z + height * 0.65;
  const double head = target.z + height * 0.92;
  const double distance = std::hypot(target.x - observer.x, target.y - observer.y);
  const double side_x = distance > 1e-6 ? -(target.y - observer.y) / distance * kShoulder : 0.0;
  const double side_y = distance > 1e-6 ? (target.x - observer.x) / distance * kShoulder : 0.0;
  const std::array<afps::sim::Vec3, 4> parts = {{{target.x, target.y, chest},
                                                 {target.x, target.y, head},
                                                 {target.x + side_x, target.y + side_y, chest},
                                                 {target.x - side_x, target.y - side_y, chest}}};
  for (const auto &part : parts) {
    if (!afps::spawn::IsLineBlocked(world, eye, part)) {
      return part;
    }
  }
  return std::nullopt;
}

// One bot's mind. Works only with what Look and Hear have put into it, never with where players
// really are.
struct Bots::Brain {
  struct Sighting {
    int tick = 0;
    afps::sim::PlayerState state;
    afps::sim::Vec3 aim; // off the player's position
  };
  struct Contact {
    int since_tick = 0; // when the current sighting began
    int react_tick = 0;
    int last_seen_tick = 0;
    bool visible = false;
    bool aware = false; // seen long enough to act on
    std::deque<Sighting> sightings;
  };
  enum class Mode { Roam, Fight, Hunt, Cover };

  Brain(Bots &owner, const Bot &bot, uint32_t seed)
      : owner(owner), id(bot.id), number(bot.number), skill(SkillFor(owner.config_.difficulty)),
        rng(seed) {}

  Bots &owner;
  const std::string id;
  const int number;
  const Skill &skill;
  std::mt19937 rng;
  int tick = 0;
  int input_seq = 0;
  int shot_seq = 0;

  // Body as of the last tick.
  bool alive = false;
  Point position;
  Point velocity;
  double health = 0.0;

  // Mind
  std::map<std::string, Contact> contacts;
  std::string target_id;
  Mode mode = Mode::Roam;
  int mode_until = 0;
  struct Noise {
    Point position;
    int react_tick = 0;
  };
  std::optional<Noise> noise;
  Point threat; // where the enemy was last known to be, for Hunt and Cover
  int last_fight_tick = -100000;

  // Legs
  std::vector<Point> path;
  size_t path_index = 0;
  std::optional<Point> goal;
  std::optional<size_t> goal_item;
  int off_path = 0;
  Point stuck_from;
  int stuck_check_tick = 0;
  int jump_tick = -1;
  int strafe_until = 0;
  double strafe_side = 1.0;
  double strafe_speed = 1.0;
  bool strafe_crouch = false;
  struct CoverSearch {
    int samples_left = 0;
    std::optional<Point> best;
    double best_score = 0.0;
    bool best_crouched = false;
  } cover;
  bool cover_crouch = false;
  int dash_tick = -1;

  // Eyes and hands
  double yaw = 0.0;
  double pitch = 0.0;
  double yaw_rate = 0.0;
  double pitch_rate = 0.0;
  double recoil_yaw = 0.0;
  double recoil_pitch = 0.0;
  double error_yaw = 0.0;
  double error_pitch = 0.0;
  double drift_yaw = 0.0;
  double drift_pitch = 0.0;
  int glance_until = 0;
  double glance = 0.0;      // off the direction of travel
  double resting_yaw = 0.0; // where to look when standing still
  int primary_slot = 0;
  int launcher_slot = -1; // picked up, used until it is empty
  int slot = 0;
  int burst_left = 0;
  int next_shot_tick = 0;
  int reload_pressed_tick = -100000;

  double Random(double low, double high) {
    return low + (high - low) * (static_cast<double>(rng()) / 4294967296.0);
  }
  bool Chance(double probability) { return Random(0.0, 1.0) < probability; }
  int Ticks(double seconds) const {
    return static_cast<int>(std::lround(seconds * owner.tick_rate_));
  }
  double Seconds(int ticks) const { return static_cast<double>(ticks) / owner.tick_rate_; }
  bool IsTurn(int period) const { return (tick + number) % period == 0; }
  const afps::weapons::WeaponDef &Weapon() const {
    return *afps::weapons::ResolveWeaponSlot(owner.weapons_, slot);
  }

  void StartLife(const Fighter &self) {
    contacts.clear();
    target_id.clear();
    noise.reset();
    mode = Mode::Roam;
    last_fight_tick = -100000;
    StopWalking();
    cover = {};
    health = self.health;
    launcher_slot = -1;
    const auto &slots = owner.primary_slots_;
    primary_slot = slots.empty() ? 0 : slots[rng() % slots.size()];
    slot = primary_slot;
    yaw_rate = pitch_rate = recoil_yaw = recoil_pitch = 0.0;
    glance_until = tick;
    pitch = 0.0;
    // Start facing the middle, where the room is.
    yaw = YawTo({self.state.x, self.state.y}, {0.0, 0.0});
    stuck_from = {self.state.x, self.state.y};
    stuck_check_tick = tick;
  }

  void StopWalking() {
    path.clear();
    path_index = 0;
    goal.reset();
    goal_item.reset();
    off_path = 0;
    owner.planner_.Cancel(number);
  }

  void WalkTo(const Point &to) {
    StopWalking();
    goal = to;
    owner.planner_.Request(number, position, to);
  }

  // Senses

  int ReactionTicks(double distance, bool alert) {
    const double delay = Random(skill.reaction_min, skill.reaction_max) *
                         (1.0 + 0.4 * std::min(1.0, distance / 40.0));
    return Ticks(std::max(skill.reaction_min, delay * (alert ? kAlertReaction : 1.0)));
  }

  void LookAt(const Fighter &self, const Fighter &other) {
    const auto known = contacts.find(other.id);
    if (!other.alive) {
      // Deaths are in the kill feed.
      if (known != contacts.end()) {
        contacts.erase(known);
      }
      return;
    }
    const Point spot{other.state.x, other.state.y};
    const double off = std::abs(afps::sim::WrapAngle(YawTo(position, spot) - yaw));
    const auto part = off <= kHalfFieldOfView
                           ? FindVisiblePart(owner.world_, owner.sim_, self.state, other.state)
                           : std::nullopt;
    if (!part) {
      if (known != contacts.end()) {
        known->second.visible = false;
      }
      return;
    }
    const bool is_new = known == contacts.end();
    Contact &contact = contacts[other.id];
    if (is_new || tick - contact.last_seen_tick > Ticks(kForgetGlimpseSeconds)) {
      const bool alert =
          contact.aware && tick - contact.last_seen_tick < Ticks(kStillAlertSeconds);
      contact.aware = false;
      contact.since_tick = tick;
      contact.react_tick = tick + ReactionTicks(Distance(position, spot), alert);
      contact.sightings.clear();
    }
    contact.visible = true;
    contact.last_seen_tick = tick;
    contact.aware = contact.aware || tick >= contact.react_tick;
    contact.sightings.push_back({tick, other.state, {part->x - spot.x, part->y - spot.y, part->z}});
    while (contact.sightings.size() > 1 &&
           contact.sightings[1].tick <= tick - Ticks(skill.tracking_delay)) {
      contact.sightings.pop_front();
    }
  }

  void Look(const Fighter &self, const Scene &scene) {
    for (const auto &other : scene.fighters) {
      if (other.id != id && IsTurn(other.id == target_id ? kTrackPeriod : kScanPeriod)) {
        LookAt(self, other);
      }
    }
    for (auto iter = contacts.begin(); iter != contacts.end();) {
      const bool gone =
          std::none_of(scene.fighters.begin(), scene.fighters.end(),
                       [&](const Fighter &other) { return other.id == iter->first; });
      iter = gone || tick - iter->second.last_seen_tick > Ticks(2.0 * kChaseSeconds)
                 ? contacts.erase(iter)
                 : std::next(iter);
    }
  }

  void Hear(const Fighter &self, const Scene &scene) {
    // Being hit tells roughly where from, however far away.
    const bool hurt = self.health < health - 1e-6;
    health = self.health;
    for (const auto &shot : scene.gunshots) {
      const double distance = Distance(position, shot.position);
      const double range = shot.suppressed ? kSuppressedHearingMeters : kHearingMeters;
      if (shot.shooter_id == id || (distance > range && !hurt) || (noise && !hurt)) {
        continue;
      }
      const double error = distance * kHearingError;
      noise = Noise{{shot.position.x + Random(-error, error), shot.position.y + Random(-error, error)},
                    tick + ReactionTicks(distance, hurt)};
    }
  }

  // Where the bot believes someone is by now.
  struct Belief {
    Point position;
    afps::sim::Vec3 aim;
    double feet_z = 0.0;
    double vel_x = 0.0;
    double vel_y = 0.0;
  };
  Belief Believe(const Contact &contact) const {
    const Sighting &seen = contact.sightings.front();
    const double age = std::min(0.35, Seconds(tick - seen.tick));
    return {{seen.state.x + seen.state.vel_x * age, seen.state.y + seen.state.vel_y * age},
            seen.aim,
            seen.state.z,
            seen.state.vel_x,
            seen.state.vel_y};
  }

  // Decisions

  const Contact *Target() const {
    const auto iter = contacts.find(target_id);
    return iter == contacts.end() || !iter->second.aware ? nullptr : &iter->second;
  }

  void PickTarget() {
    std::string best;
    double best_distance = 0.0;
    for (const auto &[other_id, contact] : contacts) {
      if (!contact.aware || !contact.visible) {
        continue;
      }
      // Changing one's mind takes a clear reason.
      const double distance =
          Distance(position, Believe(contact).position) * (other_id == target_id ? 0.6 : 1.0);
      if (best.empty() || distance < best_distance) {
        best = other_id;
        best_distance = distance;
      }
    }
    if (best.empty()) {
      return;
    }
    if (best != target_id || mode == Mode::Roam || mode == Mode::Hunt) {
      const double size = skill.aim_error_start * Random(0.5, 1.5);
      const double direction = Random(0.0, 2.0 * kPi);
      error_yaw = size * std::cos(direction);
      error_pitch = 0.5 * size * std::sin(direction);
      burst_left = 0;
      strafe_until = tick;
    }
    target_id = best;
    noise.reset();
  }

  void Enter(Mode next, double seconds) {
    mode = next;
    mode_until = tick + Ticks(seconds);
    StopWalking();
    cover = {};
  }

  void StartCoverSearch() {
    cover = {};
    cover.samples_left = kCoverSamples;
  }

  void Decide(const Scene &scene, const Gun &gun) {
    PickTarget();
    const Contact *target = Target();
    if (!scene.can_fire) {
      target_id.clear();
      target = nullptr;
      if (mode != Mode::Roam) {
        Enter(Mode::Roam, 0.0);
      }
    }
    if (target) {
      threat = Believe(*target).position;
      if (target->visible) {
        last_fight_tick = tick;
      }
    }
    const bool in_sight = target && target->visible;
    const bool vulnerable = gun.reloading || health < kLowHealth;

    switch (mode) {
    case Mode::Roam:
    case Mode::Hunt:
      if (in_sight) {
        Enter(Mode::Fight, 0.0);
      } else if (noise && tick >= noise->react_tick) {
        const Point heard = noise->position;
        noise.reset();
        if (scene.can_fire && mode == Mode::Roam) {
          threat = heard;
          if (Chance(0.3 + 0.6 * skill.aggression)) {
            Enter(Mode::Hunt, kChaseSeconds);
            WalkTo(threat);
          } else {
            glance = afps::sim::WrapAngle(YawTo(position, heard) - yaw);
            glance_until = tick + Ticks(1.2);
          }
        }
      } else if (mode == Mode::Hunt &&
                 (tick >= mode_until || Distance(position, threat) < 2.5 || !goal)) {
        target_id.clear();
        Enter(Mode::Roam, 0.0);
      }
      break;
    case Mode::Fight:
      if (!target || tick - target->last_seen_tick > Ticks(0.6)) {
        if (target && Chance(0.25 + 0.7 * skill.aggression) && health >= kLowHealth) {
          Enter(Mode::Hunt, kChaseSeconds);
          WalkTo(threat);
        } else {
          target_id.clear();
          Enter(Mode::Roam, 0.0);
        }
      } else if (cover.samples_left == 0 && cover.best) {
        const Point spot = *cover.best;
        const bool crouched = cover.best_crouched;
        Enter(Mode::Cover, 3.5);
        WalkTo(spot);
        cover_crouch = crouched;
        if (Chance(0.4)) {
          dash_tick = tick + Ticks(Random(0.1, 0.4));
        }
      } else if (vulnerable && cover.samples_left == 0 && Chance(0.25 * (1.2 - skill.aggression))) {
        StartCoverSearch();
      }
      break;
    case Mode::Cover:
      if (tick >= mode_until || (!vulnerable && Chance(0.1 + 0.3 * skill.aggression))) {
        if (in_sight) {
          Enter(Mode::Fight, 0.0);
        } else if (health >= kLowHealth && Chance(skill.aggression)) {
          Enter(Mode::Hunt, kChaseSeconds);
          WalkTo(threat);
        } else {
          target_id.clear();
          Enter(Mode::Roam, 0.0);
        }
      }
      break;
    }

    if (mode == Mode::Roam && !goal) {
      PickGoal(scene);
    }
  }

  void PickGoal(const Scene &scene) {
    std::optional<size_t> best;
    double best_distance = 0.0;
    const bool wants_health = health < kWantsHealth;
    if (wants_health || Chance(0.35)) {
      for (size_t i = 0; i < scene.items.size(); ++i) {
        const Item &item = scene.items[i];
        const double distance = Distance(position, item.position);
        if (item.active && item.is_health == wants_health &&
            owner.grid_.NearestCell(item.position.x, item.position.y) != NavGrid::kNoCell &&
            (!best || distance < best_distance)) {
          best = i;
          best_distance = distance;
        }
      }
    }
    if (best) {
      WalkTo(scene.items[*best].position);
      goal_item = best;
      return;
    }
    Point spot = position;
    for (int i = 0; i < 6 && Distance(position, spot) < 12.0; ++i) {
      const int cell = owner.grid_.RandomCell(rng);
      if (cell == NavGrid::kNoCell) {
        return;
      }
      spot = owner.grid_.PointAt(cell);
    }
    WalkTo(spot);
  }

  void SearchCover() {
    if (cover.samples_left <= 0) {
      return;
    }
    const afps::sim::Vec3 eye{threat.x, threat.y, afps::sim::ResolveEyeHeight(owner.sim_)};
    const auto hidden = [&](const Point &spot, double height) {
      return afps::spawn::IsLineBlocked(owner.world_, eye, {spot.x, spot.y, height});
    };
    for (int i = 0; i < kCoverSamplesPerTick && cover.samples_left > 0; ++i, --cover.samples_left) {
      const double angle = Random(0.0, 2.0 * kPi);
      const double reach = Random(1.5, 10.0);
      const Point spot{position.x + std::cos(angle) * reach, position.y + std::sin(angle) * reach};
      if (!owner.grid_.IsOpen(spot.x, spot.y) || !hidden(spot, 0.6)) {
        continue;
      }
      const bool standing = hidden(spot, afps::sim::ResolveEyeHeight(owner.sim_)) && hidden(spot, 1.1);
      const double score = reach + (standing ? 0.0 : 3.0) +
                           std::max(0.0, 8.0 - Distance(spot, threat)) * 1.5;
      if (!cover.best || score < cover.best_score) {
        cover.best = spot;
        cover.best_score = score;
        cover.best_crouched = !standing;
      }
    }
  }

  void NoticePickups(const Scene &scene) {
    if (!goal_item || *goal_item >= scene.items.size()) {
      return;
    }
    const Item &item = scene.items[*goal_item];
    if (item.active) {
      return;
    }
    if (!item.is_health && Distance(position, item.position) < 2.0) {
      const auto *weapon = afps::weapons::ResolveWeaponSlot(owner.weapons_, item.weapon_slot);
      if (weapon && weapon->kind == afps::weapons::WeaponKind::kProjectile) {
        launcher_slot = item.weapon_slot;
      } else if (weapon) {
        primary_slot = item.weapon_slot;
      }
    }
    StopWalking();
  }

  void ChooseWeapon(const Scene &scene) {
    slot = primary_slot;
    if (launcher_slot < 0) {
      return;
    }
    if (scene.gun(id, launcher_slot).ammo <= 0) {
      launcher_slot = -1;
      return;
    }
    const Contact *target = Target();
    const double distance = target ? Distance(position, Believe(*target).position) : 0.0;
    if (distance > 8.0 && distance < 24.0) {
      slot = launcher_slot;
    }
  }

  // Legs

  struct Move {
    double x = 0.0;
    double y = 0.0;
  };

  Move FollowPath() {
    if (auto found = owner.planner_.Take(number)) {
      path = std::move(*found);
      path_index = 0;
      off_path = 0;
      if (path.empty()) {
        StopWalking();
      }
    }
    if (path_index >= path.size()) {
      return {};
    }
    while (path_index < path.size() && HasReached(path_index)) {
      ++path_index;
    }
    if (path_index >= path.size()) {
      StopWalking();
      return {};
    }
    // A fight, a blast or a fall can end somewhere the path does not start from.
    if (IsTurn(kDecidePeriod) && goal) {
      const bool clear = Distance(position, path[path_index]) < 1.0 ||
                         owner.grid_.IsClearWalk(position, path[path_index]) ||
                         (path_index > 0 && IsOnSegment(path[path_index - 1], path[path_index]));
      off_path = clear ? 0 : off_path + 1;
      if (off_path >= 3) {
        const auto item = goal_item;
        WalkTo(*goal);
        goal_item = item;
        return {};
      }
    }
    return Steer(Toward(path[path_index]));
  }

  // Pushes against sideways drift. Without it a running player circles a point instead of reaching
  // it, because turning at full speed takes a metre.
  Move Steer(const Move &want) const {
    constexpr double kCorrection = 2.0;
    const double speed = std::max(owner.sim_.move_speed, std::hypot(velocity.x, velocity.y));
    const double x = want.x * speed + (want.x * speed - velocity.x) * kCorrection;
    const double y = want.y * speed + (want.y * speed - velocity.y) * kCorrection;
    const double size = std::hypot(x, y);
    return size < 1e-6 ? want : Move{x / size, y / size};
  }

  // Corners are cut only where there is room to.
  bool HasReached(size_t index) const {
    const double distance = Distance(position, path[index]);
    return distance < kReachedExactlyMeters ||
           (distance < kReachedMeters &&
            (index + 1 == path.size() || owner.grid_.IsClearWalk(position, path[index + 1])));
  }

  bool NearsTightCorner() const {
    return path_index + 1 < path.size() && Distance(position, path[path_index]) < 1.5 &&
           !owner.grid_.IsClearWalk(position, path[path_index + 1]);
  }

  bool IsOnSegment(const Point &from, const Point &to) const {
    const double length = Distance(from, to);
    if (length < 1e-6) {
      return Distance(position, to) < 0.7;
    }
    const double t = std::clamp(((position.x - from.x) * (to.x - from.x) +
                                 (position.y - from.y) * (to.y - from.y)) /
                                    (length * length),
                                0.0, 1.0);
    return Distance(position, {from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t}) < 0.7;
  }

  Move Toward(const Point &to) const {
    const double distance = Distance(position, to);
    return distance < 1e-6 ? Move{}
                           : Move{(to.x - position.x) / distance, (to.y - position.y) / distance};
  }

  Move Strafe(const Belief &enemy) {
    const Move ahead = Toward(enemy.position);
    const double distance = Distance(position, enemy.position);
    const double spread = std::max(0.3, Weapon().spread_deg);
    const double wanted = std::clamp(21.0 / spread, 5.0, 18.0) * (1.25 - 0.5 * skill.aggression);
    if (tick >= strafe_until) {
      strafe_until = tick + Ticks(Random(0.35, 1.1));
      strafe_side = Chance(0.65) ? -strafe_side : strafe_side;
      strafe_speed = Chance(0.35 - 0.3 * skill.aggression) ? 0.0 : 1.0;
      strafe_crouch = distance > 12.0 && Chance(0.15);
    }
    const double forward = distance > wanted * 1.3 ? 0.8 : (distance < wanted * 0.6 ? -0.8 : 0.0);
    const auto open = [&](const Move &move) {
      const double size = std::max(1e-6, std::hypot(move.x, move.y));
      return owner.grid_.IsOpen(position.x + move.x / size * 0.6, position.y + move.y / size * 0.6) &&
             owner.grid_.IsOpen(position.x + move.x / size * 1.2, position.y + move.y / size * 1.2);
    };
    const auto combine = [&](double side, double along) {
      return Move{ahead.x * along - ahead.y * side, ahead.y * along + ahead.x * side};
    };
    const double side = strafe_side * strafe_speed;
    if (open(combine(side, forward))) {
      return combine(side, forward);
    }
    if (open(combine(side, 0.0))) {
      return combine(side, 0.0);
    }
    strafe_side = -strafe_side; // against a wall: go the other way
    if (open(combine(-side, forward))) {
      return combine(-side, forward);
    }
    const Move straight = combine(0.0, forward == 0.0 ? -0.8 : forward);
    return open(straight) ? straight : Move{};
  }

  void WatchForStuck(bool wants_to_move) {
    if (!wants_to_move) {
      stuck_from = position;
      stuck_check_tick = tick;
      return;
    }
    if (tick - stuck_check_tick < Ticks(kStuckSeconds)) {
      return;
    }
    if (Distance(position, stuck_from) < kStuckMeters) {
      StopWalking();
      jump_tick = tick;
      strafe_side = -strafe_side;
      if (mode != Mode::Fight) {
        mode = Mode::Roam;
      }
    }
    stuck_from = position;
    stuck_check_tick = tick;
  }

  // Eyes and hands

  void Turn(double want_yaw, double want_pitch, double max_rate) {
    const double dt = 1.0 / owner.tick_rate_;
    const auto drive = [&](double &rate, double off) {
      const double wanted = std::clamp(off * kTurnGain, -max_rate, max_rate);
      rate = Approach(rate, wanted, kTurnAcceleration * dt);
      return rate * dt;
    };
    yaw = afps::sim::WrapAngle(yaw + drive(yaw_rate, afps::sim::WrapAngle(want_yaw - yaw)));
    pitch = std::clamp(pitch + drive(pitch_rate, want_pitch - pitch), -kMaxPitch, kMaxPitch);
  }

  void UpdateAimError() {
    const double dt = 1.0 / owner.tick_rate_;
    // The hand wanders around the settled error, changing its mind a few times per second.
    constexpr double kDriftSeconds = 0.35;
    const double keep = std::exp(-dt / kDriftSeconds);
    const double kick = skill.aim_error_floor * std::sqrt((1.0 - keep * keep) * 3.0);
    drift_yaw = drift_yaw * keep + kick * Random(-1.0, 1.0);
    drift_pitch = drift_pitch * keep + 0.6 * kick * Random(-1.0, 1.0);
    const double settle = 1.0 - std::exp(-dt / skill.aim_settle_seconds);
    error_yaw += (drift_yaw - error_yaw) * settle;
    error_pitch += (drift_pitch - error_pitch) * settle;
    const double recover = std::exp(-kRecoilRecovery * dt);
    recoil_yaw *= recover;
    recoil_pitch *= recover;
  }

  Command Act(const Fighter &self, const Scene &scene) {
    UpdateAimError();
    if (IsTurn(kDecidePeriod)) {
      Decide(scene, scene.gun(id, slot));
      ChooseWeapon(scene);
    }
    SearchCover();
    NoticePickups(scene);
    const Gun gun = scene.gun(id, slot);

    Command command;
    command.id = id;
    InputCmd &input = command.input;
    input.input_seq = ++input_seq;
    input.weapon_slot = slot;

    const Contact *target = Target();
    const double eye_z =
        self.state.z + afps::sim::ResolveEyeHeight(owner.sim_, self.state.crouched);
    Move move;
    bool sprint = false;
    std::optional<std::pair<double, double>> aim; // yaw and pitch the bot believes are right
    double aim_distance = 0.0;
    if (target && mode != Mode::Hunt && mode != Mode::Roam) {
      const Belief enemy = Believe(*target);
      Point spot{enemy.position.x + enemy.aim.x, enemy.position.y + enemy.aim.y};
      double z = enemy.aim.z;
      aim_distance = Distance(position, spot);
      if (Weapon().kind == afps::weapons::WeaponKind::kProjectile) {
        const double flight = aim_distance / std::max(1.0, Weapon().projectile_speed);
        spot = {enemy.position.x + enemy.vel_x * flight, enemy.position.y + enemy.vel_y * flight};
        z = enemy.feet_z + 0.3;
        aim_distance = Distance(position, spot);
      }
      aim = {YawTo(position, spot), std::atan2(eye_z - z, std::max(0.1, aim_distance))};
    }

    switch (mode) {
    case Mode::Fight:
      if (target) {
        move = Strafe(Believe(*target));
        input.crouch = strafe_crouch;
      }
      break;
    case Mode::Roam:
    case Mode::Hunt:
      move = FollowPath();
      sprint = !NearsTightCorner();
      break;
    case Mode::Cover:
      move = FollowPath();
      sprint = (!target || !target->visible) && !NearsTightCorner();
      input.crouch = !goal && cover_crouch;
      break;
    }
    const double size = std::hypot(move.x, move.y);
    const bool moving = size > 0.0;
    if (size > 1.0) {
      move = {move.x / size, move.y / size};
    }
    WatchForStuck(moving);

    if (aim) {
      Turn(aim->first + error_yaw - recoil_yaw * skill.recoil_control,
           aim->second + error_pitch - recoil_pitch * skill.recoil_control, kMaxTurnRate);
    } else {
      Turn(RestingYaw(move, moving), 0.03, kCalmTurnRate);
    }

    input.ads = aim && target->visible && aim_distance > 10.0;
    // People only sprint forwards.
    const double heading = std::atan2(move.x, -move.y);
    input.sprint = sprint && moving && !input.ads &&
                   std::abs(afps::sim::WrapAngle(heading - yaw)) < 0.8;
    input.move_x = move.x;
    input.move_y = move.y;
    if (tick == jump_tick) {
      input.jump = true;
    }
    if (tick == dash_tick && moving) {
      input.dash = true;
    }

    const auto view = afps::sim::SanitizeViewAngles(yaw + recoil_yaw, pitch + recoil_pitch);
    input.view_yaw = view.yaw;
    input.view_pitch = view.pitch;

    if (aim && target->visible && scene.can_fire) {
      PullTrigger(self, gun, *aim, aim_distance, eye_z, command);
    } else if (WantsToReload(gun)) {
      input.reload = true;
      reload_pressed_tick = tick;
    }
    return command;
  }

  double RestingYaw(const Move &move, bool moving) {
    if (mode == Mode::Hunt || mode == Mode::Cover) {
      return YawTo(position, threat);
    }
    if (tick >= glance_until) {
      glance_until = tick + Ticks(Random(0.7, 2.0));
      glance = Chance(0.6) ? 0.0 : Random(-1.1, 1.1);
      resting_yaw = yaw + 1.3 * glance;
    }
    return moving ? std::atan2(move.x, -move.y) + glance : resting_yaw;
  }

  bool WantsToReload(const Gun &gun) const {
    const bool calm = mode == Mode::Cover || tick - last_fight_tick > Ticks(1.0);
    return calm && !gun.reloading && gun.max_ammo > 0 && gun.ammo * 10 < gun.max_ammo * 6 &&
           tick - reload_pressed_tick > Ticks(0.5);
  }

  void PullTrigger(const Fighter &self, const Gun &gun, const std::pair<double, double> &aim,
                   double distance, double eye_z, Command &command) {
    const auto &weapon = Weapon();
    if (!gun.ready || gun.ammo <= 0 || tick < next_shot_tick) {
      return;
    }
    if (weapon.kind == afps::weapons::WeaponKind::kHitscan && distance > weapon.range) {
      return;
    }
    // On target as far as the bot can tell: it does not know its own error.
    const double off_yaw =
        afps::sim::WrapAngle(command.input.view_yaw - aim.first - error_yaw) * std::cos(aim.second);
    const double off_pitch = command.input.view_pitch - aim.second - error_pitch;
    const double tolerance = std::clamp(std::atan2(0.45, distance), 0.02, 0.2);
    if (std::hypot(off_yaw, off_pitch) > tolerance) {
      return;
    }
    if (weapon.fire_mode == afps::weapons::FireMode::kFullAuto) {
      if (burst_left <= 0) {
        const double nearness = std::clamp(1.0 - distance / 30.0, 0.0, 1.0);
        burst_left = static_cast<int>(
            std::lround(Random(3.0, 6.0) + 10.0 * nearness * (0.4 + 0.6 * skill.aggression)));
      }
      if (--burst_left == 0) {
        next_shot_tick = tick + Ticks(Random(0.18, 0.5) * (1.4 - 0.7 * skill.aggression));
      }
    } else {
      // A finger is slower than the gun.
      next_shot_tick = tick + Ticks(weapon.cooldown_seconds + Random(0.03, 0.18));
    }

    command.input.fire = true;
    FireWeaponRequest shot;
    shot.client_shot_seq = ++shot_seq;
    shot.weapon_id = weapon.id;
    shot.weapon_slot = slot;
    // The eye by the end of this tick.
    shot.origin_x = self.state.x + self.state.vel_x / owner.tick_rate_;
    shot.origin_y = self.state.y + self.state.vel_y / owner.tick_rate_;
    shot.origin_z = eye_z;
    const auto direction =
        afps::sim::ViewDirection({command.input.view_yaw, command.input.view_pitch});
    shot.dir_x = direction.x;
    shot.dir_y = direction.y;
    shot.dir_z = direction.z;
    shot.input_seq = command.input.input_seq;
    command.fire = shot;

    const double kick = RecoilKick(weapon, command.input.ads);
    recoil_pitch = std::max(recoil_pitch - kick, -kMaxRecoil);
    recoil_yaw = std::clamp(recoil_yaw + kick * 0.35 * (shot_seq % 2 == 0 ? 1.0 : -1.0),
                            -kMaxRecoil, kMaxRecoil);
  }

  Command Think(const Fighter &self, const Scene &scene) {
    tick = scene.tick;
    const Point now{self.state.x, self.state.y};
    // A spawn or a match reset. Nothing known before it holds any more.
    if (self.alive && (!alive || Distance(now, position) > kTeleportMeters)) {
      position = now;
      StartLife(self);
    }
    alive = self.alive;
    position = now;
    velocity = {self.state.vel_x, self.state.vel_y};
    if (!alive) {
      StopWalking();
      target_id.clear();
      Command command;
      command.id = id;
      command.input.input_seq = ++input_seq;
      command.input.weapon_slot = slot;
      command.input.view_yaw = afps::sim::WrapAngle(yaw);
      command.input.view_pitch = pitch;
      return command;
    }
    Look(self, scene);
    Hear(self, scene);
    return Act(self, scene);
  }
};

Bots::Bots(const Config &config, const afps::sim::CollisionWorld &world,
           const afps::sim::SimConfig &sim, const afps::spawn::WalkableArea &area,
           const afps::weapons::WeaponConfig &weapons, int tick_rate)
    : config_(config), world_(world), sim_(sim), weapons_(weapons),
      tick_rate_(std::max(1, tick_rate)),
      rng_(config.seed != 0 ? config.seed : std::random_device{}()),
      grid_(config.fill > 0 ? NavGrid(world, sim, area) : NavGrid()), planner_(grid_) {
  config_.fill = std::clamp(config_.fill, 0, kMaxPlayers);
  if (grid_.empty() || !afps::weapons::ResolveWeaponSlot(weapons_, 0)) {
    config_.fill = 0; // nowhere to walk or nothing to shoot with
  }
  if (config_.characters.empty()) {
    config_.characters = {"default"};
  }
  // What a bot may start its life with. More entries make a weapon more common. No launchers and no
  // bolt sniper: one lucky shot from a bot is no fun.
  for (const char *weapon_id : {"AR_556", "AR_556", "SMG_9MM", "SMG_9MM", "CARBINE_762",
                                "CARBINE_762", "DMR_762", "LMG_556", "SHOTGUN_PUMP",
                                "ENERGY_RIFLE"}) {
    for (size_t i = 0; i < weapons_.slots.size(); ++i) {
      if (weapons_.slots[i] == weapon_id) {
        primary_slots_.push_back(static_cast<int>(i));
      }
    }
  }
}

Bots::~Bots() = default;

const Bot *Bots::Find(const std::string &id) const {
  const auto iter =
      std::find_if(bots_.begin(), bots_.end(), [&](const Bot &bot) { return bot.id == id; });
  return iter == bots_.end() ? nullptr : &*iter;
}

std::string Bots::TargetOf(const std::string &id) const {
  for (const auto &brain : brains_) {
    if (brain->id == id) {
      const auto *target = brain->Target();
      return target && target->visible ? brain->target_id : std::string{};
    }
  }
  return {};
}

void Bots::Add() {
  Bot bot;
  bot.number = next_number_++;
  bot.id = kIdPrefix + std::to_string(bot.number);
  size_t pick = rng_() % kNames.size();
  const auto taken = [&](const std::string &name) {
    return std::any_of(bots_.begin(), bots_.end(),
                       [&](const Bot &other) { return other.name == name; });
  };
  // People's names cannot contain brackets, so nobody can pass for a bot.
  do {
    pick = (pick + 1) % kNames.size();
    bot.name = std::string(kNames[pick]) + " (bot)";
  } while (taken(bot.name));
  bot.character = config_.characters[rng_() % config_.characters.size()];
  bots_.push_back(bot);
  brains_.push_back(std::make_unique<Brain>(*this, bot, rng_()));
}

void Bots::Fill(int tick, int people, const std::function<Score(const std::string &id)> &score) {
  if (people > 0) {
    last_person_tick_ = tick;
  }
  const bool deserted = !config_.play_alone && people <= 0;
  size_t wanted = static_cast<size_t>(std::max(0, config_.fill - std::max(0, people)));
  if (deserted) {
    wanted = tick - last_person_tick_ < kLingerSeconds * tick_rate_ ? bots_.size() : 0;
  }
  while (bots_.size() > wanted) {
    size_t worst = 0;
    Score worst_score;
    for (size_t i = 0; i < bots_.size(); ++i) {
      const Score own = score(bots_[i].id);
      if (i == 0 || own.kills < worst_score.kills ||
          (own.kills == worst_score.kills && own.deaths >= worst_score.deaths)) {
        worst = i;
        worst_score = own;
      }
    }
    planner_.Cancel(bots_[worst].number);
    bots_.erase(bots_.begin() + static_cast<std::ptrdiff_t>(worst));
    brains_.erase(brains_.begin() + static_cast<std::ptrdiff_t>(worst));
  }
  if (bots_.size() >= wanted) {
    full_tick_ = tick;
  } else if (bots_.empty() || tick - full_tick_ >= kRefillSeconds * tick_rate_) {
    while (bots_.size() < wanted) {
      Add();
    }
  }
}

std::vector<Command> Bots::Think(const Scene &scene) {
  std::vector<Command> commands;
  commands.reserve(brains_.size());
  planner_.Step(brains_.empty() ? 0 : kPathStepsPerTick);
  for (const auto &brain : brains_) {
    const auto self =
        std::find_if(scene.fighters.begin(), scene.fighters.end(),
                     [&](const Fighter &fighter) { return fighter.id == brain->id; });
    if (self != scene.fighters.end()) {
      commands.push_back(brain->Think(*self, scene));
    }
  }
  return commands;
}

} // namespace afps::bots
