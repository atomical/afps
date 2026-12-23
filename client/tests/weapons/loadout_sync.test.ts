import { describe, expect, it, vi } from 'vitest';
import { createLoadoutSync } from '../../src/weapons/loadout_sync';

describe('loadout sync', () => {
  it('resends a lost request until a snapshot shows it', () => {
    const send = vi.fn();
    const sync = createLoadoutSync(send);
    sync.observe(0, 0);
    expect(send).not.toHaveBeenCalled();

    sync.request(5, 1000);
    sync.observe(0, 1050);
    expect(send).toHaveBeenCalledTimes(1);
    sync.observe(0, 1500);
    expect(send.mock.calls).toEqual([[5], [5]]);

    for (let now = 1550; now < 10_000; now += 50) {
      sync.observe(5, now);
    }
    sync.observe(undefined, 10_000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('gives up when the server never reports the requested bits', () => {
    const send = vi.fn();
    const sync = createLoadoutSync(send);
    sync.request(0xff, 0);
    for (let now = 0; now < 60_000; now += 50) {
      sync.observe(0x1f, now);
    }
    expect(send).toHaveBeenCalledTimes(10);

    sync.request(1, 60_000);
    sync.observe(0x1f, 60_500);
    expect(send).toHaveBeenCalledTimes(12);
  });

  it('is not fooled by a stale snapshot that matches by chance', () => {
    const send = vi.fn();
    const sync = createLoadoutSync(send);
    sync.request(2, 0);
    sync.request(1, 10);
    sync.observe(1, 20);
    sync.observe(2, 600);
    expect(send.mock.calls).toEqual([[2], [1], [1]]);
  });
});
