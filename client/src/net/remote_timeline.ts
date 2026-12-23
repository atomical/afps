import type { StateSnapshot } from './protocol';
import { SIM_CONFIG } from '../sim/config';

const DEFAULT_TICK_RATE = 60;
const DEFAULT_SNAPSHOT_RATE = 20;
// The server accepts a claimed render tick at most this far behind the newest snapshot the client
// acked (kMaxInterpolationSeconds in server/src/combat.h), so never draw further back than that.
export const MAX_INTERPOLATION_DELAY_MS = 150;
// kMaxExtrapolationSeconds on the server.
export const MAX_EXTRAPOLATION_MS = 100;
const ARRIVAL_WINDOW = 60;
const LATENESS_QUANTILE = 0.95;
const DELAY_MARGIN_MS = 5;
// Playback speed may change by this much to follow the target delay without a visible jump.
const MAX_RATE_ADJUST = 0.1;
const RATE_GAIN_PER_TICK = 0.05;
const CLOCK_SNAP_MS = 250;
const MAX_SAMPLES = 32;
const TELEPORT_BASE_METERS = 2.5;
const TELEPORT_METERS_PER_SECOND = 40;
// How far the segment's average speed may differ from its end velocities before it is treated as an
// impact or impulse, where following the velocities would overshoot.
const SMOOTH_SEGMENT_METERS = 0.03;
const CORRECTION_DECAY_PER_SECOND = 14;
const MAX_CORRECTION_METERS = 1.5;
// Matches how long an avatar outlives its player's last snapshot.
const FORGET_AFTER_MS = 8000;
const ANGLE_Q_MAX = 32767;

const isDead = (snapshot: StateSnapshot) => snapshot.health <= 0;

/**
 * Turns snapshot arrival times into a steadily advancing server tick to draw other players at.
 * The delay behind the newest data follows the measured network jitter.
 */
export class RenderClock {
  private tickMs = 1000 / DEFAULT_TICK_RATE;
  private snapshotIntervalMs = 1000 / DEFAULT_SNAPSHOT_RATE;
  private offsets: number[] = [];
  private newestTick: number | null = null;
  private baseOffsetMs = 0;
  private delayMs = 0;
  private renderTick: number | null = null;
  private lastAdvanceMs = 0;

  setRates(tickRate: number, snapshotRate: number) {
    this.tickMs = 1000 / (tickRate > 0 ? tickRate : DEFAULT_TICK_RATE);
    this.snapshotIntervalMs = 1000 / (snapshotRate > 0 ? snapshotRate : DEFAULT_SNAPSHOT_RATE);
    this.reset();
  }

  reset() {
    this.offsets = [];
    this.newestTick = null;
    this.renderTick = null;
    this.delayMs = 0;
  }

  observe(serverTick: number, nowMs: number) {
    if (!Number.isFinite(serverTick) || (this.newestTick !== null && serverTick <= this.newestTick)) {
      return;
    }
    this.newestTick = serverTick;
    this.offsets.push(nowMs - serverTick * this.tickMs);
    if (this.offsets.length > ARRIVAL_WINDOW) {
      this.offsets.shift();
    }
    const sorted = [...this.offsets].sort((a, b) => a - b);
    this.baseOffsetMs = sorted[0]!;
    const late = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * LATENESS_QUANTILE))]!;
    this.delayMs = Math.min(
      MAX_INTERPOLATION_DELAY_MS,
      this.snapshotIntervalMs + (late - this.baseOffsetMs) + DELAY_MARGIN_MS
    );
  }

  /** Moves playback to nowMs. Never goes backwards, except when the clock has to be re-synced. */
  advance(nowMs: number): number | null {
    if (this.newestTick === null) {
      return null;
    }
    const target = (nowMs - this.baseOffsetMs - this.delayMs) / this.tickMs;
    const elapsedMs = Math.max(0, nowMs - this.lastAdvanceMs);
    this.lastAdvanceMs = nowMs;
    if (this.renderTick === null) {
      this.renderTick = target;
      return target;
    }
    const next = this.renderTick + elapsedMs / this.tickMs;
    const error = target - next;
    if (Math.abs(error) * this.tickMs > CLOCK_SNAP_MS) {
      this.renderTick = target;
      return target;
    }
    const adjust = Math.max(-MAX_RATE_ADJUST, Math.min(MAX_RATE_ADJUST, error * RATE_GAIN_PER_TICK));
    this.renderTick = next + (elapsedMs / this.tickMs) * adjust;
    return this.renderTick;
  }

  getRenderTick() {
    return this.renderTick;
  }

  getDelayMs() {
    return this.delayMs;
  }

  getTickMs() {
    return this.tickMs;
  }
}

