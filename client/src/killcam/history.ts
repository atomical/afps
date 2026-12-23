import type { GameEventBatch, StateSnapshot } from '../net/protocol';

type FxEvent = GameEventBatch['events'][number];
export type ReplayFxEvent = Extract<
  FxEvent,
  {
    type:
      | 'ShotFiredFx'
      | 'ShotTraceFx'
      | 'ProjectileSpawnFx'
      | 'ProjectileImpactFx'
      | 'ProjectileRemoveFx'
      | 'AbilityUsedFx';
  }
>;
export type RecordedFxEvent = { tick: number; event: ReplayFxEvent };

export const HISTORY_SECONDS = 5;
export const MAX_TRACKED_PLAYERS = 64;
export const MAX_SAMPLES_PER_PLAYER = 160;
export const MAX_FX_EVENTS = 2048;

const isReplayFx = (event: FxEvent): event is ReplayFxEvent =>
  event.type === 'ShotFiredFx' ||
  event.type === 'ShotTraceFx' ||
  event.type === 'ProjectileSpawnFx' ||
  event.type === 'ProjectileImpactFx' ||
  event.type === 'ProjectileRemoveFx' ||
  event.type === 'AbilityUsedFx';

/** Fixed-capacity queue that overwrites its oldest entry when full. */
class Ring<T> {
  private items: Array<T | undefined>;
  private head = 0;
  private count = 0;

  constructor(capacity: number) {
    this.items = new Array<T | undefined>(capacity).fill(undefined);
  }

  get length() {
    return this.count;
  }

  at(index: number): T {
    return this.items[(this.head + index) % this.items.length] as T;
  }

  push(item: T) {
    if (this.count === this.items.length) {
      this.shift();
    }
    this.items[(this.head + this.count) % this.items.length] = item;
    this.count += 1;
  }

  shift() {
    this.items[this.head] = undefined;
    this.head = (this.head + 1) % this.items.length;
    this.count -= 1;
  }
}

/** The last few seconds of what this client received, kept by reference and bounded in time and count. */
export class KillCamHistory {
  private tracks = new Map<string, Ring<StateSnapshot>>();
  private events = new Ring<RecordedFxEvent>(MAX_FX_EVENTS);
  private tickRate = 60;
  private newestTick = -1;

  setTickRate(tickRate: number) {
    if (Number.isFinite(tickRate) && tickRate > 0) {
      this.tickRate = tickRate;
    }
  }

  get latestTick() {
    return this.newestTick;
  }

  /** Returns false for a snapshot that is not newer than the last one from that player. */
  recordSnapshot(snapshot: StateSnapshot): boolean {
    const id = snapshot.clientId;
    const tick = snapshot.serverTick;
    if (!id || !Number.isFinite(tick)) {
      return false;
    }
    let track = this.tracks.get(id);
    if (track && track.length > 0 && tick <= track.at(track.length - 1).serverTick) {
      return false;
    }
    this.newestTick = Math.max(this.newestTick, tick);
    if (!track) {
      this.evictPlayers();
      track = new Ring<StateSnapshot>(MAX_SAMPLES_PER_PLAYER);
      this.tracks.set(id, track);
    }
    track.push(snapshot);
    const oldest = this.oldestTick();
    while (track.length > 1 && track.at(0).serverTick < oldest) {
      track.shift();
    }
    return true;
  }

  recordEvents(batch: GameEventBatch) {
    if (!Number.isFinite(batch.serverTick)) {
      return;
    }
    for (const event of batch.events) {
      if (isReplayFx(event)) {
        this.events.push({ tick: batch.serverTick, event });
      }
    }
    // Batches arrive on two channels and can be out of order, so this may keep a few old entries longer.
    const oldest = this.oldestTick();
    while (this.events.length > 0 && this.events.at(0).tick < oldest) {
      this.events.shift();
    }
  }

  playerIds() {
    return Array.from(this.tracks.keys());
  }

  samples(id: string, fromTick: number, toTick: number): StateSnapshot[] {
    const track = this.tracks.get(id);
    const result: StateSnapshot[] = [];
    for (let i = 0; track && i < track.length; i += 1) {
      const snapshot = track.at(i);
      if (snapshot.serverTick >= fromTick && snapshot.serverTick <= toTick) {
        result.push(snapshot);
      }
    }
    return result;
  }

  /** Oldest first. */
  fxEvents(toTick: number): RecordedFxEvent[] {
    const result: RecordedFxEvent[] = [];
    for (let i = 0; i < this.events.length; i += 1) {
      const entry = this.events.at(i);
      if (entry.tick <= toTick) {
        result.push(entry);
      }
    }
    return result.sort((a, b) => a.tick - b.tick);
  }

  clear() {
    this.tracks.clear();
    this.events = new Ring<RecordedFxEvent>(MAX_FX_EVENTS);
    this.newestTick = -1;
  }

  private oldestTick() {
    return this.newestTick - HISTORY_SECONDS * this.tickRate;
  }

  private evictPlayers() {
    const oldest = this.oldestTick();
    let stalestId: string | null = null;
    let stalestTick = Number.POSITIVE_INFINITY;
    for (const [id, track] of this.tracks) {
      const lastTick = track.at(track.length - 1).serverTick;
      if (lastTick < oldest) {
        this.tracks.delete(id);
      } else if (lastTick < stalestTick) {
        stalestTick = lastTick;
        stalestId = id;
      }
    }
    if (this.tracks.size >= MAX_TRACKED_PLAYERS && stalestId !== null) {
      this.tracks.delete(stalestId);
    }
  }
}
