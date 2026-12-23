import { describe, expect, it } from 'vitest';
import type { StateSnapshot } from '../../src/net/protocol';
import { WEAPON_DEFS, type WeaponDefinition } from '../../src/weapons/config';
import { LOADOUT_BITS } from '../../src/weapons/loadout';
import { ShotPrediction, distanceToBody, showsTracer } from '../../src/weapons/shot_prediction';

const RELOADING = 1 << 2;
const OVERHEATED = 1 << 4;
const rifle = { ...WEAPON_DEFS[0]!, cooldownSeconds: 0.1, maxAmmoInMag: 30 } as WeaponDefinition;
const energy = { ...rifle, id: 'ENERGY_RIFLE', maxAmmoInMag: 100 } as WeaponDefinition;

const own = (overrides: Partial<StateSnapshot> = {}) =>
  ({ health: 100, weaponSlot: 0, ammoInMag: 30, playerFlags: 0, weaponHeatQ: 0, lastProcessedInputSeq: 0, ...overrides }) as StateSnapshot;

describe('shot prediction', () => {
  it('shows a normal shot once and recognises the server event for it', () => {
    const shots = new ShotPrediction();
    shots.observe(own());
    expect(shots.fire(1, 0, rifle, 10)).toBe(true);
    expect(shots.wasShown(1)).toBe(true);
    expect(shots.wasShown(2)).toBe(false);
    expect(shots.wasShown(undefined)).toBe(false);
  });

  it('shows the first shot of a life with a weapon not drawn before', () => {
    expect(new ShotPrediction().fire(1, 3, rifle, 10)).toBe(true);
  });

  it('refuses shots inside the cooldown, with the same one tick tolerance as the server', () => {
    const shots = new ShotPrediction();
    expect(shots.fire(1, 0, rifle, 10)).toBe(true);
    expect(shots.fire(2, 0, rifle, 14)).toBe(false);
    expect(shots.fire(3, 0, rifle, 15)).toBe(true);
    // The tick gained is owed: 12 ticks for two shots.
    expect(shots.fire(4, 0, rifle, 20)).toBe(false);
    expect(shots.fire(5, 0, rifle, 21)).toBe(true);
  });

  it('waits for the server after a reload is requested, for that weapon only', () => {
    const shots = new ShotPrediction();
    shots.observe(own({ ammoInMag: 12, lastProcessedInputSeq: 9 }));
    shots.requestReload(0, 10);
    expect(shots.isReloadPending(0)).toBe(true);
    expect(shots.fire(1, 0, rifle, 11)).toBe(false);
    expect(shots.fire(2, 1, rifle, 30)).toBe(true);
    // The server has seen the key and no reload is running, as with a full magazine.
    shots.observe(own({ lastProcessedInputSeq: 10 }));
    expect(shots.isReloadPending(0)).toBe(false);
    expect(shots.fire(3, 0, rifle, 50)).toBe(true);
  });

  it('starts with full, ready weapons after a match reset', () => {
    const shots = new ShotPrediction();
    shots.observe(own({ ammoInMag: 0 }));
    shots.requestReload(0, 9);
    expect(shots.fire(1, 0, rifle, 10)).toBe(false);
    shots.resetWeapons();
    expect(shots.fire(2, 0, rifle, 11)).toBe(true);
  });

  it('counts shots the server has not processed yet against the magazine', () => {
    const shots = new ShotPrediction();
    shots.observe(own({ ammoInMag: 2, lastProcessedInputSeq: 9 }));
    expect(shots.fire(1, 0, rifle, 10)).toBe(true);
    expect(shots.fire(2, 0, rifle, 16)).toBe(true);
    expect(shots.fire(3, 0, rifle, 22)).toBe(false);
    // A snapshot that includes the first two must not count them twice.
    shots.observe(own({ ammoInMag: 1, lastProcessedInputSeq: 22 }));
    expect(shots.fire(4, 0, rifle, 40)).toBe(true);
    expect(shots.fire(5, 0, rifle, 46)).toBe(false);
  });

  it('refuses while empty, reloading, or overheated', () => {
    for (const state of [{ ammoInMag: 0 }, { playerFlags: RELOADING }, { playerFlags: OVERHEATED }]) {
      const shots = new ShotPrediction();
      shots.observe(own(state));
      expect(shots.fire(1, 0, rifle, 10)).toBe(false);
      shots.observe(own({ lastProcessedInputSeq: 20 }));
      expect(shots.fire(2, 0, rifle, 40)).toBe(true);
    }
  });

  it('stops when its own unprocessed shots would overheat an energy weapon', () => {
    const shots = new ShotPrediction();
    shots.observe(own({ ammoInMag: 100, weaponHeatQ: Math.round(0.9 * 65535) }));
    expect(shots.fire(1, 0, energy, 10)).toBe(true);
    expect(shots.fire(2, 0, energy, 16)).toBe(true);
    expect(shots.fire(3, 0, energy, 22)).toBe(false);
  });

  it('refuses during the lockout after firing another weapon', () => {
    const shots = new ShotPrediction();
    expect(shots.fire(1, 0, rifle, 10)).toBe(true);
    expect(shots.fire(2, 1, rifle, 15)).toBe(false);
    expect(shots.fire(3, 1, rifle, 30)).toBe(true);
  });

  it('starts every life with full magazines', () => {
    const shots = new ShotPrediction();
    shots.observe(own({ ammoInMag: 0 }));
    shots.observe(own({ health: 0, ammoInMag: 0 }));
    expect(shots.fire(1, 0, rifle, 100)).toBe(true);
  });

  it('follows the numbering of the server, which skips refused shots', () => {
    const shots = new ShotPrediction();
    expect(shots.expectedShotSeq(4)).toBe(4);
    shots.confirm(7, 5);
    expect(shots.expectedShotSeq(8)).toBe(6);
    shots.confirm(-1, 90);
    expect(shots.expectedShotSeq(8)).toBe(6);
  });

  it('draws tracers on the same shots as the server', () => {
    const auto = { ...rifle, kind: 'hitscan', fireMode: 'FULL_AUTO' } as WeaponDefinition;
    const drawn = (weapon: WeaponDefinition, bits = 0) =>
      [1, 2, 3, 4, 5, 6].filter((seq) => showsTracer(weapon, bits, seq));
    expect(drawn(auto)).toEqual([3, 6]);
    expect(drawn(auto, LOADOUT_BITS.suppressor)).toEqual([5]);
    expect(drawn({ ...auto, fireMode: 'SEMI' })).toHaveLength(6);
    expect(drawn({ ...auto, id: 'ENERGY_X' })).toHaveLength(6);
    expect(drawn({ ...auto, kind: 'projectile' })).toEqual([]);
  });

  it('ends a tracer at the first body in its way', () => {
    const eye = { x: 0, y: 1.6, z: 0 };
    const ahead = { x: 0, y: 0, z: -1 };
    expect(distanceToBody(eye, ahead, { x: 0, y: 0, z: -10 }, 0.5, 1.7)).toBeCloseTo(9.5);
    expect(distanceToBody(eye, ahead, { x: 1, y: 0, z: -10 }, 0.5, 1.7)).toBeNull();
    expect(distanceToBody(eye, ahead, { x: 0, y: 3, z: -10 }, 0.5, 1.7)).toBeNull();
    expect(distanceToBody(eye, ahead, { x: 0, y: 0, z: 10 }, 0.5, 1.7)).toBeNull();
  });
});
