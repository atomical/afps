import { describe, expect, it } from 'vitest';
import {
  MAX_EXTRAPOLATION_MS,
  MAX_INTERPOLATION_DELAY_MS,
  RemoteTimeline
} from '../../src/net/remote_timeline';
import type { StateSnapshot } from '../../src/net/protocol';

const TICK_MS = 1000 / 60;
const SPEED = 7.5;

const snap = (serverTick: number, overrides: Partial<StateSnapshot> = {}): StateSnapshot => ({
  type: 'StateSnapshot',
  serverTick,
  lastProcessedInputSeq: 0,
  posX: (serverTick * TICK_MS * SPEED) / 1000,
  posY: 0,
  posZ: 0,
  velX: SPEED,
  velY: 0,
  velZ: 0,
  weaponSlot: 0,
  ammoInMag: 0,
  dashCooldown: 0,
  health: 100,
  kills: 0,
  deaths: 0,
  viewYawQ: 0,
  viewPitchQ: 0,
  playerFlags: 0,
  weaponHeatQ: 0,
  loadoutBits: 0,
  clientId: 'a',
  ...overrides
});

const createTimeline = () => {
  const timeline = new RemoteTimeline();
  timeline.setRates(60, 20);
  return timeline;
};

type Arrival = { at: number; snapshot: StateSnapshot };

/** Plays arrivals at 60 fps and returns what was drawn each frame. */
const play = (timeline: RemoteTimeline, arrivals: Arrival[], endMs: number, startMs = 0) => {
  const queue = [...arrivals].sort((a, b) => a.at - b.at);
  const frames: { now: number; tick: number; drawn: StateSnapshot }[] = [];
  for (let now = startMs; now < endMs; now += TICK_MS) {
    while (queue.length > 0 && queue[0]!.at <= now) {
      const next = queue.shift()!;
      timeline.push(next.snapshot, next.at);
    }
    const drawn = timeline.sample(now)[0];
    if (drawn) {
      frames.push({ now, tick: timeline.getRenderTick()!, drawn: drawn.snapshot });
    }
  }
  return frames;
};

const stream = (fromTick: number, toTick: number, delay: (tick: number) => number = () => 40) => {
  const arrivals: Arrival[] = [];
  for (let tick = fromTick; tick <= toTick; tick += 3) {
    arrivals.push({ at: tick * TICK_MS + delay(tick), snapshot: snap(tick) });
  }
  return arrivals;
};

