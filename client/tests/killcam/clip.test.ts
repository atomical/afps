import { describe, expect, it } from 'vitest';
import {
  REPLAY_LEAD_SECONDS,
  REPLAY_TAIL_SECONDS,
  buildKillClip,
  projectilePosition,
  sampleOther,
  sampleTrack
} from '../../src/killcam/clip';
import { KillCamHistory } from '../../src/killcam/history';
import { KillCause } from '../../src/net/protocol';
import { TICK_RATE, batch, makeKill, makeSnapshot, recordTrack, shotTrace } from './helpers';

const dead = (from: number, to = Number.POSITIVE_INFINITY) => (tick: number) => ({
  health: tick >= from && tick < to ? 0 : 100
});

const standardHistory = () => {
  const history = new KillCamHistory();
  recordTrack(history, 'killer', 0, 480, (tick) => ({ posX: tick * 0.05 }));
  recordTrack(history, 'me', 0, 480, dead(300));
  return history;
};

describe('kill clip', () => {
  it('covers the seconds before the kill and a short tail', () => {
    const clip = buildKillClip(standardHistory(), makeKill(), TICK_RATE)!;
    expect(clip.startTick).toBe(300 - REPLAY_LEAD_SECONDS * TICK_RATE);
    expect(clip.endTick).toBe(300 + REPLAY_TAIL_SECONDS * TICK_RATE);
  });

  it('contains nothing about where the killer went after the tail', () => {
    const clip = buildKillClip(standardHistory(), makeKill(), TICK_RATE)!;
    expect(Math.max(...clip.killer.map((s) => s.serverTick))).toBeLessThanOrEqual(clip.endTick);
    for (const track of clip.others.values()) {
      expect(Math.max(...track.map((s) => s.serverTick))).toBeLessThanOrEqual(clip.endTick);
    }
  });

  it('is not affected by later snapshots or by the killer leaving', () => {
    const history = standardHistory();
    const clip = buildKillClip(history, makeKill(), TICK_RATE)!;
    const before = sampleTrack(clip.killer, 290, TICK_RATE);
    history.clear();
    expect(sampleTrack(clip.killer, 290, TICK_RATE)).toEqual(before);
  });

  it('is unavailable for suicides', () => {
    expect(buildKillClip(standardHistory(), makeKill({ killerId: 'me' }), TICK_RATE)).toBeNull();
  });

  it('is unavailable when the killer was never seen or only just appeared', () => {
    expect(buildKillClip(standardHistory(), makeKill({ killerId: 'ghost' }), TICK_RATE)).toBeNull();
    const history = standardHistory();
    recordTrack(history, 'late', 288, 330);
    expect(buildKillClip(history, makeKill({ killerId: 'late' }), TICK_RATE)).toBeNull();
  });

  it('starts later when the killer has only some history', () => {
    const history = standardHistory();
    recordTrack(history, 'recent', 240, 330);
    expect(buildKillClip(history, makeKill({ killerId: 'recent' }), TICK_RATE)!.startTick).toBe(240);
  });

  it('does not look through the killer before they respawned', () => {
    const history = new KillCamHistory();
    recordTrack(history, 'me', 0, 330, dead(300));
    recordTrack(history, 'killer', 0, 330, dead(60, 240));
    expect(buildKillClip(history, makeKill(), TICK_RATE)!.startTick).toBe(240);
  });

  it('stops the camera where the killer died, before or after the kill', () => {
    for (const diedAt of [270, 312]) {
      const history = new KillCamHistory();
      recordTrack(history, 'me', 0, 330, dead(300));
      recordTrack(history, 'killer', 0, 330, dead(diedAt));
      const clip = buildKillClip(history, makeKill({ cause: KillCause.Explosion }), TICK_RATE)!;
      expect(clip.cameraEndTick).toBe(diedAt - 3);
      expect(clip.killer.every((s) => s.health > 0)).toBe(true);
    }
  });

  it('is unavailable when the killer had been dead for a while', () => {
    const history = new KillCamHistory();
    recordTrack(history, 'me', 0, 330, dead(300));
    recordTrack(history, 'killer', 0, 330, dead(195));
    expect(buildKillClip(history, makeKill(), TICK_RATE)).toBeNull();
  });

  it('interpolates yaw the short way round', () => {
    const track = [makeSnapshot('a', 0, { viewYawQ: 32000 }), makeSnapshot('a', 4, { viewYawQ: -32000 })];
    expect(Math.abs(sampleTrack(track, 2, TICK_RATE)!.viewYawQ)).toBeCloseTo(32767, 0);
  });

  it('does not slide a player across a respawn', () => {
    const track = [makeSnapshot('a', 0, { health: 0 }), makeSnapshot('a', 3, { posX: 20 })];
    expect(sampleTrack(track, 2, TICK_RATE)!.posX).toBe(0);
    expect(sampleTrack(track, 3, TICK_RATE)!.posX).toBe(20);
  });

  it('shows the victim where the killer saw them when the lethal shot was rewound', () => {
    const history = new KillCamHistory();
    recordTrack(history, 'killer', 0, 330);
    // Running sideways at 6 m/s. The server rewound the target by 9 ticks.
    recordTrack(history, 'me', 0, 330, (tick) => ({ posX: Math.min(tick, 300) * 0.1, posY: -5, ...dead(300)(tick) }));
    history.recordEvents(batch(300, shotTrace(1, 29.1, -4.5)));
    const clip = buildKillClip(history, makeKill(), TICK_RATE)!;
    expect(clip.aimLagTicks).toBe(9);
    expect(sampleOther(clip, 'me', 300)!.posX).toBeCloseTo(29.1);
    // Falls on the shot, not nine ticks later.
    expect(sampleOther(clip, 'me', 299)!.health).toBeGreaterThan(0);
    expect(sampleOther(clip, 'me', 300)!.health).toBe(0);
  });

  it('assumes no rewind for explosions and for victims standing still', () => {
    const history = standardHistory();
    history.recordEvents(batch(300, shotTrace(1, 0, 0.5)));
    expect(buildKillClip(history, makeKill(), TICK_RATE)!.aimLagTicks).toBe(0);
    expect(buildKillClip(history, makeKill({ cause: KillCause.Explosion }), TICK_RATE)!.aimLagTicks).toBe(0);
  });

  it('merges shot events with their traces and drops copies from the second channel', () => {
    const history = standardHistory();
    const fired = { type: 'ShotFiredFx', shooterId: 'killer', weaponSlot: 0, shotSeq: 1, dryFire: false } as const;
    history.recordEvents(batch(250, fired, shotTrace(1, 1, 1, 1)));
    history.recordEvents(batch(250, shotTrace(1, 1, 1, 1)));
    history.recordEvents(batch(260, { ...fired, shotSeq: 2, dryFire: true }));
    const clip = buildKillClip(history, makeKill(), TICK_RATE)!;
    expect(clip.shots).toHaveLength(1);
    expect(clip.shots[0]!.hit).toMatchObject({ kind: 1, position: { x: 1, y: 1, z: 1 } });
  });

  it('ends a projectile at its impact, even if the reliable copy came before the spawn', () => {
    const history = standardHistory();
    const impact = {
      type: 'ProjectileImpactFx',
      projectileId: 4,
      hitWorld: true,
      targetId: '',
      posXQ: 0,
      posYQ: 0,
      posZQ: 0,
      normalOctX: 0,
      normalOctY: 0,
      surfaceType: 0
    } as const;
    history.recordEvents(batch(300, impact));
    history.recordEvents(
      batch(
        300,
        {
          type: 'ProjectileSpawnFx',
          shooterId: 'killer',
          weaponSlot: 1,
          shotSeq: 3,
          projectileId: 4,
          posXQ: 100,
          posYQ: 0,
          posZQ: 150,
          velXQ: 1000,
          velYQ: 0,
          velZQ: 0,
          ttlQ: 500
        },
        impact
      )
    );
    const clip = buildKillClip(history, makeKill({ cause: KillCause.Explosion }), TICK_RATE)!;
    expect(clip.impacts).toHaveLength(1);
    expect(clip.impacts[0]!.weaponSlot).toBe(1);
    expect(clip.projectiles[0]!.endTick).toBe(300);
  });

  it('places a projectile thrown before the replay starts where it had got to', () => {
    const history = standardHistory();
    history.recordEvents(
      batch(180, {
        type: 'ProjectileSpawnFx',
        shooterId: 'killer',
        weaponSlot: 1,
        shotSeq: 3,
        projectileId: 4,
        posXQ: 100,
        posYQ: 0,
        posZQ: 150,
        velXQ: 1000,
        velYQ: 0,
        velZQ: 0,
        ttlQ: 500
      })
    );
    history.recordEvents(batch(300, { type: 'ProjectileRemoveFx', projectileId: 4 }));
    const clip = buildKillClip(history, makeKill({ cause: KillCause.Explosion }), TICK_RATE)!;
    const projectile = clip.projectiles[0]!;
    expect(projectilePosition(clip, projectile, 240)).toEqual({ x: 11, y: 0, z: 1.5 });
    expect(projectilePosition(clip, projectile, 300)).toBeNull();
  });
});
