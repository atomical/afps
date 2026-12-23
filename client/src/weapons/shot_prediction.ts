import type { StateSnapshot } from '../net/protocol';
import { decodeUnitU16 } from '../net/quantization';
import type { WeaponDefinition } from './config';
import { LOADOUT_BITS, hasLoadoutBit } from './loadout';

type Vec3 = { x: number; y: number; z: number };

const PLAYER_FLAG_RELOADING = 1 << 2;
const PLAYER_FLAG_OVERHEATED = 1 << 4;
// These mirror the server: kWeaponSwitchLockoutSeconds in combat.h, kEnergyHeatPerShot in tick.cpp.
const SWITCH_LOCKOUT_SECONDS = 0.1;
const HEAT_PER_SHOT = 0.06;
const MAX_REMEMBERED_SHOTS = 128;

export const isEnergyWeapon = (weapon: Pick<WeaponDefinition, 'id' | 'sfxProfile'>) =>
  weapon.id.startsWith('ENERGY') || weapon.sfxProfile.startsWith('ENERGY');

/** Which shots draw a tracer. Mirrors should_show_tracer in server/src/tick.cpp. */
export const showsTracer = (weapon: WeaponDefinition, loadoutBits: number, shotSeq: number) => {
  if (weapon.kind !== 'hitscan') {
    return false;
  }
  if (hasLoadoutBit(loadoutBits, LOADOUT_BITS.suppressor)) {
    return shotSeq % 5 === 0;
  }
  return isEnergyWeapon(weapon) || weapon.fireMode === 'SEMI' || shotSeq % 3 === 0;
};

/** Distance along a ray to an upright body, or null when it misses. Y is up; `feet` is the lowest point. */
export const distanceToBody = (origin: Vec3, dir: Vec3, feet: Vec3, radius: number, height: number) => {
  const dx = origin.x - feet.x;
  const dz = origin.z - feet.z;
  const a = dir.x ** 2 + dir.z ** 2;
  const b = dx * dir.x + dz * dir.z;
  const c = dx ** 2 + dz ** 2 - radius ** 2;
  const root = b * b - a * c;
  if (a < 1e-6 || root < 0 || c < 0) {
    return null;
  }
  const distance = (-b - Math.sqrt(root)) / a;
  const y = origin.y + dir.y * distance;
  return distance > 0 && y >= feet.y && y <= feet.y + height ? distance : null;
};

type SlotView = { ammo: number; heat: number; blocked: boolean };
type SentShot = { clientShotSeq: number; slot: number; inputSeq: number };

/**
 * Decides which of the player's own shots can be shown at once, and which server events were already shown.
 * When in doubt a shot is not predicted; it then appears when the server reports it, as every shot used to.
 */
export class ShotPrediction {
  private tickSeconds = 1 / 60;
  /** What the server last said about each weapon. One that was never drawn this life is untouched. */
  private slots = new Map<number, SlotView>();
  private ackedInputSeq = -1;
  private unacknowledged: SentShot[] = [];
  private shown = new Set<number>();
  private readyAt = new Map<number, number>();
  private lastShot: SentShot | null = null;
  private seqOffset = 0;
  private reload: { slot: number; inputSeq: number } | null = null;

  setTickRate(tickRate: number) {
    if (Number.isFinite(tickRate) && tickRate > 0) {
      this.tickSeconds = 1 / tickRate;
    }
  }

  /** The player's own complete snapshots, newest last. */
  observe(snapshot: StateSnapshot) {
    this.ackedInputSeq = Math.max(this.ackedInputSeq, snapshot.lastProcessedInputSeq);
    this.unacknowledged = this.unacknowledged.filter((shot) => shot.inputSeq > this.ackedInputSeq);
    if (snapshot.health <= 0) {
      this.slots.clear();
      return;
    }
    this.slots.set(snapshot.weaponSlot, {
      ammo: snapshot.ammoInMag,
      heat: decodeUnitU16(snapshot.weaponHeatQ),
      blocked: (snapshot.playerFlags & (PLAYER_FLAG_RELOADING | PLAYER_FLAG_OVERHEATED)) !== 0
    });
  }

  /** Call when a reload is requested. Whether it starts is only known once the server has seen this input. */
  requestReload(slot: number, inputSeq: number) {
    this.reload = { slot, inputSeq };
  }

  isReloadPending(slot: number) {
    return this.reload?.slot === slot && this.reload.inputSeq > this.ackedInputSeq;
  }

  /** Everyone starts over with full, ready weapons, as at a match reset. */
  resetWeapons() {
    this.slots.clear();
    this.readyAt.clear();
    this.unacknowledged = [];
    this.lastShot = null;
    this.reload = null;
  }

  /** Call for every shot sent. Returns true when it should be shown now. */
  fire(clientShotSeq: number, slot: number, weapon: WeaponDefinition, inputSeq: number): boolean {
    const allowed = this.canFire(slot, weapon, inputSeq);
    const shot = { clientShotSeq, slot, inputSeq };
    this.unacknowledged.push(shot);
    this.lastShot = shot;
    if (allowed) {
      this.shown.add(clientShotSeq);
      if (this.shown.size > MAX_REMEMBERED_SHOTS) {
        this.shown.delete(this.shown.values().next().value!);
      }
    }
    return allowed;
  }

  /** The number the server will most likely give this shot, which decides its sound and tracer. */
  expectedShotSeq(clientShotSeq: number) {
    return clientShotSeq + this.seqOffset;
  }

  /** Call when the server reports one of our shots, as soon as it arrives. */
  confirm(clientShotSeq: number, shotSeq: number) {
    if (clientShotSeq >= 0) {
      this.seqOffset = shotSeq - clientShotSeq;
    }
  }

  wasShown(clientShotSeq: number | undefined) {
    return clientShotSeq !== undefined && this.shown.has(clientShotSeq);
  }

  private canFire(slot: number, weapon: WeaponDefinition, inputSeq: number) {
    const now = inputSeq * this.tickSeconds;
    const remaining = Math.max(0, (this.readyAt.get(slot) ?? 0) - now);
    if (remaining > this.tickSeconds + 1e-6) {
      return false;
    }
    this.readyAt.set(slot, now + remaining + weapon.cooldownSeconds);
    const last = this.lastShot;
    if (last && last.slot !== slot && (inputSeq - last.inputSeq) * this.tickSeconds <= SWITCH_LOCKOUT_SECONDS) {
      return false;
    }
    const view = this.slots.get(slot);
    if (view?.blocked || this.isReloadPending(slot)) {
      return false;
    }
    const pending = this.unacknowledged.filter((shot) => shot.slot === slot).length;
    if ((view?.ammo ?? weapon.maxAmmoInMag) - pending <= 0) {
      return false;
    }
    return !isEnergyWeapon(weapon) || (view?.heat ?? 0) + pending * HEAT_PER_SHOT < 0.99;
  }
}
