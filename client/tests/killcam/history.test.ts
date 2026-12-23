import { describe, expect, it } from 'vitest';
import {
  HISTORY_SECONDS,
  KillCamHistory,
  MAX_FX_EVENTS,
  MAX_SAMPLES_PER_PLAYER,
  MAX_TRACKED_PLAYERS
} from '../../src/killcam/history';
import { TICK_RATE, batch, makeSnapshot, recordTrack, shotTrace } from './helpers';

describe('kill cam history', () => {
  it('keeps only the last few seconds of each player', () => {
    const history = new KillCamHistory();
    recordTrack(history, 'a', 0, 3000);
    const samples = history.samples('a', 0, 3000);
    expect(samples[0]!.serverTick).toBeGreaterThanOrEqual(3000 - HISTORY_SECONDS * TICK_RATE);
    expect(samples.at(-1)!.serverTick).toBe(3000);
  });

  it('caps samples even when snapshots come far faster than usual', () => {
    const history = new KillCamHistory();
    for (let i = 0; i < 1000; i += 1) {
      history.recordSnapshot(makeSnapshot('a', 100 + i * 0.01));
    }
    expect(history.samples('a', 0, 1000)).toHaveLength(MAX_SAMPLES_PER_PLAYER);
  });

  it('rejects duplicate and reordered snapshots', () => {
    const history = new KillCamHistory();
    expect(history.recordSnapshot(makeSnapshot('a', 10))).toBe(true);
    expect(history.recordSnapshot(makeSnapshot('a', 10))).toBe(false);
    expect(history.recordSnapshot(makeSnapshot('a', 7))).toBe(false);
    expect(history.samples('a', 0, 100)).toHaveLength(1);
  });

  it('forgets departed players and caps how many it follows', () => {
    const history = new KillCamHistory();
    history.recordSnapshot(makeSnapshot('gone', 1));
    history.recordSnapshot(makeSnapshot('here', 1000));
    history.recordSnapshot(makeSnapshot('new', 1000));
    expect(history.playerIds()).toEqual(['here', 'new']);
    for (let i = 0; i < MAX_TRACKED_PLAYERS * 2; i += 1) {
      history.recordSnapshot(makeSnapshot(`p${i}`, 1001));
    }
    expect(history.playerIds()).toHaveLength(MAX_TRACKED_PLAYERS);
  });

  it('caps effects, drops old ones, and ignores events a replay does not need', () => {
    const history = new KillCamHistory();
    history.recordEvents(batch(1, { type: 'ReloadFx', shooterId: 'a', weaponSlot: 0 }));
    expect(history.fxEvents(10)).toHaveLength(0);
    for (let i = 0; i < MAX_FX_EVENTS + 50; i += 1) {
      history.recordEvents(batch(5, shotTrace(i, 0, 0)));
    }
    expect(history.fxEvents(10)).toHaveLength(MAX_FX_EVENTS);
    history.recordSnapshot(makeSnapshot('a', 1000));
    history.recordEvents(batch(1000, shotTrace(1, 0, 0)));
    expect(history.fxEvents(1000)).toHaveLength(1);
  });
});
