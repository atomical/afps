import type { StateSnapshot } from '../net/protocol';
import { KillCause, type AbilityKind } from '../net/protocol';
import { decodeOct16, decodeYawQ, dequantizeI16, dequantizeU16 } from '../net/quantization';
import type { KillCamHistory } from './history';

export type Vec3 = { x: number; y: number; z: number };

export type KillInfo = {
  tick: number;
  killerId: string;
  victimId: string;
  cause: KillCause;
  weaponSlot: number;
};

/** All positions and directions in a clip use server axes (z up). */
export type ReplayShot = {
  tick: number;
  shooterId: string;
  weaponSlot: number;
  shotSeq: number;
  dir: Vec3 | null;
  hit: { position: Vec3; normal: Vec3; kind: number; surfaceType: number } | null;
  showTracer: boolean;
};

export type ReplayProjectile = {
  id: number;
  shooterId: string;
  weaponSlot: number;
  shotSeq: number;
  origin: Vec3;
  velocity: Vec3;
  spawnTick: number;
  endTick: number;
};

export type ReplayImpact = {
  tick: number;
  projectileId: number;
  weaponSlot: number | null;
  position: Vec3;
  normal: Vec3;
  surfaceType: number;
};

export type ReplayAbility = {
  tick: number;
  playerId: string;
  ability: AbilityKind;
  position: Vec3;
  yaw: number;
};

export type KillClip = {
  kill: KillInfo;
  tickRate: number;
  startTick: number;
  endTick: number;
  /** The camera stays put from here on: the killer died or stopped sending. */
  cameraEndTick: number;
  /** Ticks the killer saw other players in the past, so replayed aim lines up with them. */
  aimLagTicks: number;
  killer: StateSnapshot[];
  others: Map<string, StateSnapshot[]>;
  shots: ReplayShot[];
  impacts: ReplayImpact[];
  projectiles: ReplayProjectile[];
  abilities: ReplayAbility[];
};

export const REPLAY_LEAD_SECONDS = 1.9;
export const REPLAY_TAIL_SECONDS = 0.5;
export const MIN_REPLAY_LEAD_SECONDS = 0.6;
const MAX_AIM_LAG_SECONDS = 0.4;
const AIM_LAG_MARGIN_METERS = 0.005;
const MAX_INTERPOLATION_GAP_SECONDS = 0.35;
// Faster than any legal movement between two snapshots: a respawn or teleport.
const TELEPORT_METERS_PER_SECOND = 60;
const YAW_WRAP_Q = 65534;
const POSITION_STEP = 0.01;
const TTL_STEP = 0.01;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const isAlive = (snapshot: StateSnapshot) => snapshot.health > 0;

const isContinuous = (from: StateSnapshot, to: StateSnapshot, tickRate: number) => {
  const seconds = (to.serverTick - from.serverTick) / tickRate;
  const distance = Math.hypot(to.posX - from.posX, to.posY - from.posY, to.posZ - from.posZ);
  return (
    seconds <= MAX_INTERPOLATION_GAP_SECONDS &&
    distance <= TELEPORT_METERS_PER_SECOND * seconds &&
    (isAlive(from) || !isAlive(to))
  );
};

/** Pose at a tick, or null before the first sample. Holds the older sample across gaps and teleports. */
export const sampleTrack = (track: StateSnapshot[], tick: number, tickRate: number): StateSnapshot | null => {
  let index = track.length - 1;
  while (index >= 0 && track[index]!.serverTick > tick) {
    index -= 1;
  }
  const from = track[index];
  if (!from) {
    return null;
  }
  const to = track[index + 1];
  if (!to || !isContinuous(from, to, tickRate)) {
    return { ...from };
  }
  const t = (tick - from.serverTick) / (to.serverTick - from.serverTick);
  let yawDelta = to.viewYawQ - from.viewYawQ;
  if (yawDelta > YAW_WRAP_Q / 2) {
    yawDelta -= YAW_WRAP_Q;
  } else if (yawDelta < -YAW_WRAP_Q / 2) {
    yawDelta += YAW_WRAP_Q;
  }
  let yaw = from.viewYawQ + yawDelta * t;
  if (yaw > YAW_WRAP_Q / 2) {
    yaw -= YAW_WRAP_Q;
  } else if (yaw < -YAW_WRAP_Q / 2) {
    yaw += YAW_WRAP_Q;
  }
  return {
    ...from,
    posX: lerp(from.posX, to.posX, t),
    posY: lerp(from.posY, to.posY, t),
    posZ: lerp(from.posZ, to.posZ, t),
    velX: lerp(from.velX, to.velX, t),
    velY: lerp(from.velY, to.velY, t),
    velZ: lerp(from.velZ, to.velZ, t),
    viewYawQ: yaw,
    viewPitchQ: lerp(from.viewPitchQ, to.viewPitchQ, t)
  };
};

