import type { GameEventBatch } from './protocol';

export interface GameEventQueueStats {
  receivedBatches: number;
  receivedEvents: number;
  enqueuedBatches: number;
  enqueuedEvents: number;
  drainedBatches: number;
  drainedEvents: number;
  lateBatches: number;
  lateEvents: number;
  droppedBatches: number;
  droppedEvents: number;
}

export interface GameEventQueueOptions {
  tickRate?: number;
  graceMs?: number;
  maxBufferedTicks?: number;
}

type QueuedBatch = {
  batch: GameEventBatch;
  receivedAtMs: number;
};

const DEFAULT_TICK_RATE = 60;
const DEFAULT_GRACE_MS = 150;
const DEFAULT_MAX_BUFFERED_TICKS = 180;
// A frame that takes longer than the grace period would otherwise swallow the player's own shots.
const OWN_FEEDBACK_GRACE_MS = 1000;

const clampInt = (value: number, min: number, max: number) => {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, Math.floor(value)));
};

const isFiniteNumber = (value: number) => Number.isFinite(value);

const cloneStats = (stats: GameEventQueueStats): GameEventQueueStats => ({ ...stats });

const isPickupEvent = (event: GameEventBatch['events'][number]) =>
  event.type === 'PickupSpawnedFx' || event.type === 'PickupTakenFx';

// Feedback the player is waiting for: their own shots, their hits and who was killed.
const isOwnFeedback = (event: GameEventBatch['events'][number], localClientId: string | null) =>
  event.type === 'HitConfirmedFx' ||
  event.type === 'KillFeedFx' ||
  (localClientId !== null && 'shooterId' in event && event.shooterId === localClientId);

const filterEvents = (
  batch: GameEventBatch,
  keep: (event: GameEventBatch['events'][number]) => boolean
): GameEventBatch | null => {
  const events = batch.events.filter(keep);
  return events.length > 0 ? { ...batch, events } : null;
};

export class GameEventQueue {
  private tickRate = DEFAULT_TICK_RATE;
  private graceMs = DEFAULT_GRACE_MS;
  private graceTicks = 0;
  private maxBufferedTicks = DEFAULT_MAX_BUFFERED_TICKS;
  private byTick = new Map<number, QueuedBatch[]>();
  private overdue: GameEventBatch[] = [];
  private lastDrainedTick: number | null = null;
  private localClientId: string | null = null;
  private stats: GameEventQueueStats = {
    receivedBatches: 0,
    receivedEvents: 0,
    enqueuedBatches: 0,
    enqueuedEvents: 0,
    drainedBatches: 0,
    drainedEvents: 0,
    lateBatches: 0,
    lateEvents: 0,
    droppedBatches: 0,
    droppedEvents: 0
  };

  constructor(options: GameEventQueueOptions = {}) {
    if (isFiniteNumber(options.tickRate) && options.tickRate > 0) {
      this.tickRate = Math.floor(options.tickRate);
    }
    if (isFiniteNumber(options.graceMs) && options.graceMs >= 0) {
      this.graceMs = options.graceMs;
    }
    if (isFiniteNumber(options.maxBufferedTicks) && options.maxBufferedTicks > 0) {
      this.maxBufferedTicks = Math.floor(options.maxBufferedTicks);
    }
    this.recomputeGraceTicks();
  }

  setTickRate(tickRate: number) {
    if (!isFiniteNumber(tickRate) || tickRate <= 0) {
      return;
    }
    this.tickRate = Math.floor(tickRate);
    this.recomputeGraceTicks();
  }

  setLocalClientId(clientId: string | null) {
    this.localClientId = clientId;
  }

  getStats(): GameEventQueueStats {
    return cloneStats(this.stats);
  }

  clear() {
    this.byTick.clear();
    this.overdue = [];
    this.lastDrainedTick = null;
  }

