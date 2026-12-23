# Gameplay Features

This document lists implemented gameplay features in AFPS as of the current codebase.

## Controls

These are the defaults. Every key except `Escape` can be changed in settings.

- Movement:
  - Forward/back/strafe: `WASD` (also arrow keys)
  - Jump: `Space`
  - Sprint: `Shift`
  - Crouch: `C`
- Abilities:
  - Dash: `E`
  - Grapple: `Q`
  - Shield: `F`
  - Shockwave: `V`
- Combat:
  - Fire: left mouse
  - ADS: right mouse
  - Reload: `R`
  - Weapons 1 to 14: `1` to `9`, `0`, `-`, `=`, `[`, `]`
  - Cycle weapon: mouse wheel
- UI:
  - Scoreboard (hold): `P`
  - Nameplates toggle: `N`
  - Settings toggle: `Escape`
  - Skip kill cam: `X`
  - Debug overlay toggle + player coordinate log: `` ` `` (Backquote)

Sources: `client/src/input/actions.ts`, `client/src/input/sampler.ts`, `client/src/ui/settings.ts`, `client/src/main.ts`

## Movement and Stance

- Walk/sprint/jump movement is deterministic and server authoritative.
- Crouch reduces collision height and movement speed.
- If there is not enough headroom to stand, crouch is forced until space is clear.
- While the debug overlay is open, local input is forced into crouch for testing.

Key defaults from sim config:

- `moveSpeed`: `5`
- `sprintMultiplier`: `1.5`
- `crouchSpeedMultiplier`: `0.55`
- `jumpVelocity`: `7.5`
- `playerHeight`: `1.7`
- `crouchHeight`: `1.05`

Sources: `shared/sim/sim.h`, `client/src/sim/config.ts`, `client/src/main.ts`

## Abilities

### Dash

- Applies an impulse in movement direction (or current velocity direction if no input vector).
- Uses cooldown gating before dash can trigger again.
- Shown in HUD ability cooldown row.

Defaults:

- `dashImpulse`: `12`
- `dashCooldown`: `0.5s`

Sources: `shared/sim/sim.h`, `client/src/ui/hud.ts`, `client/src/sim/config.ts`

### Grapple

- Fires a ray from eye position in view direction.
- Attaches only when the ray hits valid world geometry within max range.
- While active, applies rope-like pull when stretched beyond rope length + slack.
- Releases on input release, line-of-sight break, excessive distance, or invalid anchor.
- Uses cooldown on release.

Defaults:

- `grappleMaxDistance`: `20`
- `grapplePullStrength`: `25`
- `grappleDamping`: `4`
- `grappleCooldown`: `1s`
- `grappleRopeSlack`: `0.5`

Sources: `shared/sim/sim.h`, `client/src/sim/config.ts`

### Shield

- Press to activate when off cooldown; shield has active duration.
- Releasing shield early ends it and applies cooldown.
- Incoming damage reduction applies only when shield is active and facing check passes.
- Shield status and cooldown are shown in HUD.

Defaults:

- `shieldDuration`: `2s`
- `shieldCooldown`: `5s`
- `shieldDamageMultiplier`: `0.4`

Sources: `shared/sim/sim.h`, `server/src/combat.cpp`, `server/src/tick.cpp`, `client/src/ui/hud.ts`, `client/src/sim/config.ts`

### Shockwave

- Edge-triggered ability (activates on press transition, not continuous hold).
- Emits radial impulse and optional radial damage from the player origin.
- Server resolves affected players and damage, then applies authoritative outcomes.
- Uses cooldown and is shown in HUD.

Defaults:

- `shockwaveRadius`: `6`
- `shockwaveImpulse`: `10`
- `shockwaveCooldown`: `6s`
- `shockwaveDamage`: `10`

Sources: `shared/sim/sim.h`, `server/src/tick.cpp`, `client/src/ui/hud.ts`, `client/src/sim/config.ts`

## Combat and Weapons

- Server-authoritative combat with lag-compensated hitscan and server-simulated projectiles.
- Hitscan uses dual-trace corner handling on server (eye intent + muzzle obstruction + near-muzzle grace retrace) to reduce false close-corner world blocks.
- Weapon fire emits FX events used by clients for muzzle flash, tracer, impacts, decals, and casing ejection.
- Shots from two different weapons are at least `0.1s` apart. A shot fired sooner after a switch is delayed until then, not lost. Firing one weapon is unaffected.
- A reload starts with the reload key, or by itself when the magazine runs empty. It cannot be started twice, does nothing with a full magazine, and blocks firing that weapon until it ends.
- Changing the loadout fills the magazine to its new size only before the first shot after spawning. Later, the larger magazine applies from the next reload.
- ADS changes local input sensitivity and affects weapon behavior/pose.
- Projectile explosions support large grenade impact visuals.
- Walls block explosion damage. A player takes damage if their feet, center, or eyes are exposed to the blast.
- If the local player is directly hit by grenade impact, a full-screen explosion overlay is shown locally.

Sources: `server/src/tick.cpp`, `client/src/main.ts`, `client/src/app.ts`, `docs/WEAPONS_V2.md`

## Health, Kills, Death, Respawn

- Players have health and can be killed.
- Kills/deaths are tracked in server combat state.
- Dead players respawn after a timer (3 seconds).
- Server snapshots include health and kills for client HUD/scoreboard display.

Sources: `server/src/combat.cpp`, `server/src/tick.cpp`, `client/src/ui/hud.ts`, `client/src/ui/scoreboard.ts`

## Combat Feedback

- Taking damage shows a red mark on the side it came from, in steps of 45 degrees. It turns with the view and fades in 1.2 seconds. Damage reduced by a shield shows a blue mark and a ringing sound instead.
- At 30 health or less the screen edge darkens red and a heartbeat plays once. It can play again after health has been above 45.
- A kill has its own two-note sound and a larger marker that stays for 0.45 seconds. A hit on a shield has a blue marker.
- Other players' footsteps come from their feet as they touch the ground: a walk carries 18 m, a sprint 28 m and a crouch walk 6 m. At most 8 play at once, and a step is dropped when 4 louder ones are playing.
- Near misses are heard from the side the shot passes, towards the shooter.
- Grapple ropes, dashes and shockwaves are visible to everyone. The shockwave bubble grows to the real blast radius.
- The kill cam replays ropes, dashes, shockwaves and footsteps. It does not replay damage marks, hurt sounds, the low-health warning or hit and kill confirmations.

Sources: `client/src/ui/damage_feedback.ts`, `client/src/audio/footsteps.ts`, `client/src/audio/near_miss.ts`, `client/src/audio/feedback_sfx.ts`, `client/src/players/ability_fx.ts`, `server/src/damage_direction.h`

## Kill Cam

- 0.5 seconds after a death, the client replays about the last 2 seconds before the kill, and 0.5 seconds after it, through the killer's eyes. It ends at the respawn, which keeps its normal 3 second timing.
- The victim and other players are shown as avatars. The killer's avatar is hidden and their weapon, shots and projectiles are replayed. The killer's name and weapon are on screen.
- `X` skips it. The `Kill cam` setting (Gameplay tab, on by default) turns it off.
- The replay is built only from snapshots and effect events the client already received (a rolling 5 second history). It is frozen 0.5 seconds after the kill, so it never shows where the killer went next.
- The match carries on underneath: snapshots, kill feed, scoreboard and pickups keep updating. Live world sounds, hit markers and effects are held back until the replay ends.
- The plain death view is kept for suicides, kills with no killer in the recent history, kills whose event arrives too late, and when the setting is off.

Sources: `client/src/killcam/*`, `client/src/app.ts` (`setViewOverride`), `client/src/main.ts`

## Spawning

- The server picks spawns for joins and respawns in `server/src/spawn_points.cpp`.
- Only places that can be walked to count, with a little room to spare.
- A random sample is scored by distance to living enemies, whether any of them could see the spot, and how close and recent the last deaths were. One of the best few is then drawn at random, so spawns are safe but not predictable.
- If every spot is in someone's sight, the least bad one is used.

Sources: `server/src/tick.cpp`

## Bots

- While anyone is connected, bots fill the game up to `--bots` players (default 4, 0 turns them off). A lone player gets three opponents at once and a real match; from four people on there are none.
- When someone joins, the bot with the fewest kills leaves and its score goes with it. A seat that a person leaves is filled again after 5 s. Once nobody is connected the bots play on for 15 s, so that a dropped player finds their match again, and then leave: an empty server simulates nobody.
- They are players without a connection. Each tick a bot turns what it perceives into an `InputCmd` and, when it shoots, a `FireWeaponRequest`, and the tick loop treats both like a client's. Damage, speed, spread, ammo, reloads, scoring and spawns are the same as for people.
- They notice enemies only within a 104° view with a clear line to part of the body, or by gunfire within 25 m (10 m suppressed) or being hit, and act on it after a reaction delay. They stop knowing where someone is once out of sight.
- Their aim turns at a limited rate, trails moving targets, starts off target and settles, and gets the same recoil as a client's view.
- Otherwise they roam, fetch health and weapons, strafe, chase, take cover when hurt or reloading, and reload when it is quiet.
- Names end in `(bot)`, which people's names cannot. IDs start with `bot:`, which connection IDs cannot.

`--bot-difficulty` changes reaction, accuracy and aggression only. Measured in 20 three-minute games of four bots each:

| | easy | normal | hard |
|---|---|---|---|
| Hit rate | 25% | 38% | 49% |
| Enemy in view to noticed, median (fastest) | 1.1 s (0.55) | 0.7 s (0.35) | 0.5 s (0.20) |
| Enemy in view to first shot, median | 1.3 s | 0.95 s | 0.7 s |
| First shot to kill, median | 3.2 s | 1.9 s | 1.6 s |

One path search runs at a time, a bounded number of steps per tick, and bots take turns looking around. With one person connected, a tick took a median of 0.04 ms of CPU without bots, 0.07 ms with 3, 0.13 ms with 7 and 0.24 ms with 15 (longest 2.2 ms, optimised build), out of 16.7 ms. Repeat the measurements, tick cost included, with `afps_server_tests --no-skip -tc="Bot report*"`.

Sources: `server/src/bots.cpp`, `server/src/bot_nav.cpp`, `server/src/tick_bots.cpp`

## World, Map, and Collision

- Deterministic map generation from a seed for both server and client.
- Buildings use per-model collider profiles.
- Multi-part collider profiles are supported for composite assets.
- Collider orientation is adjusted by building/door orientation.
- Building colliders are solid to prevent entering houses.

Sources: `server/src/map_world.cpp`, `client/src/environment/procedural_map.ts`, `client/src/environment/retro_urban_map.ts`, `docs/ENGINE_STACK.md`

## Pickups

- Two pickup kinds:
  - Health pickups (restore health)
  - Weapon pickups (slot-based weapon/ammo interaction)
- Pickup state is server authoritative.
- Pickup spawn and take events are replicated to clients for rendering.
- Pickups respawn after configured tick-based timers.

Sources: `server/src/map_world.cpp`, `server/src/tick.cpp`, `client/src/pickups/manager.ts`

## Multiplayer UI

- HUD includes:
  - Top-left health bar
  - Health/ammo values
  - Score (kills/deaths)
  - Weapon and weapon cooldown
  - Dash/shield/shockwave cooldowns
  - Hitmarker feedback
- Scoreboard:
  - Visible while `P` is held
  - Rows sorted by kills descending, then name
- Nameplates:
  - Small labels above remote players
  - Toggle with `N`
- Kill feed:
  - Names the killer, the victim and the weapon
- Settings:
  - Fixed-size, scrollable panel
  - Tabs for `Audio`, `Keyboard`, `Gameplay`, `Controls`, `Graphics` and `Loadout`: see `docs/SETTINGS_UI.md`

Sources: `client/src/ui/hud.ts`, `client/src/ui/scoreboard.ts`, `client/src/ui/settings.ts`, `client/src/players/remote_avatars.ts`, `client/src/style.css`

## Networking and Resilience

- Client-side prediction with server reconciliation.
- Snapshot interpolation and event queueing for smooth rendering.
- Reconnect flow:
  - Detects data channel/peer/ICE failure and stale server activity.
  - Pauses local control while reconnecting.
  - Shows reconnect notice centered on screen.
- World-hit decal-driving events are dual-path streamed:
  - Unreliable FX path for normal low-latency effects
  - Reliable path for consistency across clients

Sources: `client/src/main.ts`, `client/src/net/*`, `server/src/tick.cpp`, `docs/reliable_decal_streaming.md`

## Visual Effects Notes

- Bullet hole graphics on surfaces are decals.
- Decals are spawned for world hits and projected to static map geometry when possible.
- Sky decals fade out after a configured TTL (`3s` safeguard path).
- Duplicate FX events are deduplicated client-side to prevent double decals/impacts.

Sources: `client/src/main.ts`, `client/src/app.ts`, `docs/WEAPONS_V2.md`, `docs/reliable_decal_streaming.md`

## Current Non-Features

- Death-triggered weapon drops are not implemented at this time.

Source: `server/src/tick.cpp` (pickup and death flow), `server/src/map_world.cpp`