const collectFx = (history: KillCamHistory, startTick: number, endTick: number, tickRate: number) => {
  const shots = new Map<string, ReplayShot>();
  const projectiles = new Map<number, ReplayProjectile>();
  const impacts = new Map<number, ReplayImpact>();
  const removedAt = new Map<number, number>();
  const abilities: ReplayAbility[] = [];
  const upsertShot = (
    tick: number,
    event: { shooterId: string; weaponSlot: number; shotSeq: number }
  ): ReplayShot => {
    const key = `${event.shooterId}:${event.shotSeq}`;
    let shot = shots.get(key);
    if (!shot) {
      shot = {
        tick,
        shooterId: event.shooterId,
        weaponSlot: event.weaponSlot,
        shotSeq: event.shotSeq,
        dir: null,
        hit: null,
        showTracer: false
      };
      shots.set(key, shot);
    }
    return shot;
  };
  // World hits and impacts are sent on both channels; keying by shot and projectile drops the copies.
  for (const { tick, event } of history.fxEvents(endTick)) {
    switch (event.type) {
      case 'ShotFiredFx':
        if (!event.dryFire) {
          upsertShot(tick, event);
        }
        break;
      case 'ShotTraceFx': {
        const shot = upsertShot(tick, event);
        shot.dir = decodeOct16(event.dirOctX, event.dirOctY);
        shot.showTracer = event.showTracer;
        shot.hit = {
          position: {
            x: dequantizeI16(event.hitPosXQ, POSITION_STEP),
            y: dequantizeI16(event.hitPosYQ, POSITION_STEP),
            z: dequantizeI16(event.hitPosZQ, POSITION_STEP)
          },
          normal: decodeOct16(event.normalOctX, event.normalOctY),
          kind: event.hitKind,
          surfaceType: event.surfaceType
        };
        break;
      }
      case 'ProjectileSpawnFx':
        projectiles.set(event.projectileId, {
          id: event.projectileId,
          shooterId: event.shooterId,
          weaponSlot: event.weaponSlot,
          shotSeq: event.shotSeq,
          origin: {
            x: dequantizeI16(event.posXQ, POSITION_STEP),
            y: dequantizeI16(event.posYQ, POSITION_STEP),
            z: dequantizeI16(event.posZQ, POSITION_STEP)
          },
          velocity: {
            x: dequantizeI16(event.velXQ, POSITION_STEP),
            y: dequantizeI16(event.velYQ, POSITION_STEP),
            z: dequantizeI16(event.velZQ, POSITION_STEP)
          },
          spawnTick: tick,
          endTick: tick + dequantizeU16(event.ttlQ, TTL_STEP) * tickRate
        });
        break;
      case 'AbilityUsedFx':
        abilities.push({
          tick,
          playerId: event.playerId,
          ability: event.ability,
          position: {
            x: dequantizeI16(event.posXQ, POSITION_STEP),
            y: dequantizeI16(event.posYQ, POSITION_STEP),
            z: dequantizeI16(event.posZQ, POSITION_STEP)
          },
          yaw: decodeYawQ(event.dirYawQ)
        });
        break;
      case 'ProjectileImpactFx':
      case 'ProjectileRemoveFx': {
        if (!removedAt.has(event.projectileId)) {
          removedAt.set(event.projectileId, tick);
        }
        if (event.type === 'ProjectileImpactFx' && !impacts.has(event.projectileId)) {
          impacts.set(event.projectileId, {
            tick,
            projectileId: event.projectileId,
            weaponSlot: null,
            position: {
              x: dequantizeI16(event.posXQ, POSITION_STEP),
              y: dequantizeI16(event.posYQ, POSITION_STEP),
              z: dequantizeI16(event.posZQ, POSITION_STEP)
            },
            normal: decodeOct16(event.normalOctX, event.normalOctY),
            surfaceType: event.surfaceType
          });
        }
        break;
      }
    }
  }
  // The reliable copy of an impact can arrive before the spawn, so match them up at the end.
  for (const projectile of projectiles.values()) {
    projectile.endTick = Math.min(projectile.endTick, removedAt.get(projectile.id) ?? Number.POSITIVE_INFINITY);
    const impact = impacts.get(projectile.id);
    if (impact) {
      impact.weaponSlot = projectile.weaponSlot;
    }
  }
  return {
    shots: Array.from(shots.values()).filter((shot) => shot.tick >= startTick),
    impacts: Array.from(impacts.values()).filter((impact) => impact.tick >= startTick),
    projectiles: Array.from(projectiles.values()).filter((projectile) => projectile.endTick > startTick),
    abilities
  };
};

