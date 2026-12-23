import { createFootsteps } from '../audio/footsteps';
import type { AudioManager } from '../audio/manager';
import type { CharacterCatalog } from '../characters/catalog';
import { resolveViewmodelScale } from '../environment/viewmodel_fov';
import { loadWeaponViewmodel } from '../environment/weapon_viewmodel';
import type { PlayerProfile, StateSnapshot } from '../net/protocol';
import { decodePitchQ, decodeYawQ } from '../net/quantization';
import {
  FIRST_PERSON_ROPE_HAND,
  createAbilityFx,
  offsetFromView,
  playAbility,
  type AbilityFx,
  type Rope
} from '../players/ability_fx';
import { createRemoteAvatarManager } from '../players/remote_avatars';
import { SIM_CONFIG, resolveEyeHeight } from '../sim/config';
import type { CameraLike, Object3DLike, SceneLike, ThreeLike, ViewOverride } from '../types';
import { WEAPON_DEFS } from '../weapons/config';
import { LOADOUT_BITS, hasLoadoutBit } from '../weapons/loadout';
import {
  projectilePosition,
  sampleOther,
  sampleTrack,
  type KillClip,
  type ReplayShot,
  type Vec3
} from './clip';
import { createReplayFx, type ReplayFx } from './replay_fx';

const PLAYER_FLAG_ADS = 1 << 0;
const PLAYER_FLAG_CROUCHED = 1 << 5;
const PLAYER_FLAG_GRAPPLING = 1 << 6;
const EYE_HEIGHT = resolveEyeHeight(SIM_CONFIG);
const CROUCH_EYE_HEIGHT = resolveEyeHeight(SIM_CONFIG, EYE_HEIGHT, true);
const CROUCH_BLEND_SPEED = 14;
const ADS_BLEND_SPEED = 8;
// Replayed effects older than this were skipped by a stalled frame and are not worth a burst of noise.
const MAX_FX_AGE_SECONDS = 0.25;
// Unused avatars wait far below the map, where the camera cannot see them.
const PARKED_HEIGHT = -1000;
const KILLER_MUZZLE = { right: 0.3, up: -0.22, forward: 0.9 };
const IMPACT_SIZE = 0.32;
const IMPACT_TTL = 0.12;
const EXPLOSION_SIZE = 3;
const EXPLOSION_TTL = 0.32;
const FLASH_SIZE = 0.34;
// The killer's flash is drawn at the gun in front of the camera, where full size would cover the target.
const KILLER_FLASH_SIZE = 0.2;

const toThree = (v: Vec3): Vec3 => ({ x: v.x, y: v.z, z: v.y });

/** View angles to a direction in three axes. Pitch is positive looking down. */
export const viewDirection = (yaw: number, pitch: number): Vec3 => ({
  x: Math.sin(yaw) * Math.cos(pitch),
  y: -Math.sin(pitch),
  z: -Math.cos(yaw) * Math.cos(pitch)
});

export interface ReplayStageOptions {
  three: ThreeLike;
  scene: SceneLike;
  camera: CameraLike;
  audio: Pick<AudioManager, 'playPositional'>;
  getBaseFov: () => number;
  resolveAdsFovMultiplier: (loadoutBits: number) => number;
  getFxSettings: () => { muzzleFlash: boolean; tracers: boolean };
  /** Live objects the replay must not show. */
  liveObjects: Object3DLike[];
}

export type ReplayStage = ReturnType<typeof createReplayStage>;

