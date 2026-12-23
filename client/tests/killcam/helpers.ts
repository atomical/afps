import type { GameEventBatch, StateSnapshot } from '../../src/net/protocol';
import { KillCause } from '../../src/net/protocol';
import { KillCamHistory } from '../../src/killcam/history';
import type { KillInfo } from '../../src/killcam/clip';

export const TICK_RATE = 60;
export const SNAPSHOT_TICKS = 3;

export const makeSnapshot = (clientId: string, serverTick: number, overrides: Partial<StateSnapshot> = {}): StateSnapshot => ({
  type: 'StateSnapshot',
  serverTick,
  lastProcessedInputSeq: 0,
  clientId,
  posX: 0,
  posY: 0,
  posZ: 0,
  velX: 0,
  velY: 0,
  velZ: 0,
  weaponSlot: 0,
  ammoInMag: 30,
  dashCooldown: 0,
  health: 100,
  kills: 0,
  deaths: 0,
  viewYawQ: 0,
  viewPitchQ: 0,
  playerFlags: 0,
  weaponHeatQ: 0,
  loadoutBits: 0,
  ...overrides
});

export const batch = (serverTick: number, ...events: GameEventBatch['events']): GameEventBatch => ({
  type: 'GameEventBatch',
  serverTick,
  events
});

export const makeKill = (overrides: Partial<KillInfo> = {}): KillInfo => ({
  tick: 300,
  killerId: 'killer',
  victimId: 'me',
  cause: KillCause.Hitscan,
  weaponSlot: 0,
  ...overrides
});

export const shotTrace = (shotSeq: number, hitX: number, hitY: number, hitKind = 2, shooterId = 'killer') =>
  ({
    type: 'ShotTraceFx',
    shooterId,
    weaponSlot: 0,
    shotSeq,
    dirOctX: 0,
    dirOctY: -32767,
    hitDistQ: 1000,
    hitKind,
    surfaceType: 0,
    normalOctX: 0,
    normalOctY: 0,
    showTracer: true,
    hitPosXQ: Math.round(hitX * 100),
    hitPosYQ: Math.round(hitY * 100),
    hitPosZQ: 100
  }) as Extract<GameEventBatch['events'][number], { type: 'ShotTraceFx' }>;

/** Records a player every three ticks. `at` may override the pose per tick. */
export const recordTrack = (
  history: KillCamHistory,
  id: string,
  from: number,
  to: number,
  at: (tick: number) => Partial<StateSnapshot> = () => ({})
) => {
  for (let tick = from; tick <= to; tick += SNAPSHOT_TICKS) {
    history.recordSnapshot(makeSnapshot(id, tick, at(tick)));
  }
};