// The server rewinds targets to what the shooter had on screen. Find that delay by looking for the moment
// the victim stood where the lethal shot landed.
const resolveAimLag = (kill: KillInfo, shots: ReplayShot[], victim: StateSnapshot[], tickRate: number) => {
  if (kill.cause !== KillCause.Hitscan) {
    return 0;
  }
  const lethal = shots.find(
    (shot) => shot.shooterId === kill.killerId && shot.tick === kill.tick && shot.hit?.kind === 2
  );
  if (!lethal?.hit) {
    return 0;
  }
  let bestLag = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let lag = 0; lag <= MAX_AIM_LAG_SECONDS * tickRate; lag += 1) {
    const pose = sampleTrack(victim, kill.tick - lag, tickRate);
    // The snapshot from the kill tick itself already shows them dead.
    if (!pose || (lag > 0 && !isAlive(pose))) {
      break;
    }
    const distance = Math.hypot(pose.posX - lethal.hit.position.x, pose.posY - lethal.hit.position.y);
    if (distance < bestDistance - AIM_LAG_MARGIN_METERS) {
      bestDistance = distance;
      bestLag = lag;
    }
  }
  return bestLag;
};

/**
 * Freezes the ticks around a kill. Everything after `endTick` is left out, so a replay can never show where
 * the killer went next. Returns null when there is not enough to show.
 */
export const buildKillClip = (
  history: KillCamHistory,
  kill: KillInfo,
  tickRate: number,
  leadSeconds = REPLAY_LEAD_SECONDS
): KillClip | null => {
  if (kill.killerId === kill.victimId) {
    return null;
  }
  const endTick = kill.tick + REPLAY_TAIL_SECONDS * tickRate;
  const maxLagTicks = MAX_AIM_LAG_SECONDS * tickRate;
  const fromTick = kill.tick - (leadSeconds + MAX_INTERPOLATION_GAP_SECONDS) * tickRate;
  const killerTrack = history.samples(kill.killerId, fromTick, endTick);

  // The killer may already be dead when their grenade lands: use their last life before the kill.
  let last = killerTrack.length - 1;
  while (last >= 0 && (killerTrack[last]!.serverTick > kill.tick || !isAlive(killerTrack[last]!))) {
    last -= 1;
  }
  if (last < 0) {
    return null;
  }
  let first = last;
  while (first > 0 && isContinuous(killerTrack[first - 1]!, killerTrack[first]!, tickRate)) {
    first -= 1;
  }
  while (
    last + 1 < killerTrack.length &&
    isAlive(killerTrack[last + 1]!) &&
    isContinuous(killerTrack[last]!, killerTrack[last + 1]!, tickRate)
  ) {
    last += 1;
  }
  const killer = killerTrack.slice(first, last + 1);
  const startTick = Math.max(kill.tick - leadSeconds * tickRate, killer[0]!.serverTick);
  const cameraEndTick = Math.min(endTick, killer[killer.length - 1]!.serverTick);
  const minLeadTicks = MIN_REPLAY_LEAD_SECONDS * tickRate;
  if (kill.tick - startTick < minLeadTicks || cameraEndTick - startTick < minLeadTicks / 2) {
    return null;
  }

  const others = new Map<string, StateSnapshot[]>();
  for (const id of history.playerIds()) {
    if (id === kill.killerId) {
      continue;
    }
    const track = history.samples(id, fromTick - maxLagTicks, endTick);
    if (track.length > 0) {
      others.set(id, track);
    }
  }
  const victim = others.get(kill.victimId);
  if (!victim) {
    return null;
  }
  const { abilities, ...fx } = collectFx(history, startTick, endTick, tickRate);
  const aimLagTicks = resolveAimLag(kill, fx.shots, victim, tickRate);
  return {
    kill,
    tickRate,
    startTick,
    endTick,
    cameraEndTick,
    aimLagTicks,
    // An ability belongs to the movement it causes, which the killer saw late.
    abilities: abilities
      .map((use) => (use.playerId === kill.killerId ? use : { ...use, tick: use.tick + aimLagTicks }))
      .filter((use) => use.tick >= startTick),
    killer,
    others,
    ...fx
  };
};

/** Another player as the killer saw them at `tick`, or null when they were not around. */
export const sampleOther = (clip: KillClip, id: string, tick: number): StateSnapshot | null => {
  const track = clip.others.get(id);
  if (!track) {
    return null;
  }
  const pose = sampleTrack(track, tick - clip.aimLagTicks, clip.tickRate);
  if (!pose) {
    return null;
  }
  // Only movement is seen late. The hit has to look like it lands when it does.
  if (id === clip.kill.victimId && tick >= clip.kill.tick) {
    pose.health = 0;
  }
  return pose;
};

export const projectilePosition = (clip: KillClip, projectile: ReplayProjectile, tick: number): Vec3 | null => {
  if (tick < projectile.spawnTick || tick >= projectile.endTick) {
    return null;
  }
  const seconds = (tick - projectile.spawnTick) / clip.tickRate;
  return {
    x: projectile.origin.x + projectile.velocity.x * seconds,
    y: projectile.origin.y + projectile.velocity.y * seconds,
    z: projectile.origin.z + projectile.velocity.z * seconds
  };
};
