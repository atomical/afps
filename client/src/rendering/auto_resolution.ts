const LEVELS = [1, 0.85, 0.7, 0.6, 0.5];

// The gap between these keeps a frame rate near the limit from switching back and forth. It also
// leaves 50 Hz displays alone.
const SLOW_FRAME_MS = 21;
const SMOOTH_FRAME_MS = 17.6;

const WINDOW_MS = 1000;
const SETTLE_MS = 500;
// Longer gaps are a hidden tab or a load, not the cost of drawing.
const MAX_FRAME_MS = 250;
const TRIMMED_SHARE = 0.1;
const FIRST_UPGRADE_WAIT_MS = 10_000;
const MAX_UPGRADE_WAIT_MS = 300_000;
const FAILED_UPGRADE_WINDOW_MS = 60_000;
const FIRST_LOCK_MS = 60_000;
const MIN_IMPROVEMENT = 0.1;

export interface AutoResolution {
  /** Share of the chosen resolution to draw at. */
  getFactor: () => number;
  /** Call once per frame. Returns true when the factor changed. */
  sample: (frameMs: number, nowMs: number) => boolean;
  reset: () => void;
}

/**
 * Lowers the resolution while frames take too long and raises it again once they do not.
 *
 * Going up is a guess, because a display that waits for vsync hides how much time is left. A guess
 * that fails doubles the wait before the next one, up to five minutes, so a borderline machine settles. If even the
 * lowest level is hardly faster, drawing is not the bottleneck: the sharp image comes back and the
 * same experiment is not repeated for a while.
 */
export const createAutoResolution = (): AutoResolution => {
  let level = 0;
  let frames: number[] = [];
  let windowMs = 0;
  let settleUntil = 0;
  let smoothSince: number | null = null;
  let upgradeWait = FIRST_UPGRADE_WAIT_MS;
  let upgradedAt = -Infinity;
  let descent: { from: number; frameMs: number } | null = null;
  let lockedUntil = -Infinity;
  let lockMs = FIRST_LOCK_MS;

  const clearWindow = () => {
    frames = [];
    windowMs = 0;
  };

  const setLevel = (next: number, nowMs: number) => {
    level = next;
    settleUntil = nowMs + SETTLE_MS;
    smoothSince = null;
    return true;
  };

  const evaluate = (frameMs: number, nowMs: number) => {
    if (frameMs <= SLOW_FRAME_MS) {
      descent = null;
      if (frameMs > SMOOTH_FRAME_MS) {
        smoothSince = null;
        return false;
      }
      smoothSince ??= nowMs;
      if (level === 0 || nowMs - smoothSince < upgradeWait) {
        return false;
      }
      upgradedAt = nowMs;
      return setLevel(level - 1, nowMs);
    }
    smoothSince = null;
    if (nowMs < lockedUntil) {
      return false;
    }
    if (nowMs - upgradedAt < FAILED_UPGRADE_WINDOW_MS) {
      upgradeWait = Math.min(MAX_UPGRADE_WAIT_MS, upgradeWait * 2);
      upgradedAt = -Infinity;
    }
    descent ??= { from: level, frameMs };
    if (level < LEVELS.length - 1) {
      return setLevel(level + 1, nowMs);
    }
    if (descent.from === level || frameMs <= descent.frameMs * (1 - MIN_IMPROVEMENT)) {
      return false;
    }
    lockedUntil = nowMs + lockMs;
    lockMs *= 2;
    const { from } = descent;
    descent = null;
    return setLevel(from, nowMs);
  };

  return {
    getFactor: () => LEVELS[level]!,
    sample: (frameMs, nowMs) => {
      if (!(frameMs > 0) || frameMs > MAX_FRAME_MS) {
        clearWindow();
        return false;
      }
      if (nowMs < settleUntil) {
        return false;
      }
      frames.push(frameMs);
      windowMs += frameMs;
      if (windowMs < WINDOW_MS) {
        return false;
      }
      // A few slow frames are hitches, which a lower resolution would not prevent.
      const kept = frames.sort((a, b) => a - b).slice(0, Math.ceil(frames.length * (1 - TRIMMED_SHARE)));
      const mean = kept.reduce((sum, value) => sum + value, 0) / kept.length;
      clearWindow();
      return evaluate(mean, nowMs);
    },
    reset: () => {
      level = 0;
      clearWindow();
      settleUntil = 0;
      smoothSince = null;
      upgradeWait = FIRST_UPGRADE_WAIT_MS;
      upgradedAt = -Infinity;
      descent = null;
      lockedUntil = -Infinity;
      lockMs = FIRST_LOCK_MS;
    }
  };
};