type Track = {
  samples: StateSnapshot[];
  receivedAtMs: number;
  drawn: StateSnapshot | null;
  // The snapshot being extrapolated from, while there is no newer one to play towards.
  extrapolatedFrom: StateSnapshot | null;
  correction: { x: number; y: number; z: number };
};

const lerpWrappedQ = (from: number, to: number, t: number) => {
  const span = ANGLE_Q_MAX * 2;
  let delta = (to - from) % span;
  if (delta > ANGLE_Q_MAX) {
    delta -= span;
  } else if (delta < -ANGLE_Q_MAX) {
    delta += span;
  }
  let value = from + delta * t;
  if (value > ANGLE_Q_MAX) {
    value -= span;
  } else if (value < -ANGLE_Q_MAX) {
    value += span;
  }
  return Math.round(value);
};

const hermite = (p0: number, v0: number, p1: number, v1: number, span: number, t: number) => {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    (2 * t3 - 3 * t2 + 1) * p0 +
    (t3 - 2 * t2 + t) * span * v0 +
    (3 * t2 - 2 * t3) * p1 +
    (t3 - t2) * span * v1
  );
};

const isTeleport = (from: StateSnapshot, to: StateSnapshot, seconds: number) =>
  isDead(from) !== isDead(to) ||
  Math.hypot(to.posX - from.posX, to.posY - from.posY, to.posZ - from.posZ) >
    TELEPORT_BASE_METERS + TELEPORT_METERS_PER_SECOND * seconds;

const interpolate = (from: StateSnapshot, to: StateSnapshot, t: number, seconds: number): StateSnapshot => {
  const lerp = (a: number, b: number) => a + (b - a) * t;
  // With steady acceleration the average of the end velocities matches the distance covered.
  const horizontalMismatch = Math.hypot(
    ((from.velX + to.velX) / 2) * seconds - (to.posX - from.posX),
    ((from.velY + to.velY) / 2) * seconds - (to.posY - from.posY)
  );
  const verticalMismatch = Math.abs(((from.velZ + to.velZ) / 2) * seconds - (to.posZ - from.posZ));
  const curveXY = horizontalMismatch <= SMOOTH_SEGMENT_METERS;
  const curveZ = verticalMismatch <= SMOOTH_SEGMENT_METERS;
  return {
    // Discrete state (weapon, flags, health) changes when playback reaches the newer snapshot.
    ...from,
    posX: curveXY ? hermite(from.posX, from.velX, to.posX, to.velX, seconds, t) : lerp(from.posX, to.posX),
    posY: curveXY ? hermite(from.posY, from.velY, to.posY, to.velY, seconds, t) : lerp(from.posY, to.posY),
    posZ: curveZ ? hermite(from.posZ, from.velZ, to.posZ, to.velZ, seconds, t) : lerp(from.posZ, to.posZ),
    velX: lerp(from.velX, to.velX),
    velY: lerp(from.velY, to.velY),
    velZ: lerp(from.velZ, to.velZ),
    viewYawQ: lerpWrappedQ(from.viewYawQ, to.viewYawQ, t),
    viewPitchQ: Math.round(lerp(from.viewPitchQ, to.viewPitchQ))
  };
};

const extrapolate = (from: StateSnapshot, seconds: number): StateSnapshot => {
  if (isDead(from) || seconds <= 0) {
    return from;
  }
  const airborne = Math.abs(from.velZ) > 0.01;
  const gravity = airborne ? SIM_CONFIG.gravity : 0;
  return {
    ...from,
    posX: from.posX + from.velX * seconds,
    posY: from.posY + from.velY * seconds,
    posZ: Math.max(0, from.posZ + from.velZ * seconds - 0.5 * gravity * seconds * seconds),
    velZ: from.velZ - gravity * seconds
  };
};

export interface DrawnPlayer {
  snapshot: StateSnapshot;
  receivedAtMs: number;
}

/** Buffers other players' snapshots and plays them back on one shared render clock. */
export class RemoteTimeline {
  readonly clock = new RenderClock();
  private tracks = new Map<string, Track>();
  private lastSampleMs: number | null = null;
  private resetTick = Number.NEGATIVE_INFINITY;

  /** Everyone is respawned at this tick, so movement across it is a jump however short it is. */
  setResetTick(tick: number) {
    this.resetTick = tick;
  }

  setRates(tickRate: number, snapshotRate: number) {
    this.clock.setRates(tickRate, snapshotRate);
    this.tracks.clear();
    this.lastSampleMs = null;
  }

  clear() {
    this.clock.reset();
    this.resetTick = Number.NEGATIVE_INFINITY;
    this.tracks.clear();
    this.lastSampleMs = null;
  }

  /** Call for every snapshot, the local player's included, so the clock runs when nobody else is there. */
  observe(serverTick: number, nowMs: number) {
    this.clock.observe(serverTick, nowMs);
  }

