import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KillClip } from '../../src/killcam/clip';
import {
  INTRO_SECONDS,
  RESPAWN_DELAY_SECONDS,
  createKillCam,
  describeKillWeapon
} from '../../src/killcam/killcam';
import type { ReplayStage } from '../../src/killcam/stage';
import { KillCause } from '../../src/net/protocol';
import type { StateSnapshot } from '../../src/net/protocol';
import type { ViewOverride } from '../../src/types';
import { WEAPON_DEFS } from '../../src/weapons/config';
import { SNAPSHOT_TICKS, TICK_RATE, batch, makeKill, makeSnapshot } from './helpers';

const KILL_TICK = 300;
const msAt = (tick: number) => (tick * 1000) / TICK_RATE;
const FRAME_MS = 1000 / 60;

const setup = (enabled = true) => {
  const view = { yaw: 0 } as ViewOverride;
  const stage = {
    warm: vi.fn(),
    start: vi.fn((_clip: KillClip) => {}),
    render: vi.fn((_tick: number, _dt: number, _now: number) => view),
    stop: vi.fn(),
    clear: vi.fn(),
    setProfile: vi.fn(),
    setCatalog: vi.fn(),
    setNameplatesVisible: vi.fn()
  };
  const overlay = { show: vi.fn(), hide: vi.fn(), setSkipKey: vi.fn() };
  const onViewChange = vi.fn();
  const killCam = createKillCam({
    stage: stage as unknown as ReplayStage,
    overlay,
    enabled,
    resolvePlayerName: (id) => `name:${id}`,
    onViewChange
  });
  killCam.setLocalClientId('me');
  killCam.setTickRate(TICK_RATE);

  /** Runs the server and the render loop from one tick to another, in real time. */
  const run = (
    from: number,
    to: number,
    pose: (id: string, tick: number) => Partial<StateSnapshot> | null = () => ({})
  ) => {
    for (let tick = from; tick < to; tick += 1) {
      if (tick % SNAPSHOT_TICKS === 0) {
        for (const id of ['killer', 'me']) {
          const overrides = pose(id, tick);
          if (overrides) {
            killCam.recordSnapshot(makeSnapshot(id, tick, overrides), msAt(tick));
          }
        }
      }
      killCam.update(FRAME_MS / 1000, msAt(tick));
    }
  };
  const kill = (tick = KILL_TICK, killerId = 'killer') => {
    const { cause, weaponSlot } = makeKill();
    killCam.recordEvents(batch(tick, { type: 'KillFeedFx', killerId, victimId: 'me', cause, weaponSlot }));
  };
  const deadFrom = (tick: number, until = tick + RESPAWN_DELAY_SECONDS * TICK_RATE) => (id: string, at: number) =>
    id === 'me' && at >= tick && at < until ? { health: 0 } : {};
  return { killCam, stage, overlay, onViewChange, run, kill, deadFrom, view };
};