  push(batch: GameEventBatch, receivedAtMs: number, renderTick: number | null) {
    const tick = clampInt(batch.serverTick, 0, Number.MAX_SAFE_INTEGER);
    this.stats.receivedBatches += 1;
    this.stats.receivedEvents += batch.events.length;

    if (this.lastDrainedTick !== null && tick <= this.lastDrainedTick) {
      const referenceTick =
        typeof renderTick === 'number' && Number.isFinite(renderTick) ? Math.floor(renderTick) : this.lastDrainedTick;
      const lateByTicks = referenceTick - tick;
      if (lateByTicks <= this.graceTicks) {
        this.stats.lateBatches += 1;
        this.stats.lateEvents += batch.events.length;
        return [batch];
      }
      const kept = this.discard(batch, referenceTick);
      if (!kept) {
        return [];
      }
      this.stats.lateBatches += 1;
      this.stats.lateEvents += kept.events.length;
      return [kept];
    }

    const entry: QueuedBatch = { batch, receivedAtMs };
    const list = this.byTick.get(tick);
    if (list) {
      list.push(entry);
    } else {
      this.byTick.set(tick, [entry]);
    }
    this.stats.enqueuedBatches += 1;
    this.stats.enqueuedEvents += batch.events.length;

    this.prune(renderTick);
    return [];
  }

  drain(renderTick: number | null) {
    if (typeof renderTick !== 'number' || !Number.isFinite(renderTick)) {
      return [];
    }
    const targetTick = clampInt(renderTick, 0, Number.MAX_SAFE_INTEGER);

    if (this.lastDrainedTick !== null && targetTick < this.lastDrainedTick) {
      this.dropQueuedOlderThan(Number.POSITIVE_INFINITY, targetTick);
      this.lastDrainedTick = null;
    }

    if (this.lastDrainedTick === null) {
      this.lastDrainedTick = targetTick - this.graceTicks - 1;
    }

    if (targetTick <= this.lastDrainedTick) {
      return this.takeOverdue();
    }

    const minAllowedTick = targetTick - this.graceTicks;
    this.dropQueuedOlderThan(minAllowedTick, targetTick);
    this.lastDrainedTick = Math.max(this.lastDrainedTick, minAllowedTick - 1);

    const due = this.takeOverdue();
    for (let tick = this.lastDrainedTick + 1; tick <= targetTick; tick += 1) {
      const queued = this.byTick.get(tick);
      if (queued) {
        for (const entry of queued) {
          due.push(entry.batch);
          this.stats.drainedBatches += 1;
          this.stats.drainedEvents += entry.batch.events.length;
        }
        this.byTick.delete(tick);
      }
    }
    this.lastDrainedTick = targetTick;
    this.prune(renderTick);
    return due;
  }

  private recomputeGraceTicks() {
    const tickSeconds = 1 / Math.max(1, this.tickRate);
    const graceSeconds = this.graceMs / 1000;
    this.graceTicks = Math.max(0, Math.ceil(graceSeconds / tickSeconds));
  }

  private takeOverdue() {
    const batches = this.overdue;
    this.overdue = [];
    this.stats.drainedBatches += batches.length;
    for (const batch of batches) {
      this.stats.drainedEvents += batch.events.length;
    }
    return batches;
  }

  /** Drops effects that are too late to show and returns the events that still have to be applied. */
  private discard(batch: GameEventBatch, currentTick: number) {
    const lateMs = ((currentTick - batch.serverTick) / Math.max(1, this.tickRate)) * 1000;
    const kept = filterEvents(
      batch,
      (event) =>
        // Pickups change persistent world state, so they count however late they are.
        isPickupEvent(event) || (lateMs <= OWN_FEEDBACK_GRACE_MS && isOwnFeedback(event, this.localClientId))
    );
    if (!kept) {
      this.stats.droppedBatches += 1;
    }
    this.stats.droppedEvents += batch.events.length - (kept?.events.length ?? 0);
    return kept;
  }

  private dropQueuedOlderThan(minTick: number, currentTick: number) {
    const kept: GameEventBatch[] = [];
    for (const [tick, entries] of this.byTick.entries()) {
      if (tick >= minTick) {
        continue;
      }
      this.byTick.delete(tick);
      for (const entry of entries) {
        const remaining = this.discard(entry.batch, currentTick);
        if (remaining) {
          kept.push(remaining);
        }
      }
    }
    // Batches can be queued out of tick order; apply what is left oldest first.
    kept.sort((a, b) => a.serverTick - b.serverTick);
    this.overdue.push(...kept);
  }

  private prune(renderTick: number | null) {
    const renderAnchor =
      typeof renderTick === 'number' && Number.isFinite(renderTick) ? Math.floor(renderTick) : null;
    const anchorTick = this.lastDrainedTick ?? renderAnchor;
    if (anchorTick === null) {
      return;
    }
    const minTick = anchorTick - this.maxBufferedTicks;
    this.dropQueuedOlderThan(minTick, anchorTick);
  }
}
