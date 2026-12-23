import {
  SNAPSHOT_MASK_POS_X,
  SNAPSHOT_MASK_POS_Y,
  SNAPSHOT_MASK_POS_Z,
  SNAPSHOT_MASK_VEL_X,
  SNAPSHOT_MASK_VEL_Y,
  SNAPSHOT_MASK_VEL_Z,
  SNAPSHOT_MASK_WEAPON_SLOT,
  SNAPSHOT_MASK_AMMO_IN_MAG,
  SNAPSHOT_MASK_DASH_COOLDOWN,
  SNAPSHOT_MASK_HEALTH,
  SNAPSHOT_MASK_KILLS,
  SNAPSHOT_MASK_DEATHS,
  SNAPSHOT_MASK_VIEW_YAW_Q,
  SNAPSHOT_MASK_VIEW_PITCH_Q,
  SNAPSHOT_MASK_PLAYER_FLAGS,
  SNAPSHOT_MASK_WEAPON_HEAT_Q,
  SNAPSHOT_MASK_LOADOUT_BITS,
  SNAPSHOT_MASK_GRAPPLE,
  type SnapshotMessage,
  type StateSnapshot,
  type StateSnapshotDelta
} from './protocol';

const MOVING_MASK = SNAPSHOT_MASK_POS_X | SNAPSHOT_MASK_POS_Y;

export class SnapshotDecoder {
  private baseByClient: Map<string, StateSnapshot> = new Map();
  // Newest state per client, to complete a delta whose keyframe was lost.
  private latestByClient: Map<string, StateSnapshot> = new Map();
  private readonly defaultKey = '__default__';

  reset() {
    this.baseByClient.clear();
    this.latestByClient.clear();
  }

  apply(message: StateSnapshot): StateSnapshot;
  apply(message: StateSnapshotDelta): StateSnapshot | null;
  apply(message: SnapshotMessage): StateSnapshot | null {
    if (message.type === 'StateSnapshot') {
      const key = message.clientId ?? this.defaultKey;
      const base = this.baseByClient.get(key);
      // A keyframe delivered out of order must not replace the one current deltas refer to.
      if (!base || message.serverTick >= base.serverTick) {
        this.baseByClient.set(key, message);
      }
      this.remember(key, message);
      return message;
    }
    let key = message.clientId ?? this.defaultKey;
    let base = this.baseByClient.get(key);
    if (!base && !message.clientId && this.baseByClient.size === 1) {
      const [onlyKey, onlyBase] = this.baseByClient.entries().next().value as [string, StateSnapshot];
      key = onlyKey;
      base = onlyBase;
    }
    if (!base) {
      return null;
    }
    const partial = message.baseTick !== base.serverTick;
    if (partial) {
      // Fields in a delta are absolute, so a moving player's position is still usable without the
      // keyframe. A player who is not moving has nothing in the delta to place them with.
      const latest = this.latestByClient.get(key);
      if (!latest || message.serverTick <= latest.serverTick || (message.mask & MOVING_MASK) !== MOVING_MASK) {
        return null;
      }
      base = latest;
    }

    const mask = message.mask;
    const snapshot: StateSnapshot = {
      type: 'StateSnapshot',
      serverTick: message.serverTick,
      lastProcessedInputSeq: message.lastProcessedInputSeq,
      posX: mask & SNAPSHOT_MASK_POS_X ? (message.posX ?? base.posX) : base.posX,
      posY: mask & SNAPSHOT_MASK_POS_Y ? (message.posY ?? base.posY) : base.posY,
      posZ: mask & SNAPSHOT_MASK_POS_Z ? (message.posZ ?? base.posZ) : base.posZ,
      velX: mask & SNAPSHOT_MASK_VEL_X ? (message.velX ?? base.velX) : base.velX,
      velY: mask & SNAPSHOT_MASK_VEL_Y ? (message.velY ?? base.velY) : base.velY,
      velZ: mask & SNAPSHOT_MASK_VEL_Z ? (message.velZ ?? base.velZ) : base.velZ,
      weaponSlot:
        mask & SNAPSHOT_MASK_WEAPON_SLOT ? (message.weaponSlot ?? base.weaponSlot) : base.weaponSlot,
      ammoInMag:
        mask & SNAPSHOT_MASK_AMMO_IN_MAG ? (message.ammoInMag ?? base.ammoInMag) : base.ammoInMag,
      dashCooldown: mask & SNAPSHOT_MASK_DASH_COOLDOWN ? (message.dashCooldown ?? base.dashCooldown) : base.dashCooldown,
      health: mask & SNAPSHOT_MASK_HEALTH ? (message.health ?? base.health) : base.health,
      kills: mask & SNAPSHOT_MASK_KILLS ? (message.kills ?? base.kills) : base.kills,
      deaths: mask & SNAPSHOT_MASK_DEATHS ? (message.deaths ?? base.deaths) : base.deaths,
      viewYawQ:
        mask & SNAPSHOT_MASK_VIEW_YAW_Q ? (message.viewYawQ ?? base.viewYawQ) : base.viewYawQ,
      viewPitchQ:
        mask & SNAPSHOT_MASK_VIEW_PITCH_Q ? (message.viewPitchQ ?? base.viewPitchQ) : base.viewPitchQ,
      playerFlags:
        mask & SNAPSHOT_MASK_PLAYER_FLAGS ? (message.playerFlags ?? base.playerFlags) : base.playerFlags,
      weaponHeatQ:
        mask & SNAPSHOT_MASK_WEAPON_HEAT_Q ? (message.weaponHeatQ ?? base.weaponHeatQ) : base.weaponHeatQ,
      loadoutBits:
        mask & SNAPSHOT_MASK_LOADOUT_BITS ? (message.loadoutBits ?? base.loadoutBits) : base.loadoutBits,
      grappleXQ: mask & SNAPSHOT_MASK_GRAPPLE ? (message.grappleXQ ?? base.grappleXQ) : base.grappleXQ,
      grappleYQ: mask & SNAPSHOT_MASK_GRAPPLE ? (message.grappleYQ ?? base.grappleYQ) : base.grappleYQ,
      grappleZQ: mask & SNAPSHOT_MASK_GRAPPLE ? (message.grappleZQ ?? base.grappleZQ) : base.grappleZQ,
      clientId: message.clientId ?? base.clientId
    };
    if (partial) {
      snapshot.partial = true;
    }
    this.remember(key, snapshot);
    return snapshot;
  }

  private remember(key: string, snapshot: StateSnapshot) {
    const latest = this.latestByClient.get(key);
    if (!latest || snapshot.serverTick > latest.serverTick) {
      this.latestByClient.set(key, snapshot);
    }
  }
}