describe('kill cam', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('shows the death view first, then the replay, and ends the moment the player respawns', () => {
    const dead = t.deadFrom(KILL_TICK);
    t.run(0, KILL_TICK);
    t.kill();
    t.run(KILL_TICK, KILL_TICK + INTRO_SECONDS * TICK_RATE - 1, dead);
    expect(t.killCam.isActive()).toBe(false);
    t.run(KILL_TICK + INTRO_SECONDS * TICK_RATE - 1, KILL_TICK + 40, dead);
    expect(t.killCam.isActive()).toBe(true);
    expect(t.overlay.show).toHaveBeenCalledWith('name:killer', WEAPON_DEFS[0]!.displayName);
    expect(t.onViewChange).toHaveBeenLastCalledWith(t.view);

    t.run(KILL_TICK + 40, KILL_TICK + 180, dead);
    expect(t.killCam.isActive()).toBe(true);
    // The replay got through the kill and its tail before the respawn.
    const clip = t.stage.start.mock.calls[0]![0];
    expect(t.stage.render.mock.calls.at(-1)![0]).toBe(clip.endTick);
    expect(t.stage.render.mock.calls.at(-1)![1]).toBeGreaterThan(0);

    t.killCam.recordSnapshot(makeSnapshot('me', KILL_TICK + 180), msAt(KILL_TICK + 180));
    expect(t.killCam.isActive()).toBe(false);
    expect(t.stage.stop).toHaveBeenCalledTimes(1);
    expect(t.overlay.hide).toHaveBeenCalled();
    expect(t.onViewChange).toHaveBeenLastCalledWith(null);
  });

  it('plays at normal speed', () => {
    t.run(0, KILL_TICK);
    t.kill();
    t.run(KILL_TICK, KILL_TICK + 100, t.deadFrom(KILL_TICK));
    const ticks = t.stage.render.mock.calls.map(([tick]) => tick);
    expect(ticks.at(-1)! - ticks.at(-2)!).toBeCloseTo(1);
  });

  it('waits for the kill event when the dead snapshot arrives first, and shortens the replay to fit', () => {
    const dead = t.deadFrom(KILL_TICK);
    t.run(0, KILL_TICK + 60, dead);
    expect(t.stage.start).not.toHaveBeenCalled();
    t.kill();
    t.run(KILL_TICK + 60, KILL_TICK + 64, dead);
    const clip = t.stage.start.mock.calls[0]![0];
    const playTicks = clip.endTick - clip.startTick;
    expect(playTicks).toBeLessThan(RESPAWN_DELAY_SECONDS * TICK_RATE - 60);
  });

  it('keeps the death view when the kill event is too late or missing', () => {
    const dead = t.deadFrom(KILL_TICK);
    t.run(0, KILL_TICK + 150, dead);
    t.kill();
    t.run(KILL_TICK + 150, KILL_TICK + 200, dead);
    expect(t.stage.start).not.toHaveBeenCalled();
  });

  it.each([
    ['a suicide', 'me'],
    ['a killer never seen', 'ghost']
  ])('keeps the death view for %s', (_name, killerId) => {
    t.run(0, KILL_TICK);
    t.kill(KILL_TICK, killerId);
    t.run(KILL_TICK, KILL_TICK + 180, t.deadFrom(KILL_TICK));
    expect(t.stage.start).not.toHaveBeenCalled();
    expect(t.onViewChange).not.toHaveBeenCalled();
  });

  it('keeps playing when the killer dies or leaves during the replay', () => {
    const dead = t.deadFrom(KILL_TICK);
    t.run(0, KILL_TICK);
    t.kill();
    t.run(KILL_TICK, KILL_TICK + 60, dead);
    t.run(KILL_TICK + 60, KILL_TICK + 90, (id, tick) => (id === 'killer' ? { health: 0 } : dead(id, tick)));
    t.run(KILL_TICK + 90, KILL_TICK + 170, (id, tick) => (id === 'killer' ? null : dead(id, tick)));
    expect(t.killCam.isActive()).toBe(true);
    expect(t.stage.start).toHaveBeenCalledTimes(1);
  });

  it('replays the second death, not the first, when dying again soon after respawning', () => {
    const first = t.deadFrom(KILL_TICK);
    const secondTick = KILL_TICK + 180 + 48;
    const second = t.deadFrom(secondTick);
    t.run(0, KILL_TICK);
    t.kill();
    t.run(KILL_TICK, secondTick, first);
    // The dead snapshot is first; the old kill must not be mistaken for this one.
    t.run(secondTick, secondTick + 36, second);
    expect(t.stage.start).toHaveBeenCalledTimes(1);
    t.kill(secondTick);
    t.run(secondTick + 36, secondTick + 40, second);
    expect(t.stage.start).toHaveBeenCalledTimes(2);
    expect(t.stage.start.mock.calls[1]![0].kill.tick).toBe(secondTick);
  });

  it('can be skipped while running, and does not come back for that death', () => {
    const dead = t.deadFrom(KILL_TICK);
    t.run(0, KILL_TICK);
    t.kill();
    t.run(KILL_TICK, KILL_TICK + 60, dead);
    t.killCam.skip(msAt(KILL_TICK + 60));
    expect(t.killCam.isActive()).toBe(false);
    expect(t.onViewChange).toHaveBeenLastCalledWith(null);
    t.run(KILL_TICK + 60, KILL_TICK + 180, dead);
    expect(t.stage.start).toHaveBeenCalledTimes(1);
  });

  it('can be skipped before it starts, and skipping while alive does nothing', () => {
    t.run(0, KILL_TICK);
    t.killCam.skip(msAt(KILL_TICK));
    t.kill();
    t.run(KILL_TICK, KILL_TICK + 10, t.deadFrom(KILL_TICK));
    t.killCam.skip(msAt(KILL_TICK + 10));
    t.run(KILL_TICK + 10, KILL_TICK + 180, t.deadFrom(KILL_TICK));
    expect(t.stage.start).not.toHaveBeenCalled();

    const again = KILL_TICK + 400;
    t.run(KILL_TICK + 180, again);
    t.killCam.skip(msAt(again));
    t.kill(again);
    t.run(again, again + 60, t.deadFrom(again));
    expect(t.stage.start).toHaveBeenCalledTimes(1);
  });

  it('does nothing when turned off, and stops when turned off during a replay', () => {
    const off = setup(false);
    off.run(0, KILL_TICK);
    off.kill();
    off.run(KILL_TICK, KILL_TICK + 180, off.deadFrom(KILL_TICK));
    expect(off.stage.start).not.toHaveBeenCalled();
    expect(off.stage.warm).not.toHaveBeenCalled();

    t.run(0, KILL_TICK);
    t.kill();
    t.run(KILL_TICK, KILL_TICK + 60, t.deadFrom(KILL_TICK));
    t.killCam.setEnabled(false, msAt(KILL_TICK + 60));
    expect(t.killCam.isActive()).toBe(false);
    expect(t.stage.stop).toHaveBeenCalled();
  });

  it('does not run into or start during match results, and works again afterwards', () => {
    const dead = t.deadFrom(KILL_TICK);
    t.run(0, KILL_TICK);
    t.kill();
    t.run(KILL_TICK, KILL_TICK + 40, dead);
    expect(t.killCam.isActive()).toBe(true);
    t.killCam.setSuspended(true, msAt(KILL_TICK + 40));
    expect(t.killCam.isActive()).toBe(false);
    expect(t.onViewChange).toHaveBeenLastCalledWith(null);
    t.killCam.setSuspended(false, msAt(KILL_TICK + 41));
    t.run(KILL_TICK + 41, KILL_TICK + 200, dead);
    expect(t.stage.start).toHaveBeenCalledTimes(1);

    t.run(KILL_TICK + 200, 600);
    // The final kill: its snapshot can arrive after the results do.
    t.killCam.setSuspended(true, msAt(600));
    t.kill(600);
    t.run(600, 612, t.deadFrom(600));
    t.killCam.setSuspended(false, msAt(612));
    t.run(612, 780, t.deadFrom(600));
    expect(t.stage.start).toHaveBeenCalledTimes(1);

    t.run(780, 900);
    t.kill(900);
    t.run(900, 940, t.deadFrom(900));
    expect(t.stage.start).toHaveBeenCalledTimes(2);
  });

  it('ends on a session reset and forgets the old ticks', () => {
    t.run(0, KILL_TICK);
    t.kill();
    t.run(KILL_TICK, KILL_TICK + 60, t.deadFrom(KILL_TICK));
    t.killCam.reset(msAt(KILL_TICK + 60));
    expect(t.killCam.isActive()).toBe(false);
    expect(t.stage.clear).toHaveBeenCalled();

    // The new server starts counting from zero.
    t.killCam.setLocalClientId('me');
    t.run(0, 150);
    t.kill(150);
    t.run(150, 190, t.deadFrom(150));
    expect(t.stage.start.mock.calls.at(-1)![0].kill.tick).toBe(150);
  });

  it('gives up on a held last frame when no respawn arrives', () => {
    t.run(0, KILL_TICK);
    t.kill();
    t.run(KILL_TICK, KILL_TICK + 60, t.deadFrom(KILL_TICK));
    t.run(KILL_TICK + 60, KILL_TICK + 400, () => null);
    expect(t.killCam.isActive()).toBe(false);
  });

  it('jumps ahead after a hidden tab, and is over if the respawn happened meanwhile', () => {
    const dead = t.deadFrom(KILL_TICK);
    t.run(0, KILL_TICK);
    t.kill();
    t.run(KILL_TICK, KILL_TICK + 36, dead);
    t.killCam.update(1, msAt(KILL_TICK + 96));
    const ticks = t.stage.render.mock.calls.map(([tick]) => tick);
    expect(ticks.at(-1)! - ticks.at(-2)!).toBeGreaterThan(55);
    // Snapshots are still received while hidden, but no frames are drawn.
    t.killCam.recordSnapshot(makeSnapshot('me', KILL_TICK + 180), msAt(KILL_TICK + 180));
    expect(t.killCam.update(1, msAt(KILL_TICK + 240))).toBeNull();
  });

  it('does not start a replay late when the tab was hidden for most of the death', () => {
    t.run(0, KILL_TICK);
    t.kill();
    t.killCam.recordSnapshot(makeSnapshot('me', KILL_TICK, { health: 0 }), msAt(KILL_TICK));
    t.killCam.update(2.5, msAt(KILL_TICK + 150));
    expect(t.stage.start).not.toHaveBeenCalled();
  });

  it('names the weapon from the kill event', () => {
    expect(describeKillWeapon(KillCause.Explosion, 1)).toBe(WEAPON_DEFS[1]!.displayName);
    expect(describeKillWeapon(KillCause.Shockwave, 0)).toBe('Shockwave');
    expect(describeKillWeapon(KillCause.Unknown, 0)).toBeNull();
    expect(describeKillWeapon(KillCause.Hitscan, 200)).toBeNull();
  });
});