describe('RemoteTimeline', () => {
  it('moves a remote player every frame although snapshots arrive every third frame', () => {
    const frames = play(createTimeline(), stream(3, 300), 5000).filter((frame) => frame.now > 1000);
    const steps = frames.slice(1).map((frame, i) => frame.drawn.posX - frames[i]!.drawn.posX);
    const perFrame = (SPEED * TICK_MS) / 1000;
    expect(Math.min(...steps)).toBeGreaterThan(perFrame * 0.85);
    expect(Math.max(...steps)).toBeLessThan(perFrame * 1.15);
  });

  it('stays smooth and on the true path when arrivals jitter', () => {
    const jitter = (tick: number) => 40 + ((tick * 7919) % 25);
    const frames = play(createTimeline(), stream(3, 600, jitter), 10000).filter((frame) => frame.now > 2000);
    const perFrame = (SPEED * TICK_MS) / 1000;
    frames.slice(1).forEach((frame, i) => {
      expect(frame.drawn.posX - frames[i]!.drawn.posX).toBeGreaterThan(perFrame * 0.8);
      expect(frame.drawn.posX - frames[i]!.drawn.posX).toBeLessThan(perFrame * 1.2);
      expect(frame.drawn.posX).toBeCloseTo((frame.tick * TICK_MS * SPEED) / 1000, 3);
    });
  });

  it('draws only as far behind as the connection needs', () => {
    const delayFor = (delay: (tick: number) => number) => {
      const timeline = createTimeline();
      play(timeline, stream(3, 300, delay), 5000);
      return timeline.clock.getDelayMs();
    };
    expect(delayFor(() => 40)).toBeLessThan(60);
    expect(delayFor((tick) => 40 + ((tick * 7919) % 25))).toBeGreaterThan(70);
    expect(delayFor((tick) => 40 + ((tick * 7919) % 400))).toBe(MAX_INTERPOLATION_DELAY_MS);
  });

  it('extrapolates briefly through a gap, then waits, then rejoins without a jump', () => {
    const arrivals = stream(3, 600).filter(({ snapshot }) => snapshot.serverTick < 150 || snapshot.serverTick > 156);
    const frames = play(createTimeline(), arrivals, 9000).filter((frame) => frame.now > 1000);
    const last = snap(147).posX;
    const held = frames.filter((frame) => frame.tick > 147 && frame.now < 159 * TICK_MS + 40);
    expect(Math.max(...held.map((frame) => frame.drawn.posX))).toBeLessThanOrEqual(
      last + (SPEED * MAX_EXTRAPOLATION_MS) / 1000 + 1e-6
    );
    const steps = frames.slice(1).map((frame, i) => frame.drawn.posX - frames[i]!.drawn.posX);
    expect(Math.max(...steps)).toBeLessThan(0.45);
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
    const end = frames.at(-1)!;
    expect(end.drawn.posX).toBeCloseTo((end.tick * TICK_MS * SPEED) / 1000, 2);
  });

  it('turns through the yaw seam the short way', () => {
    const nearPi = Math.round((179 / 180) * 32767);
    const arrivals = stream(3, 300).map((arrival, i) => ({
      ...arrival,
      snapshot: { ...arrival.snapshot, viewYawQ: i % 2 === 0 ? nearPi : -nearPi, viewPitchQ: i % 2 === 0 ? 0 : 6000 }
    }));
    const frames = play(createTimeline(), arrivals, 5000);
    frames.forEach((frame) => expect(Math.abs(frame.drawn.viewYawQ)).toBeGreaterThanOrEqual(nearPi));
    expect(frames.some((frame) => frame.drawn.viewPitchQ > 1000 && frame.drawn.viewPitchQ < 5000)).toBe(true);
  });

  it('snaps on respawn instead of sliding across the map', () => {
    const arrivals = stream(3, 300).map(({ at, snapshot }) => {
      const tick = snapshot.serverTick;
      const life = tick < 100 ? { posX: 1 } : tick < 200 ? { posX: 1, health: 0 } : { posX: 2.5 };
      return { at, snapshot: { ...snapshot, velX: 0, ...life } };
    });
    const frames = play(createTimeline(), arrivals, 5000);
    expect(new Set(frames.map((frame) => frame.drawn.posX))).toEqual(new Set([1, 2.5]));
    frames.forEach(({ drawn, tick }) => {
      if (tick > 4) {
        expect(drawn.health).toBe(tick >= 201 || tick < 102 ? 100 : 0);
      }
    });
  });

  it('snaps on a teleport', () => {
    const arrivals = stream(3, 300).map(({ at, snapshot }) => ({
      at,
      snapshot: { ...snapshot, velX: 0, posX: snapshot.serverTick < 150 ? 0 : 20 }
    }));
    const xs = play(createTimeline(), arrivals, 5000).map((frame) => frame.drawn.posX);
    xs.forEach((x) => expect(Math.min(Math.abs(x), Math.abs(x - 20))).toBeLessThan(1e-9));
  });

  it('does not overshoot when a player runs into a wall between snapshots', () => {
    const arrivals = stream(3, 300).map(({ at, snapshot }) => ({
      at,
      snapshot: { ...snapshot, posX: Math.min(snapshot.posX, 10), velX: snapshot.posX > 10 ? 0 : SPEED }
    }));
    const xs = play(createTimeline(), arrivals, 5000).map((frame) => frame.drawn.posX);
    expect(Math.max(...xs)).toBeLessThanOrEqual(10 + 1e-9);
  });

  it('uses late snapshots to fill gaps and forgets players who left', () => {
    const timeline = createTimeline();
    timeline.push(snap(3), 90);
    timeline.push(snap(9, { posX: 5, velX: 0 }), 190);
    timeline.push(snap(6, { posX: 5, velX: 0 }), 191);
    expect(timeline.sample(191)).toHaveLength(1);
    expect(timeline.sample(9000)).toHaveLength(0);
    expect(timeline.getDrawn('a')).toBeNull();
  });

  it('replaces repeated snapshots, bounds its memory and ignores anonymous ones', () => {
    const timeline = createTimeline();
    timeline.setRates(0, Number.NaN);
    timeline.push(snap(3, { clientId: undefined }), 10);
    expect(timeline.sample(10)).toHaveLength(0);
    for (let tick = 3; tick < 900; tick += 3) {
      timeline.push(snap(tick), 60);
    }
    timeline.push(snap(897, { posX: 0, velX: 0 }), 60);
    timeline.sample(60);
    // Playback starts before the oldest snapshot still held.
    expect(timeline.getDrawn('a')?.posX).toBeGreaterThan(snap(600).posX);
    timeline.sample(1500);
    expect(timeline.getDrawn('a')?.posX).toBe(0);
  });

  it('snaps rather than glides when a player turns out to be far from the guess', () => {
    const arrivals = stream(3, 600)
      .filter(({ snapshot }) => snapshot.serverTick < 150 || snapshot.serverTick > 170)
      .map(({ at, snapshot }) => ({
        at,
        snapshot: snapshot.serverTick < 150 ? snapshot : { ...snapshot, posX: snapshot.posX - 4 }
      }));
    const frames = play(createTimeline(), arrivals, 5000);
    const resumed = frames.find((frame) => frame.tick > 174)!;
    expect(resumed.drawn.posX).toBeCloseTo((resumed.tick * TICK_MS * SPEED) / 1000 - 4, 1);
  });

  it('runs its clock from the local player alone', () => {
    const timeline = createTimeline();
    expect(timeline.getRenderTick()).toBeNull();
    for (let tick = 3; tick < 100; tick += 3) {
      timeline.observe(tick, tick * TICK_MS);
      timeline.sample(tick * TICK_MS);
    }
    expect(timeline.getRenderTick()).toBeGreaterThan(90);
    expect(timeline.getRenderTick()).toBeLessThan(99);
    timeline.clear();
    expect(timeline.getRenderTick()).toBeNull();
  });

  it('jumps across a match reset, even to a spawn close by', () => {
    const arrivals = Array.from({ length: 30 }, (_, i) => {
      const tick = i * 3;
      return { at: tick * TICK_MS, snapshot: snap(tick, { posX: tick < 45 ? 0 : 2, velX: 0 }) };
    });
    const between = (timeline: RemoteTimeline) =>
      play(timeline, arrivals, 1400).filter(({ drawn }) => drawn.posX > 0 && drawn.posX < 2).length;
    expect(between(createTimeline())).toBeGreaterThan(0);
    const timeline = createTimeline();
    timeline.setResetTick(45);
    expect(between(timeline)).toBe(0);
  });
});
