import { describe, expect, it } from 'vitest';
import { ViewSmoother } from '../../src/net/view_smoother';

const TICK_MS = 1000 / 60;
const SPEED = 5;

/** Runs at 5 m/s with ticks up to 4 ms late, drawing at 144 fps. */
const run = (smoother: ViewSmoother, startMs: number, endMs: number, base = 0) => {
  const drawn: number[] = [];
  let tick = Math.ceil(startMs / TICK_MS);
  for (let now = startMs; now < endMs; now += 1000 / 144) {
    while (tick * TICK_MS + ((tick * 7) % 5) <= now) {
      smoother.step({ x: base + (tick * TICK_MS * SPEED) / 1000, y: 0, z: 0 }, tick * TICK_MS + ((tick * 7) % 5));
      tick += 1;
    }
    const position = smoother.sample(now);
    if (position) {
      drawn.push(position.x);
    }
  }
  return drawn;
};

const steps = (values: number[]) => values.slice(1).map((value, i) => value - values[i]!);

describe('ViewSmoother', () => {
  it('moves the camera evenly on every frame between ticks', () => {
    const perFrame = SPEED / 144;
    for (const step of steps(run(new ViewSmoother(), 0, 2000)).slice(20)) {
      expect(step).toBeGreaterThan(perFrame * 0.6);
      expect(step).toBeLessThan(perFrame * 1.4);
    }
  });

  it('keeps its tick rate when given an unusable one', () => {
    const smoother = new ViewSmoother();
    smoother.setTickRate(30);
    smoother.setTickRate(0);
    smoother.step({ x: 0, y: 0, z: 0 }, 0);
    smoother.step({ x: 1, y: 0, z: 0 }, 1000 / 30);
    expect(smoother.sample(1000 / 20)!.x).toBeCloseTo(0.5);
  });

  it('eases a correction in instead of jumping', () => {
    const smoother = new ViewSmoother();
    const before = run(smoother, 0, 1000).at(-1)!;
    const head = (59 * TICK_MS * SPEED) / 1000;
    smoother.correct({ x: head + 0.3, y: 0, z: 0 });
    expect(Math.abs(smoother.sample(1000)!.x - before)).toBeLessThan(0.1);
    const after = run(smoother, 1000, 2000, 0.3);
    expect(Math.max(...steps(after))).toBeLessThan(SPEED / 144 + 0.03);
    expect(after.at(-1)! - 0.3).toBeCloseTo(SPEED * 2, 0);
  });

  it('jumps straight to a respawn and forgets an old session', () => {
    const smoother = new ViewSmoother();
    expect(smoother.sample(0)).toBeNull();
    smoother.correct({ x: 1, y: 2, z: 3 });
    expect(smoother.sample(0)).toEqual({ x: 1, y: 2, z: 3 });
    smoother.correct({ x: 20, y: 2, z: 0 });
    expect(smoother.sample(1)).toEqual({ x: 20, y: 2, z: 0 });
    smoother.reset();
    expect(smoother.sample(2)).toBeNull();
  });

  it('does not dip below the ground on landing', () => {
    const smoother = new ViewSmoother();
    smoother.step({ x: 0, y: 0, z: 0.1 }, 0);
    smoother.step({ x: 0, y: 0, z: 0 }, TICK_MS);
    expect(smoother.sample(TICK_MS * 2.2)!.z).toBe(0);
  });
});
