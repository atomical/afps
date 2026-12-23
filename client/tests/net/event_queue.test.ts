import { describe, expect, it } from 'vitest';
import { GameEventQueue } from '../../src/net/event_queue';
import type { GameEventBatch } from '../../src/net/protocol';

const makeBatch = (serverTick: number, events = 1): GameEventBatch => ({
  type: 'GameEventBatch',
  serverTick,
  events: Array.from({ length: events }, (_, index) => ({
    type: 'VentFx',
    shooterId: `shooter-${serverTick}-${index}`,
    weaponSlot: 0
  }))
});

describe('GameEventQueue', () => {
  it('clamps invalid server ticks to zero', () => {
    const queue = new GameEventQueue();
    queue.push(makeBatch(Number.NaN), 0, null);
    const drained = queue.drain(0);
    expect(drained).toHaveLength(1);
    expect(drained[0]?.serverTick).toBe(Number.NaN);
  });

  it('defaults invalid constructor options', () => {
    const queue = new GameEventQueue({
      tickRate: Number.NaN,
      graceMs: -5,
      maxBufferedTicks: 0
    });
    queue.drain(10);

    const late = queue.push(makeBatch(1), 0, 10);
    expect(late).toHaveLength(1);
  });

  it('enqueues batches and drains them in tick order', () => {
    const queue = new GameEventQueue({ tickRate: 10, graceMs: 200 });

    expect(queue.getStats()).toEqual(
      expect.objectContaining({ receivedBatches: 0, drainedBatches: 0, droppedBatches: 0 })
    );

    const immediate = queue.push(makeBatch(2, 2), 1000, null);
    queue.push(makeBatch(1), 900, null);
    queue.push(makeBatch(1), 950, null);
    expect(immediate).toEqual([]);

    // Draining with a non-number does nothing.
    expect(queue.drain(null)).toEqual([]);

    const drained = queue.drain(2.9);
    expect(drained.map((batch) => batch.serverTick)).toEqual([1, 1, 2]);

    const stats = queue.getStats();
    expect(stats.receivedBatches).toBe(3);
    expect(stats.receivedEvents).toBe(4);
    expect(stats.enqueuedBatches).toBe(3);
    expect(stats.enqueuedEvents).toBe(4);
    expect(stats.drainedBatches).toBe(3);
    expect(stats.drainedEvents).toBe(4);

    // Returned stats are cloned.
    stats.receivedBatches = 0;
    expect(queue.getStats().receivedBatches).toBe(3);
  });

  it('spawns late events within grace and drops events that are too old', () => {
    const queue = new GameEventQueue({ tickRate: 20, graceMs: 150 });
    queue.drain(10);

    const withinGrace = queue.push(makeBatch(10), 0, 10.8);
    expect(withinGrace).toHaveLength(1);

    const tooOld = queue.push(makeBatch(0, 2), 0, 20);
    expect(tooOld).toEqual([]);

    const stats = queue.getStats();
    expect(stats.lateBatches).toBe(1);
    expect(stats.lateEvents).toBe(1);
    expect(stats.droppedBatches).toBe(1);
    expect(stats.droppedEvents).toBe(2);
  });

  it('uses last drained tick when render tick is missing for late batches', () => {
    const queue = new GameEventQueue({ tickRate: 20, graceMs: 150 });
    queue.drain(10);

    const withinGrace = queue.push(makeBatch(10), 0, null);
    expect(withinGrace).toHaveLength(1);
  });

  it('drops queued ticks that fall outside the grace window when draining', () => {
    const queue = new GameEventQueue({ tickRate: 60, graceMs: 150 });
    // Drain a small baseline so lastDrainedTick is established.
    queue.drain(0);

    queue.push(makeBatch(1), 0, 0);
    queue.push(makeBatch(2), 0, 0);
    queue.push(makeBatch(3), 0, 0);

    const drained = queue.drain(20);
    expect(drained).toEqual([]);
    const stats = queue.getStats();
    expect(stats.droppedBatches).toBe(3);
    expect(stats.drainedBatches).toBe(0);
  });

  const makePickupBatch = (serverTick: number, type: 'PickupSpawnedFx' | 'PickupTakenFx'): GameEventBatch => ({
    type: 'GameEventBatch',
    serverTick,
    events: [
      { type: 'VentFx', shooterId: 'shooter', weaponSlot: 0 },
      type === 'PickupTakenFx'
        ? { type, pickupId: 7, serverTick }
        : { type, pickupId: 7, kind: 1, posXQ: 0, posYQ: 0, posZQ: 0, weaponSlot: 0, amount: 25 }
    ]
  });
  const summarize = (batches: GameEventBatch[]) =>
    batches.map((batch) => [batch.serverTick, ...batch.events.map((event) => event.type)]);

  it('delivers pickups queued long before the first render tick', () => {
    const queue = new GameEventQueue();
    queue.push(makePickupBatch(1000, 'PickupSpawnedFx'), 0, null);
    expect(summarize(queue.drain(1015))).toEqual([[1000, 'PickupSpawnedFx']]);
    expect(queue.drain(1016)).toEqual([]);
  });

  it('delivers stale pickup changes in tick order after a stall', () => {
    const queue = new GameEventQueue();
    queue.drain(10);
    queue.push(makePickupBatch(100, 'PickupTakenFx'), 0, 10);
    queue.push(makePickupBatch(50, 'PickupSpawnedFx'), 0, 10);
    queue.push(makeBatch(60), 0, 10);
    queue.push(makeBatch(300), 0, 10);
    expect(summarize(queue.drain(300))).toEqual([
      [50, 'PickupSpawnedFx'],
      [100, 'PickupTakenFx'],
      [300, 'VentFx']
    ]);
    expect(queue.getStats()).toEqual(
      expect.objectContaining({ droppedBatches: 1, droppedEvents: 3, drainedBatches: 3, drainedEvents: 3 })
    );
  });

  it('delivers pickup changes that arrive too late for effects', () => {
    const queue = new GameEventQueue();
    queue.drain(100);
    expect(summarize(queue.push(makePickupBatch(20, 'PickupTakenFx'), 0, 100))).toEqual([[20, 'PickupTakenFx']]);
  });

  it('keeps queued pickup changes when the render tick moves backwards', () => {
    const queue = new GameEventQueue();
    queue.drain(50);
    queue.push(makePickupBatch(55, 'PickupTakenFx'), 0, 50);
    expect(summarize(queue.drain(10))).toEqual([[55, 'PickupTakenFx']]);
  });

  it('keeps pickup changes pruned before the first drain', () => {
    const queue = new GameEventQueue({ maxBufferedTicks: 1 });
    queue.push(makePickupBatch(1, 'PickupTakenFx'), 0, 100);
    expect(summarize(queue.drain(100))).toEqual([[1, 'PickupTakenFx']]);
  });

  it('prunes buffered ticks based on the current render tick', () => {
    const queue = new GameEventQueue({ maxBufferedTicks: 1 });
    queue.push(makeBatch(0), 0, 10);

    expect(queue.drain(0)).toEqual([]);
    expect(queue.getStats()).toEqual(
      expect.objectContaining({ enqueuedBatches: 1, droppedBatches: 1 })
    );
  });

  it('skips pruning when no render tick is available', () => {
    const queue = new GameEventQueue({ maxBufferedTicks: 1 });
    queue.push(makeBatch(1), 0, null);

    expect(queue.getStats().droppedBatches).toBe(0);
  });

  it('clears the queue when render tick moves backwards', () => {
    const queue = new GameEventQueue();
    // Establish the initial render tick.
    expect(queue.drain(5)).toEqual([]);
    queue.push(makeBatch(6), 0, 6);
    expect(queue.drain(6)).toHaveLength(1);
    queue.push(makeBatch(7), 0, 7);

    // Tick went backwards; queue is cleared and will not emit the old batch.
    const drained = queue.drain(2);
    expect(drained).toEqual([]);
    const afterClear = queue.push(makeBatch(3), 0, 2);
    expect(afterClear).toEqual([]);
    expect(queue.drain(3)).toHaveLength(1);
  });

  it('ignores invalid tickRate updates', () => {
    const queue = new GameEventQueue({ tickRate: 10 });
    queue.setTickRate(Number.NaN);
    queue.setTickRate(0);

    queue.push(makeBatch(1), 0, null);
    expect(queue.drain(1)).toHaveLength(1);
  });

  it('recomputes grace ticks when tick rate changes', () => {
    const queue = new GameEventQueue({ tickRate: 60, graceMs: 150 });
    queue.drain(10);

    queue.setTickRate(10);

    // Now the grace window is small enough that this becomes too old.
    const lateImmediate = queue.push(makeBatch(7), 0, 10);
    expect(lateImmediate).toEqual([]);
    expect(queue.getStats().droppedBatches).toBe(1);
  });

  it('does nothing when draining the same tick twice', () => {
    const queue = new GameEventQueue();
    queue.drain(5);
    expect(queue.drain(5)).toEqual([]);
  });

  const shots = (serverTick: number): GameEventBatch => ({
    type: 'GameEventBatch',
    serverTick,
    events: ['me', 'them'].map((shooterId) => ({
      type: 'ShotFiredFx' as const,
      shooterId,
      weaponSlot: 0,
      shotSeq: serverTick,
      dryFire: false
    }))
  });
  const shooters = (batches: GameEventBatch[]) =>
    batches.flatMap((batch) => batch.events.map((event) => ('shooterId' in event ? event.shooterId : event.type)));

  it("still shows the player's own shots after a long frame", () => {
    const queue = new GameEventQueue({ tickRate: 60 });
    queue.setLocalClientId('me');
    queue.drain(100);
    queue.push(shots(102), 0, 100);
    // 250 ms without a frame: other players' effects are stale by now.
    expect(shooters(queue.drain(115))).toEqual(['me']);
    expect(shooters(queue.push(shots(103), 0, 115))).toEqual(['me']);
    // Not after a whole second, when they would look like new shots.
    queue.push(shots(120), 0, 115);
    expect(queue.drain(181)).toEqual([]);
  });

  it('keeps hit and kill confirmations that would otherwise be too late', () => {
    const queue = new GameEventQueue({ tickRate: 60 });
    queue.drain(100);
    const late: GameEventBatch = {
      type: 'GameEventBatch',
      serverTick: 80,
      events: [
        { type: 'HitConfirmedFx', targetId: 'them', damage: 10, killed: true },
        { type: 'KillFeedFx', killerId: 'me', victimId: 'them', cause: 1, weaponSlot: 0 },
        { type: 'NearMissFx', shooterId: 'them', shotSeq: 1, strength: 1 }
      ]
    };
    expect(queue.push(late, 0, 100)[0]?.events.map((event) => event.type)).toEqual(['HitConfirmedFx', 'KillFeedFx']);
  });
});
