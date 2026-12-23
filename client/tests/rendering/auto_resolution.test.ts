import { describe, expect, it } from 'vitest';
import { createAutoResolution } from '../../src/rendering/auto_resolution';

/** Runs for a while on a machine whose frame time depends on the resolution, and logs each change. */
const play = (
  auto: ReturnType<typeof createAutoResolution>,
  seconds: number,
  frameMs: (factor: number, nowMs: number) => number,
  startMs = 0
) => {
  const changes: Array<{ at: number; factor: number }> = [];
  let now = startMs;
  while (now < startMs + seconds * 1000) {
    const frame = frameMs(auto.getFactor(), now);
    now += frame;
    if (auto.sample(frame, now)) {
      changes.push({ at: now, factor: auto.getFactor() });
    }
  }
  return { changes, end: now };
};

const vsync = (ms: number) => Math.ceil(ms / (1000 / 60) - 1e-6) * (1000 / 60);

describe('automatic resolution', () => {
  it('leaves a machine that keeps up alone, and a 50 Hz display too', () => {
    const auto = createAutoResolution();
    expect(play(auto, 120, () => 1000 / 60).changes).toEqual([]);
    expect(play(auto, 120, () => 20).changes).toEqual([]);
  });

  it('lowers the resolution until frames are fast enough', () => {
    const auto = createAutoResolution();
    const { changes } = play(auto, 9, (factor) => vsync(4 + 24 * factor * factor));
    expect(changes.map((change) => change.factor)).toEqual([0.85, 0.7]);
  });

  it('settles at the edge instead of switching back and forth', () => {
    const auto = createAutoResolution();
    // Fast enough at 0.7, not at 0.85, for ten minutes.
    const { changes } = play(auto, 600, (factor) => vsync(4 + 24 * factor * factor));
    const attempts = changes.filter((change) => change.factor === 0.85).slice(1);
    expect(auto.getFactor()).toBe(0.7);
    expect(attempts.length).toBeLessThanOrEqual(6);
    const gaps = attempts.slice(1).map((attempt, index) => attempt.at - attempts[index]!.at);
    for (let i = 1; i < gaps.length; i += 1) {
      expect(gaps[i]).toBeGreaterThan(gaps[i - 1]! * 1.5);
    }
  });

  it('goes back up once the load is gone', () => {
    const auto = createAutoResolution();
    const heavy = play(auto, 20, (factor) => vsync(4 + 40 * factor * factor));
    expect(auto.getFactor()).toBeLessThan(0.7);
    play(auto, 120, () => 1000 / 60, heavy.end);
    expect(auto.getFactor()).toBe(1);
  });

  it('gives the sharp image back when resolution makes no difference', () => {
    const auto = createAutoResolution();
    const { changes } = play(auto, 60, () => 1000 / 30);
    expect(changes.map((change) => change.factor)).toEqual([0.85, 0.7, 0.6, 0.5, 1]);
  });

  it('ignores hitches and hidden tabs', () => {
    const auto = createAutoResolution();
    const { changes } = play(auto, 60, (_factor, now) => {
      const frame = Math.round(now / 16.67);
      return frame % 600 === 599 ? 5000 : frame % 50 === 49 ? 120 : 1000 / 60;
    });
    expect(changes).toEqual([]);
  });

  it('starts over at full resolution after a reset', () => {
    const auto = createAutoResolution();
    play(auto, 5, () => 40);
    expect(auto.getFactor()).toBeLessThan(1);
    auto.reset();
    expect(auto.getFactor()).toBe(1);
  });
});
