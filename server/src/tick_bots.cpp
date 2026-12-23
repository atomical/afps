// How the tick loop looks after bots: who they are, what they are told and what they decided. From
// there on they are players like any other.
#include "tick.h"

#ifdef AFPS_ENABLE_WEBRTC
#include "protocol.h"

#include <algorithm>
#include <unordered_map>
#include <utility>

namespace {
constexpr uint32_t kLoadoutSuppressor = 1u << 0;
} // namespace

std::vector<std::string> TickLoop::AddBots(const std::vector<std::string> &connection_ids) {
  bots_->Fill(server_tick_, static_cast<int>(connection_ids.size()), [this](const std::string &id) {
    const auto combat = combat_states_.find(id);
    return combat == combat_states_.end()
               ? afps::bots::Score{}
               : afps::bots::Score{combat->second.kills, combat->second.deaths};
  });
  std::vector<std::string> everyone = connection_ids;
  for (const auto &bot : bots_->bots()) {
    everyone.push_back(bot.id);
  }
  return everyone;
}

PlayerIdentity TickLoop::IdentityOf(const std::string &id) const {
  // Without a nonce, so that nobody can pick up a bot's score by claiming to be it.
  const auto *bot = bots_->Find(id);
  return bot ? PlayerIdentity{bot->name, {}, {}} : store_.Identity(id);
}

void TickLoop::SendBotProfiles(const std::vector<std::string> &connection_ids) {
  std::unordered_map<std::string, int> sent;
  for (const auto &connection_id : connection_ids) {
    const auto before = bot_profiles_sent_.find(connection_id);
    int newest = before == bot_profiles_sent_.end() ? 0 : before->second;
    for (const auto &bot : bots_->bots()) {
      if (bot.number <= newest) {
        continue;
      }
      if (!store_.SendReliable(connection_id,
                               BuildPlayerProfile({bot.id, bot.name, bot.character},
                                                  store_.NextServerMessageSeq(connection_id),
                                                  store_.LastClientMessageSeq(connection_id)))) {
        break; // try again next tick
      }
      newest = bot.number;
    }
    sent[connection_id] = newest;
  }
  bot_profiles_sent_.swap(sent);
}

void TickLoop::ThinkBots(std::vector<InputBatch> &inputs) {
  if (bots_->bots().empty()) {
    heard_shots_.clear();
    return;
  }
  afps::bots::Scene scene;
  scene.tick = server_tick_;
  scene.can_fire = match_.CanFire();
  const auto loadout = [this](const std::string &id) {
    const auto iter = loadout_bits_.find(id);
    return iter == loadout_bits_.end() ? 0u : iter->second;
  };
  std::unordered_map<std::string, int> heard;
  for (const auto &[id, state] : players_) {
    const auto &combat = combat_states_[id];
    scene.fighters.push_back({id, state, combat.alive, combat.health});
    const int shot_seq = weapon_states_[id].shot_seq;
    const auto before = heard_shots_.find(id);
    if (before != heard_shots_.end() && shot_seq > before->second) {
      scene.gunshots.push_back({id, {state.x, state.y}, (loadout(id) & kLoadoutSuppressor) != 0});
    }
    heard[id] = shot_seq;
  }
  heard_shots_.swap(heard);
  // The map's order would differ from run to run.
  const auto by_id = [](const auto &id_of) {
    return [id_of](const auto &a, const auto &b) { return id_of(a) < id_of(b); };
  };
  std::sort(scene.fighters.begin(), scene.fighters.end(),
            by_id([](const auto &fighter) { return fighter.id; }));
  std::sort(scene.gunshots.begin(), scene.gunshots.end(),
            by_id([](const auto &shot) { return shot.shooter_id; }));
  for (const auto &pickup : pickups_) {
    const auto &item = pickup.definition;
    scene.items.push_back({{item.position.x, item.position.y},
                           item.kind == afps::world::PickupKind::Health,
                           item.weapon_slot,
                           pickup.active});
  }
  scene.gun = [&](const std::string &id, int slot) {
    afps::bots::Gun gun;
    const auto state = weapon_states_.find(id);
    const auto *weapon = afps::weapons::ResolveWeaponSlot(weapon_config_, slot);
    if (!weapon || slot < 0 || state == weapon_states_.end() ||
        static_cast<size_t>(slot) >= state->second.slots.size()) {
      return gun;
    }
    const auto &slot_state = state->second.slots[static_cast<size_t>(slot)];
    gun.ammo = slot_state.ammo_in_mag;
    gun.max_ammo = weapon->max_ammo_in_mag;
    gun.reloading = slot_state.reload_timer > 0.0;
    gun.ready = !gun.reloading && slot_state.cooldown <= 1e-9 && slot_state.overheat_timer <= 0.0;
    return gun;
  };

  for (auto &command : bots_->Think(scene)) {
    inputs.push_back({command.id, {command.input}});
    if (command.fire) {
      bot_fires_.push_back({command.id, {std::move(*command.fire)}});
    }
  }
}
#endif