/** Owns every scene object a replay needs. Nothing here is in the scene unless a replay is running. */
export const createReplayStage = ({
  three,
  scene,
  camera,
  audio,
  getBaseFov,
  resolveAdsFovMultiplier,
  getFxSettings,
  liveObjects
}: ReplayStageOptions) => {
  const layer = new three.Object3D!() as SceneLike;
  const viewmodelMount = new three.Object3D!();
  const viewmodels = new Map<string, Object3DLike | null>();
  let fx: ReplayFx | null = null;
  let abilityFx: AbilityFx | null = null;
  let clip: KillClip | null = null;
  let lastTick = 0;
  let eyeHeight = EYE_HEIGHT;
  let adsBlend = 0;
  let viewmodelScale = 1;
  const view: ViewOverride = {
    position: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    fov: getBaseFov(),
    viewmodel: null,
    hidden: liveObjects
  };
  let renderedAtMs = 0;
  // The killer has no body here, so theirs are the only steps missing.
  const footsteps = createFootsteps({
    play: (key, position, options) => audio.playPositional(key, position, options),
    getListener: () => view.position
  });
  const avatars = createRemoteAvatarManager({
    three,
    scene: layer,
    onFootstep: (step) => footsteps.step(step, renderedAtMs)
  });

  const park = (snapshot: StateSnapshot, nowMs: number) => {
    avatars.upsertSnapshot({ ...snapshot, serverTick: 0, posZ: PARKED_HEIGHT, health: 100 }, nowMs);
  };

  const requestViewmodel = (weaponId: string) => {
    if (viewmodels.has(weaponId)) {
      return;
    }
    viewmodels.set(weaponId, null);
    void loadWeaponViewmodel({ scene, camera, weaponId, attach: false }).then((root) => {
      viewmodels.set(weaponId, root);
    });
  };

  const showViewmodel = (next: Object3DLike | null) => {
    if (view.viewmodel === next) {
      return;
    }
    if (view.viewmodel) {
      viewmodelMount.remove?.(view.viewmodel);
      camera.remove?.(viewmodelMount);
    }
    if (next) {
      viewmodelMount.add?.(next);
      camera.add?.(viewmodelMount);
    }
    view.viewmodel = next;
  };

  const eyeOf = (pose: StateSnapshot): Vec3 => ({
    x: pose.posX,
    y: pose.posZ + ((pose.playerFlags & PLAYER_FLAG_CROUCHED) !== 0 ? CROUCH_EYE_HEIGHT : EYE_HEIGHT),
    z: pose.posY
  });

  const killerMuzzle = (): Vec3 =>
    offsetFromView(view.position, view.yaw, view.pitch, {
      right: KILLER_MUZZLE.right * viewmodelScale,
      up: KILLER_MUZZLE.up * viewmodelScale,
      forward: KILLER_MUZZLE.forward
    });

  const drawRopes = (killer: StateSnapshot) => {
    const ropes: Rope[] = avatars.listRopes();
    if ((killer.playerFlags & PLAYER_FLAG_GRAPPLING) !== 0) {
      ropes.push({
        hand: offsetFromView(view.position, view.yaw, view.pitch, FIRST_PERSON_ROPE_HAND),
        anchor: toThree({
          x: (killer.grappleXQ ?? 0) * 0.01,
          y: (killer.grappleYQ ?? 0) * 0.01,
          z: (killer.grappleZQ ?? 0) * 0.01
        })
      });
    }
    abilityFx?.setRopes(ropes);
  };

  const playShot = (current: KillClip, shot: ReplayShot) => {
    const weapon = WEAPON_DEFS[shot.weaponSlot];
    const isKiller = shot.shooterId === current.kill.killerId;
    const pose = isKiller
      ? sampleTrack(current.killer, shot.tick, current.tickRate)
      : sampleOther(current, shot.shooterId, shot.tick);
    if (!weapon || !pose) {
      return;
    }
    const thrown = current.projectiles.find(
      (projectile) => projectile.shooterId === shot.shooterId && projectile.shotSeq === shot.shotSeq
    );
    const dir = shot.dir
      ? toThree(shot.dir)
      : thrown
        ? toThree(thrown.velocity)
        : viewDirection(decodeYawQ(pose.viewYawQ), decodePitchQ(pose.viewPitchQ));
    const length = Math.hypot(dir.x, dir.y, dir.z) || 1;
    const eye = eyeOf(pose);
    const muzzle = isKiller
      ? killerMuzzle()
      : { x: eye.x + (dir.x / length) * 0.2, y: eye.y + (dir.y / length) * 0.2, z: eye.z + (dir.z / length) * 0.2 };
    const suppressed = hasLoadoutBit(pose.loadoutBits, LOADOUT_BITS.suppressor);
    const sound = shot.shotSeq % 2 === 0 ? weapon.sounds.fire : (weapon.sounds.fireVariant2 ?? weapon.sounds.fire);
    audio.playPositional(sound, eye, { group: 'sfx', volume: suppressed ? 0.6 : 0.85 });
    const settings = getFxSettings();
    if (settings.muzzleFlash) {
      fx?.muzzleFlash(muzzle, dir, (isKiller ? KILLER_FLASH_SIZE : FLASH_SIZE) * (suppressed ? 0.6 : 1));
    }
    if (shot.hit) {
      const hit = toThree(shot.hit.position);
      if (settings.tracers && shot.showTracer) {
        fx?.tracer(muzzle, hit);
      }
      if (shot.hit.kind !== 0) {
        fx?.impact(hit, toThree(shot.hit.normal), IMPACT_SIZE, IMPACT_TTL);
      }
    }
    if (!isKiller) {
      avatars.pulseWeaponRecoil(shot.shooterId, shot.shotSeq, pose.loadoutBits);
    }
  };

  const playFx = (current: KillClip, tick: number) => {
    const from = Math.max(lastTick, tick - MAX_FX_AGE_SECONDS * current.tickRate);
    for (const shot of current.shots) {
      if (shot.tick > from && shot.tick <= tick) {
        playShot(current, shot);
      }
    }
    for (const use of current.abilities) {
      if (abilityFx && use.tick > from && use.tick <= tick) {
        const isKiller = use.playerId === current.kill.killerId;
        playAbility(abilityFx, audio, { ...use, position: toThree(use.position) }, isKiller);
      }
    }
    for (const impact of current.impacts) {
      if (impact.tick > from && impact.tick <= tick) {
        const position = toThree(impact.position);
        // The spawn may have been lost. Every projectile weapon today explodes.
        const explodes = impact.weaponSlot === null || (WEAPON_DEFS[impact.weaponSlot]?.explosionRadius ?? 0) > 0;
        audio.playPositional('impact', position, { group: 'sfx', volume: 0.5 });
        // Blasts face the camera. Flat on the ground, one seen from a distance is only a line.
        const facing = explodes
          ? {
              x: view.position.x - position.x,
              y: view.position.y - position.y,
              z: view.position.z - position.z
            }
          : toThree(impact.normal);
        fx?.impact(
          position,
          facing,
          explodes ? EXPLOSION_SIZE : IMPACT_SIZE,
          explodes ? EXPLOSION_TTL : IMPACT_TTL
        );
      }
    }
    for (const projectile of current.projectiles) {
      const position = projectilePosition(current, projectile, tick);
      if (position) {
        fx?.projectile(toThree(position));
      }
    }
  };

  /** Moves the replay to `tick`. The returned object is reused between frames. */
  const render = (tick: number, deltaSeconds: number, nowMs: number): ViewOverride => {
    const current = clip!;
    const killer = sampleTrack(current.killer, Math.min(tick, current.cameraEndTick), current.tickRate)!;
    const crouched = (killer.playerFlags & PLAYER_FLAG_CROUCHED) !== 0;
    const ads = (killer.playerFlags & PLAYER_FLAG_ADS) !== 0;
    const snap = tick <= current.startTick;
    const crouchBlend = snap ? 1 : 1 - Math.exp(-CROUCH_BLEND_SPEED * deltaSeconds);
    eyeHeight += ((crouched ? CROUCH_EYE_HEIGHT : EYE_HEIGHT) - eyeHeight) * crouchBlend;
    adsBlend += ((ads ? 1 : 0) - adsBlend) * (snap ? 1 : 1 - Math.exp(-ADS_BLEND_SPEED * deltaSeconds));
    view.position.x = killer.posX;
    view.position.y = killer.posZ + eyeHeight;
    view.position.z = killer.posY;
    view.yaw = decodeYawQ(killer.viewYawQ);
    view.pitch = decodePitchQ(killer.viewPitchQ);
    const baseFov = getBaseFov();
    view.fov = baseFov * (1 - adsBlend * (1 - resolveAdsFovMultiplier(killer.loadoutBits)));
    viewmodelScale = resolveViewmodelScale(view.fov, baseFov);
    viewmodelMount.scale?.set(viewmodelScale, viewmodelScale, 1);
    const weaponId = WEAPON_DEFS[killer.weaponSlot]?.id;
    if (weaponId) {
      requestViewmodel(weaponId);
    }
    showViewmodel((weaponId && viewmodels.get(weaponId)) || null);

    for (const [id, track] of current.others) {
      const pose = sampleOther(current, id, tick);
      if (pose) {
        avatars.upsertSnapshot(pose, nowMs);
      } else {
        park(track[0]!, nowMs);
      }
    }
    // While the last frame is held, bodies stand still but flashes and tracers still burn out.
    const isHeld = tick === lastTick;
    renderedAtMs = nowMs;
    fx?.update(deltaSeconds);
    abilityFx?.update(deltaSeconds);
    playFx(current, tick);
    lastTick = tick;
    avatars.update(isHeld ? 0 : deltaSeconds);
    drawRopes(killer);
    return view;
  };

  const stop = (nowMs: number) => {
    if (!clip) {
      return;
    }
    for (const track of clip.others.values()) {
      park(track[0]!, nowMs);
    }
    clip = null;
    fx?.clear();
    abilityFx?.clear();
    showViewmodel(null);
    scene.remove?.(layer);
  };

  return {
    /** Loads a player's models ahead of time, so the first replay does not start with placeholder bodies. */
    warm: (snapshot: StateSnapshot, nowMs: number) => {
      if (!clip) {
        park(snapshot, nowMs);
        avatars.prune(nowMs);
      }
    },
    start: (next: KillClip) => {
      clip = next;
      fx ??= createReplayFx(three, layer);
      abilityFx ??= createAbilityFx(three, layer);
      lastTick = next.startTick;
      scene.add(layer);
    },
    render,
    stop,
    setProfile: (profile: PlayerProfile) => avatars.setProfile(profile),
    setCatalog: (catalog: CharacterCatalog) => avatars.setCatalog(catalog),
    setNameplatesVisible: (visible: boolean) => avatars.setNameplatesVisible(visible),
    clear: (nowMs: number) => {
      stop(nowMs);
      avatars.dispose();
    }
  };
};
