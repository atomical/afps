import { describe, expect, it, vi } from 'vitest';
import { createShotSender } from '../../src/net/shot_sender';
import type { FireWeaponRequestMessage } from '../../src/net/protocol';

const shot = (clientShotSeq: number): FireWeaponRequestMessage => ({
  type: 'FireWeaponRequest',
  clientShotSeq,
  weaponSlot: 0,
  originX: 0,
  originY: 0,
  originZ: 0,
  dirX: 0,
  dirY: -1,
  dirZ: 0
});

describe('shot sender', () => {
  it('repeats each shot with the next two inputs, unchanged', () => {
    const send = vi.fn();
    const sender = createShotSender(send);
    sender.resend();
    sender.fire(shot(1));
    sender.resend();
    sender.fire(shot(2));
    sender.resend();
    sender.resend();
    sender.resend();

    expect(send.mock.calls.map(([request]) => request.clientShotSeq)).toEqual([1, 1, 2, 1, 2, 2]);
  });
});
