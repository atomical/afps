# Weapons System

This project uses a shared, data-driven weapon configuration that is loaded by both the server and the client from `shared/weapons/config.json`. The server is authoritative for firing cadence, ammo, and casing replication, while the client handles visuals and audio playback.

## Adding or Updating a Weapon

1. **Add a new entry** to `shared/weapons/config.json`:
   - Required fields: `id`, `displayName`, `maxAmmoInMag`, `cooldownSeconds`, `fireMode`, `ejectShellsWhileFiring`, `reloadSeconds`, `sfxProfile`, `casingEject`, `sounds`.
2. **Add the weapon to `slots`** if it should be selectable by players.
3. **Client viewmodel/worldmodel mapping**:
   - Add the new `id` to `WEAPON_MODELS_BY_ID` in `client/src/weapons/model_catalog.ts`, which maps it to a weapon model for both the first-person view and remote players.
   - A new model file also needs an entry in `HOLD_BY_FILE` (how characters hold it) and `HANDS_BY_FILE` (first-person hands, see below).
   - The default project models come from Kenney Blaster Kit under `client/public/assets/weapons/cc0/kenney_blaster_kit/`.
   - Remote avatars attach the worldmodel to the character `handBone` (from the character catalog) and apply `weaponOffset` as a local delta.
4. **SFX profile**:
   - Pick an existing `sfxProfile` from `client/src/weapons/sfx.ts` or add a new profile there.
5. **Run tests** to ensure validation passes.

## First-Person Hands

`client/src/environment/viewmodel_hands.ts` builds the player's hands and sleeves in code: one mesh with vertex colours, no asset. `loadWeaponViewmodel` puts it inside the gun model, so it moves with the gun, is outlined and disposed of with it, and shows in the kill cam. If the hands cannot be built, the gun is shown without them.

`HANDS_BY_FILE` in `model_catalog.ts` places them per model file, in the model's own units:

- `trigger` is the right hand. `support` is the left hand and may be left out, as on the small pistol.
- `at` is the middle of a handle (`wrap`) or the underside of a fore-end (`cradle`). The half widths, `halfDepth` and `height` are the size of the part being held. The hand itself has the same size on every gun.
- `tilt` leans the bottom of a handle back. `arm` points from the wrist to the elbow and has to lead out of the bottom of the view.

Some grips are below the view when held at the hip (`blaster-a`, `blaster-e`), so their support hand is placed where it shows. Aiming zooms the view, which pushes most hands further out of it.

Code that measures the gun, such as the muzzle search, must skip nodes for which `isViewmodelHands` is true. `client/tests/environment/viewmodel_hands.test.ts` fails if a configured weapon has no model entry, its hands are out of view at the hip, they come near the crosshair, or a sleeve ends inside the view. It cannot tell whether a grip looks right, so look at a new gun in the game too.

## Casing Replication

When a shot is accepted by the server:
- The server decrements ammo, applies gameplay effects (hitscan or projectile), and emits a `WeaponFiredEvent`.
- That event includes a deterministic casing spawn payload (position, rotation, velocity, angular velocity, and seed).
- Clients spawn a local casing instance from a pool using `client/src/weapons/casing_pool.ts` so every player sees the same ejection timing.

## Corner Handling (Hitscan)

Hitscan world blocking is resolved on the server using a dual-trace path:

1. Eye-origin intent trace picks the intended world distance.
2. Muzzle-origin obstruction trace validates whether the shot is truly blocked.
3. A near-muzzle grace retrace can ignore the first immediate collider hit once to reduce false corner self-blocking.

Details and constants: `docs/SHOOTING_AROUND_CORNERS.md`.

### Casing Model Asset

The casing pool uses Kenney Blaster Kit’s `bullet-foam.glb` model.

To keep the runtime client assets minimal, the file is copied from the source asset archive into `client/public/` by `tools/sync_weapon_assets.sh` (run automatically by `client`’s `predev`/`pretest`/`prebuild` npm scripts).

## Procedural SFX Generation

Audio is generated at runtime and cached:
- `client/src/weapons/sfx.ts` synthesizes fire, dry-fire, reload, equip, and casing impact sounds using deterministic parameters per weapon profile.
- `generateWeaponSfx()` registers buffers with the audio manager before gameplay begins.
- Fire/reload sounds are triggered by server-authoritative events (`WeaponFiredEvent`, `WeaponReloadEvent`) so nearby players hear them consistently.

## Debug Utilities

In dev builds you can inspect weapons in the console:

```
window.afpsDebug.listWeapons()
window.afpsDebug.printWeapons()
```

These helpers list the active weapon definitions and key tuning values.
