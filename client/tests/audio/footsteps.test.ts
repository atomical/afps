import { describe, expect, it, vi } from 'vitest';
import { MAX_LOUDER_STEPS, MAX_STEP_VOICES, createFootsteps } from '../../src/audio/footsteps';
import { resolveNearMissPosition } from '../../src/audio/near_miss';

const setup = () => {
  const play = vi.fn((..._args: [string, { x: number; y: number; z: number }, { volume: number; playbackRate: number }]) => true);
  const steps = createFootsteps({ play, getListener: () => ({ x: 0, y: 1.6, z: 0 }) });
  const at = (clientId: string, distance: number, nowMs = 0, gait: 'walk' | 'sprint' | 'crouch' = 'walk') =>
    steps.step({ clientId, gait, position: { x: distance, y: 1.6, z: 0 } }, nowMs);
  return { play, at };
};

describe('footsteps of others', () => {
  it('plays at the foot, louder and lower for a sprint and quiet for a crouch', () => {
    const { play, at } = setup();
    at('a', 3, 0, 'crouch');
    at('b', 3, 0, 'walk');
    at('c', 3, 0, 'sprint');
    const [crouch, walk, sprint] = play.mock.calls.map(([, , options]) => options);
    expect(play.mock.calls[0]![1]).toEqual({ x: 3, y: 1.6, z: 0 });
    expect(walk!.volume / crouch!.volume).toBeGreaterThan(2.5);
    expect(sprint!.volume / walk!.volume).toBeGreaterThan(1.4);
    expect(sprint!.playbackRate).toBeLessThan(walk!.playbackRate);
    expect(crouch!.playbackRate).toBeGreaterThan(walk!.playbackRate);
    // The player's own steps play at 0.6.
    expect(sprint!.volume).toBeLessThan(0.6);
  });

  it.each([
    ['crouch', 6],
    ['walk', 18],
    ['sprint', 28]
  ] as const)('carries a %s step %d m', (gait, range) => {
    const { at } = setup();
    expect(at('a', range - 0.1, 0, gait)).toBe(true);
    expect(at('b', range + 0.1, 0, gait)).toBe(false);
  });

  it('keeps a crowd to a few voices and lets a nearer player through', () => {
    const { play, at } = setup();
    for (let i = 0; i < 30; i += 1) {
      at(`far-${i}`, 10);
    }
    expect(play).toHaveBeenCalledTimes(MAX_LOUDER_STEPS);
    expect(at('near', 2)).toBe(true);
    for (let i = 0; i < 30; i += 1) {
      at(`closer-${i}`, 1.9 - i * 0.01);
    }
    expect(play.mock.calls.length).toBeLessThanOrEqual(MAX_STEP_VOICES);
    expect(at('later', 10, 200)).toBe(true);
  });

  it('drops a second step of the same player that follows impossibly fast', () => {
    const { at } = setup();
    expect(at('a', 3, 0)).toBe(true);
    expect(at('a', 3, 60)).toBe(false);
    expect(at('a', 3, 200)).toBe(true);
  });
});

describe('near miss position', () => {
  const listener = { x: 0, y: 1.6, z: 0 };
  it('is one metre away, on the side the shot passes and towards the shooter', () => {
    const position = resolveNearMissPosition({ x: 1, y: 1.6, z: -20 }, { x: 1, y: 1.6, z: 20 }, listener);
    expect(position.x).toBeGreaterThan(0.5);
    expect(position.z).toBeLessThan(-0.5);
    expect(Math.hypot(position.x, position.y - 1.6, position.z)).toBeCloseTo(1);
  });
  it('comes from the shooter when the path is unknown or runs through the head', () => {
    const from = { x: -10, y: 1.6, z: 0 };
    for (const to of [from, { x: 10, y: 1.6, z: 0 }]) {
      const position = resolveNearMissPosition(from, to, listener);
      expect(position.x).toBeCloseTo(-1);
      expect(position.z).toBeCloseTo(0);
    }
  });
});
