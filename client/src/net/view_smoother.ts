type Position = { x: number; y: number; z: number };

// Input ticks fire a few milliseconds late at random, so glide a little past the newest one.
const MAX_ALPHA = 1.25;
const CLOCK_FOLLOW = 0.1;
const CORRECTION_DECAY_PER_SECOND = 12;
// Anything this large is a respawn or teleport rather than a correction.
const SNAP_DISTANCE = 1.5;

/**
 * Turns the local player's fixed-rate predicted positions into a camera position for any frame.
 * Positions are interpolated between ticks, and server corrections are eased in rather than
 * jumped to.
 */
export class ViewSmoother {
  private from: Position | null = null;
  private to: Position | null = null;
  private tickAt = 0;
  private tickMs = 1000 / 60;
  private offset: Position = { x: 0, y: 0, z: 0 };
  private lastSampleAt: number | null = null;

  setTickRate(tickRate: number) {
    if (Number.isFinite(tickRate) && tickRate > 0) {
      this.tickMs = 1000 / tickRate;
    }
  }

  reset() {
    this.from = null;
    this.to = null;
    this.offset = { x: 0, y: 0, z: 0 };
    this.lastSampleAt = null;
  }

  /** The prediction advanced by one tick. */
  step(position: Position, nowMs: number) {
    const expected = this.tickAt + this.tickMs;
    this.tickAt =
      this.to && Math.abs(nowMs - expected) < this.tickMs ? expected + (nowMs - expected) * CLOCK_FOLLOW : nowMs;
    this.from = this.to ?? { ...position };
    this.to = { ...position };
  }

  /** The server moved the predicted position without a tick passing. */
  correct(position: Position) {
    if (!this.from || !this.to) {
      this.from = { ...position };
      this.to = { ...position };
      return;
    }
    const dx = position.x - this.to.x;
    const dy = position.y - this.to.y;
    const dz = position.z - this.to.z;
    this.from = { x: this.from.x + dx, y: this.from.y + dy, z: this.from.z + dz };
    this.to = { ...position };
    this.offset = { x: this.offset.x - dx, y: this.offset.y - dy, z: this.offset.z - dz };
    if (Math.hypot(this.offset.x, this.offset.y, this.offset.z) > SNAP_DISTANCE) {
      this.offset = { x: 0, y: 0, z: 0 };
      this.from = { ...position };
    }
  }

  sample(nowMs: number): Position | null {
    const { from, to, offset } = this;
    if (!from || !to) {
      return null;
    }
    const elapsed = this.lastSampleAt === null ? 0 : Math.max(0, nowMs - this.lastSampleAt) / 1000;
    this.lastSampleAt = nowMs;
    const keep = Math.exp(-CORRECTION_DECAY_PER_SECOND * elapsed);
    offset.x *= keep;
    offset.y *= keep;
    offset.z *= keep;
    const alpha = Math.max(0, Math.min(MAX_ALPHA, (nowMs - this.tickAt) / this.tickMs));
    return {
      x: from.x + (to.x - from.x) * alpha + offset.x,
      y: from.y + (to.y - from.y) * alpha + offset.y,
      // Never glide through the floor on the last tick of a fall.
      z: Math.max(Math.min(from.z, to.z), from.z + (to.z - from.z) * alpha) + offset.z
    };
  }
}
