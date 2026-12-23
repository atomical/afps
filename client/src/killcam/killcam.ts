import type { GameEventBatch, StateSnapshot } from '../net/protocol';
import { KillCause } from '../net/protocol';
import type { ViewOverride } from '../types';
import { WEAPON_DEFS } from '../weapons/config';
import {
  MIN_REPLAY_LEAD_SECONDS,
  REPLAY_LEAD_SECONDS,
  REPLAY_TAIL_SECONDS,
  buildKillClip,
  type KillInfo
} from './clip';
import { KillCamHistory } from './history';
import type { KillCamOverlay } from './overlay';
import type { ReplayStage } from './stage';

/** Must match kRespawnDelaySeconds in server/src/combat.h. Only used to fit the replay; respawn ends it anyway. */
export const RESPAWN_DELAY_SECONDS = 3;
/** Time on the normal death view first, so it is clear that you died. Also lets the last snapshots arrive. */
export const INTRO_SECONDS = 0.5;
const RESPAWN_MARGIN_SECONDS = 0.1;
/** How long to hold the last frame when no respawn arrives. */
const MAX_HOLD_SECONDS = 1.5;
const WARM_INTERVAL_MS = 2000;

export const describeKillWeapon = (cause: KillCause, weaponSlot: number): string | null => {
  switch (cause) {
    case KillCause.Shockwave:
      return 'Shockwave';
    case KillCause.Hitscan:
    case KillCause.Explosion:
      return WEAPON_DEFS[weaponSlot]?.displayName ?? null;
    default:
      return null;
  }
};

export interface KillCamOptions {
  stage: ReplayStage;
  overlay: KillCamOverlay;
  enabled: boolean;
  resolvePlayerName: (id: string) => string;
  /** Called with the view when a replay starts and with null the moment it ends. */
  onViewChange: (view: ViewOverride | null) => void;
}

type Phase = 'alive' | 'dead' | 'playing' | 'finished';

export type KillCam = ReturnType<typeof createKillCam>;

export const createKillCam = ({ stage, overlay, enabled, resolvePlayerName, onViewChange }: KillCamOptions) => {
  const history = new KillCamHistory();
  const warmedAt = new Map<string, number>();
  let isEnabled = enabled;
  let isSuspended = false;
  let localId: string | null = null;
  let tickRate = 60;
  let phase: Phase = 'alive';
  let kill: KillInfo | null = null;
  let lastAliveTick = -1;
  let diedAtMs = 0;
  let latestTickAtMs = 0;
  let startedAtMs = 0;
  let startTick = 0;
  let endTick = 0;

  const end = (next: Phase, nowMs: number) => {
    const wasPlaying = phase === 'playing';
    phase = next;
    if (wasPlaying) {
      stage.stop(nowMs);
      overlay.hide();
      onViewChange(null);
    }
  };

  const start = (lead: number, nowMs: number) => {
    const clip = buildKillClip(history, kill!, tickRate, lead);
    if (!clip) {
      phase = 'finished';
      return;
    }
    phase = 'playing';
    startedAtMs = nowMs;
    startTick = clip.startTick;
    endTick = clip.endTick;
    stage.start(clip);
    overlay.show(resolvePlayerName(clip.kill.killerId), describeKillWeapon(clip.kill.cause, clip.kill.weaponSlot));
    onViewChange(stage.render(startTick, 0, nowMs));
  };

  const tryStart = (nowMs: number) => {
    // The kill event and the first dead snapshot arrive on different channels, in either order.
    if (!isEnabled || !kill || kill.tick <= lastAliveTick || nowMs - diedAtMs < INTRO_SECONDS * 1000) {
      return;
    }
    const nowTick = history.latestTick + ((nowMs - latestTickAtMs) / 1000) * tickRate;
    const untilRespawn = RESPAWN_DELAY_SECONDS - (nowTick - kill.tick) / tickRate;
    const lead = Math.min(REPLAY_LEAD_SECONDS, untilRespawn - RESPAWN_MARGIN_SECONDS - REPLAY_TAIL_SECONDS);
    if (lead < MIN_REPLAY_LEAD_SECONDS) {
      phase = 'finished';
      return;
    }
    start(lead, nowMs);
  };

  return {
    isActive: () => phase === 'playing',
    setEnabled: (next: boolean, nowMs: number) => {
      isEnabled = next;
      if (!next && phase === 'playing') {
        end('finished', nowMs);
      }
    },
    /** While suspended no replay runs or starts, and deaths in that time never get one. */
    setSuspended: (next: boolean, nowMs: number) => {
      isSuspended = next;
      if (next && (phase === 'dead' || phase === 'playing')) {
        end('finished', nowMs);
      }
    },
    setLocalClientId: (id: string | null) => {
      localId = id;
    },
    setTickRate: (rate: number) => {
      if (Number.isFinite(rate) && rate > 0) {
        tickRate = rate;
        history.setTickRate(rate);
      }
    },
    recordSnapshot: (snapshot: StateSnapshot, nowMs: number) => {
      const previousTick = history.latestTick;
      if (!history.recordSnapshot(snapshot)) {
        return;
      }
      if (history.latestTick > previousTick) {
        latestTickAtMs = nowMs;
      }
      const id = snapshot.clientId!;
      if (isEnabled && phase !== 'playing' && nowMs - (warmedAt.get(id) ?? -Infinity) >= WARM_INTERVAL_MS) {
        warmedAt.set(id, nowMs);
        stage.warm(snapshot, nowMs);
      }
      if (id !== localId) {
        return;
      }
      if (snapshot.health > 0) {
        lastAliveTick = snapshot.serverTick;
        if (phase !== 'alive') {
          end('alive', nowMs);
        }
      } else if (phase === 'alive') {
        phase = isSuspended ? 'finished' : 'dead';
        diedAtMs = nowMs;
      }
    },
    /** Call as batches arrive, not when they are played: a replay needs the tick, not the live timing. */
    recordEvents: (batch: GameEventBatch) => {
      history.recordEvents(batch);
      for (const event of batch.events) {
        if (event.type === 'KillFeedFx' && event.victimId === localId) {
          kill = {
            tick: batch.serverTick,
            killerId: event.killerId,
            victimId: event.victimId,
            cause: event.cause,
            weaponSlot: event.weaponSlot
          };
        }
      }
    },
    /** Skips this death's replay, whether it is running or about to start. */
    skip: (nowMs: number) => {
      if (phase === 'dead' || phase === 'playing') {
        end('finished', nowMs);
      }
    },
    /** Advances the replay. Returns the view to draw, or null for the live one. */
    update: (deltaSeconds: number, nowMs: number): ViewOverride | null => {
      if (phase === 'dead') {
        tryStart(nowMs);
      }
      if (phase !== 'playing') {
        return null;
      }
      const tick = startTick + ((nowMs - startedAtMs) / 1000) * tickRate;
      if (tick > endTick + MAX_HOLD_SECONDS * tickRate) {
        end('finished', nowMs);
        return null;
      }
      return stage.render(Math.min(tick, endTick), deltaSeconds, nowMs);
    },
    /** Forgets everything. Ticks from another session cannot be compared with these. */
    reset: (nowMs: number) => {
      end('alive', nowMs);
      history.clear();
      warmedAt.clear();
      stage.clear(nowMs);
      localId = null;
      kill = null;
      lastAliveTick = -1;
    },
    setProfile: stage.setProfile,
    setCatalog: stage.setCatalog,
    setNameplatesVisible: stage.setNameplatesVisible
  };
};