  push(snapshot: StateSnapshot, nowMs: number) {
    this.observe(snapshot.serverTick, nowMs);
    const id = snapshot.clientId;
    if (!id) {
      return;
    }
    let track = this.tracks.get(id);
    if (!track) {
      track = {
        samples: [],
        receivedAtMs: nowMs,
        drawn: null,
        extrapolatedFrom: null,
        correction: { x: 0, y: 0, z: 0 }
      };
      this.tracks.set(id, track);
    }
    track.receivedAtMs = Math.max(track.receivedAtMs, nowMs);
    // The unreliable channel may reorder; a late snapshot still fills its gap.
    const samples = track.samples;
    let index = samples.length;
    while (index > 0 && samples[index - 1]!.serverTick > snapshot.serverTick) {
      index -= 1;
    }
    if (index > 0 && samples[index - 1]!.serverTick === snapshot.serverTick) {
      samples[index - 1] = snapshot;
      return;
    }
    samples.splice(index, 0, snapshot);
    if (samples.length > MAX_SAMPLES) {
      samples.shift();
    }
  }

  /** Forgets a player who left. */
  remove(clientId: string) {
    this.tracks.delete(clientId);
  }

  /** Advances playback and returns everyone as they should be drawn at nowMs. */
  sample(nowMs: number): DrawnPlayer[] {
    const renderTick = this.clock.advance(nowMs);
    const deltaSeconds = this.lastSampleMs === null ? 0 : Math.max(0, nowMs - this.lastSampleMs) / 1000;
    this.lastSampleMs = nowMs;
    if (renderTick === null) {
      return [];
    }
    const drawn: DrawnPlayer[] = [];
    for (const [id, track] of this.tracks) {
      if (nowMs - track.receivedAtMs >= FORGET_AFTER_MS) {
        this.tracks.delete(id);
        continue;
      }
      drawn.push({
        snapshot: this.sampleTrack(track, renderTick, deltaSeconds),
        receivedAtMs: track.receivedAtMs
      });
    }
    return drawn;
  }

  getRenderTick() {
    return this.clock.getRenderTick();
  }

  /** The player as last drawn, for effects that must line up with what is on screen. */
  getDrawn(clientId: string): StateSnapshot | null {
    return this.tracks.get(clientId)?.drawn ?? null;
  }

  private crossesReset(from: StateSnapshot, to: StateSnapshot) {
    return from.serverTick < this.resetTick && to.serverTick >= this.resetTick;
  }

  private sampleTrack(track: Track, renderTick: number, deltaSeconds: number): StateSnapshot {
    const samples = track.samples;
    while (samples.length >= 2 && samples[1]!.serverTick <= renderTick) {
      samples.shift();
    }
    const from = samples[0]!;
    const to = samples[1];
    const tickSeconds = this.clock.getTickMs() / 1000;
    let pose = from;
    let extrapolating = false;
    let teleported =
      track.drawn !== null && (isDead(track.drawn) !== isDead(from) || this.crossesReset(track.drawn, from));
    if (renderTick > from.serverTick) {
      if (to) {
        const span = to.serverTick - from.serverTick;
        const seconds = span * tickSeconds;
        if (!isTeleport(from, to, seconds) && !this.crossesReset(from, to)) {
          pose = interpolate(from, to, (renderTick - from.serverTick) / span, seconds);
        }
      } else {
        const seconds = Math.min(MAX_EXTRAPOLATION_MS / 1000, (renderTick - from.serverTick) * tickSeconds);
        pose = extrapolate(from, seconds);
        extrapolating = true;
      }
    }

    // A guess made while snapshots were missing ends in a glide to the real path instead of a pop.
    const correction = track.correction;
    if (track.extrapolatedFrom && track.extrapolatedFrom !== from && track.drawn) {
      correction.x = track.drawn.posX + pose.velX * deltaSeconds - pose.posX;
      correction.y = track.drawn.posY + pose.velY * deltaSeconds - pose.posY;
      correction.z = track.drawn.posZ + pose.velZ * deltaSeconds - pose.posZ;
    }
    const decay = Math.exp(-CORRECTION_DECAY_PER_SECOND * deltaSeconds);
    correction.x *= decay;
    correction.y *= decay;
    correction.z *= decay;
    const size = Math.hypot(correction.x, correction.y, correction.z);
    if (size > MAX_CORRECTION_METERS) {
      teleported = true;
    }
    if (teleported || size < 1e-3) {
      correction.x = 0;
      correction.y = 0;
      correction.z = 0;
    } else {
      pose = {
        ...pose,
        posX: pose.posX + correction.x,
        posY: pose.posY + correction.y,
        posZ: Math.max(0, pose.posZ + correction.z)
      };
    }
    track.extrapolatedFrom = extrapolating ? from : null;
    track.drawn = pose;
    return pose;
  }
}
