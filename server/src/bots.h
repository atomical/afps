#pragma once

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <random>
#include <string>
#include <vector>

#include "bot_nav.h"
#include "protocol.h"
#include "sim/sim.h"
#include "spawn_points.h"
#include "weapons/weapon_defs.h"

// Computer players. A bot only decides what a person would: once per tick it turns what it can see
// and hear into an InputCmd and, when it pulls the trigger, a FireWeaponRequest. The tick loop then
// treats those exactly like the ones that arrive from clients.
namespace afps::bots {

enum class Difficulty { Easy, Normal, Hard };

// "easy", "normal" or "hard".
std::optional<Difficulty> ParseDifficulty(const std::string &name);

constexpr int kMaxPlayers = 32;

struct Config {
  // Bots join until this many people and bots play together, and leave as people join. 0 = no bots.
  int fill = 0;
  Difficulty difficulty = Difficulty::Normal;
  std::vector<std::string> characters; // "default" when empty
  uint32_t seed = 0;                   // 0 picks one at random
  bool play_alone = false;             // for tests: play even though nobody is connected
};

// What sets the difficulties apart. Everything else is the same for all of them.
struct Skill {
  // Seconds from seeing or hearing something to acting on it.
  double reaction_min = 0.0;
  double reaction_max = 0.0;
  double aim_error_start = 0.0; // radians off when a target is first aimed at
  double aim_error_floor = 0.0; // and what is left once the aim has settled
  double aim_settle_seconds = 0.0;
  double tracking_delay = 0.0; // seconds the aim trails behind a moving target
  double recoil_control = 0.0; // share of the recoil that is pulled back down
  double aggression = 0.0;     // 0 to 1: presses the attack, chases and shoots in longer bursts
};
const Skill &SkillFor(Difficulty difficulty);

struct Bot {
  int number = 0; // counts up and is never reused
  std::string id;
  std::string name;
  std::string character;
};

// Connection IDs are hexadecimal, so none of them can start like this.
constexpr const char *kIdPrefix = "bot:";

struct Fighter {
  std::string id;
  afps::sim::PlayerState state;
  bool alive = false;
  double health = 0.0;
};

struct Item {
  Point position;
  bool is_health = false;
  int weapon_slot = 0;
  bool active = false; // clients are told this too
};

struct Gunshot {
  std::string shooter_id;
  Point position;
  bool suppressed = false;
};

struct Gun {
  int ammo = 0;
  int max_ammo = 0;
  bool ready = false; // not cooling down, reloading or overheated
  bool reloading = false;
};

// Everything that is going on. Bots pick from it only what they could know.
struct Scene {
  int tick = 0;
  bool can_fire = true;
  std::vector<Fighter> fighters;
  std::vector<Item> items; // always in the same order
  std::vector<Gunshot> gunshots;
  std::function<Gun(const std::string &id, int slot)> gun;
};

struct Command {
  std::string id;
  InputCmd input;
  std::optional<FireWeaponRequest> fire;
};

struct Score {
  int kills = 0;
  int deaths = 0;
};

// A part of the target that is in plain view of the observer, for aiming at. Ignores where the
// observer is looking.
std::optional<afps::sim::Vec3> FindVisiblePart(const afps::sim::CollisionWorld &world,
                                               const afps::sim::SimConfig &config,
                                               const afps::sim::PlayerState &observer,
                                               const afps::sim::PlayerState &target);

// Half the angle a bot sees at once, in radians. About what the default field of view shows.
constexpr double kHalfFieldOfView = 0.91;

class Bots {
public:
  // Keeps references to the world, sim config and weapons.
  Bots(const Config &config, const afps::sim::CollisionWorld &world,
       const afps::sim::SimConfig &sim, const afps::spawn::WalkableArea &area,
       const afps::weapons::WeaponConfig &weapons, int tick_rate);
  ~Bots();
  Bots(const Bots &) = delete;
  Bots &operator=(const Bots &) = delete;

  // Adds and removes bots for this many connected people. The bot doing worst leaves first.
  void Fill(int tick, int people, const std::function<Score(const std::string &id)> &score);
  const std::vector<Bot> &bots() const { return bots_; }
  const Bot *Find(const std::string &id) const;

  // One command for every bot that is among the fighters. Call once per tick.
  std::vector<Command> Think(const Scene &scene);

  // The enemy a bot sees and has reacted to, or empty. For tests.
  std::string TargetOf(const std::string &id) const;

private:
  struct Brain;

  void Add();

  Config config_;
  const afps::sim::CollisionWorld &world_;
  const afps::sim::SimConfig &sim_;
  const afps::weapons::WeaponConfig &weapons_;
  int tick_rate_ = 60;
  std::mt19937 rng_;
  NavGrid grid_;
  PathPlanner planner_;
  std::vector<int> primary_slots_;
  std::vector<Bot> bots_;
  std::vector<std::unique_ptr<Brain>> brains_; // same order as bots_
  int next_number_ = 1;
  int last_person_tick_ = 0;
  int full_tick_ = 0; // last tick no bot was missing
};

} // namespace afps::bots
