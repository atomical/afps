import { describe, expect, it, vi } from 'vitest';
import * as flatbuffers from 'flatbuffers';
import { __test, createInputSender } from '../../src/net/input_sender';
import { decodeEnvelope, MessageType } from '../../src/net/protocol';
import { InputCmd } from '../../src/net/fbs/afps/protocol/input-cmd';
import { FakeDataChannel } from './fakes';
import type { InputSampler } from '../../src/input/sampler';

const createSampler = (sampleOverride?: Partial<ReturnType<InputSampler['sample']>>): InputSampler => ({
  takeLook: () => ({ x: 0, y: 0 }),
  sample: () => ({
    moveX: 0,
    moveY: 0,
    lookDeltaX: 0,
    lookDeltaY: 0,
    jump: false,
    fire: false,
    sprint: false,
    dash: false,
    grapple: false,
    shield: false,
    shockwave: false,
    weaponSlot: 0,
    ...sampleOverride
  }),
  setBindings: () => {},
  reset: () => {},
  dispose: () => {}
});

describe('input sender', () => {
  it('sends input commands and increments sequence', () => {
    const channel = new FakeDataChannel('afps_unreliable');
    channel.readyState = 'open';
    const sampler = createSampler({ moveX: 1 });
    const onSend = vi.fn();
    let msgSeq = 0;

    const sender = createInputSender({
      channel,
      sampler,
      onSend,
      nextMessageSeq: () => {
        msgSeq += 1;
        return msgSeq;
      },
      getServerSeqAck: () => 0
    });
    expect(sender.sendOnce()).toBe(true);
    expect(sender.sendOnce()).toBe(true);

    const firstEnvelope = decodeEnvelope(channel.sent[0] as Uint8Array);
    const secondEnvelope = decodeEnvelope(channel.sent[1] as Uint8Array);
    expect(firstEnvelope?.header.msgType).toBe(MessageType.InputCmd);
    expect(secondEnvelope?.header.msgType).toBe(MessageType.InputCmd);
    const first = InputCmd.getRootAsInputCmd(new flatbuffers.ByteBuffer(firstEnvelope!.payload));
    const second = InputCmd.getRootAsInputCmd(new flatbuffers.ByteBuffer(secondEnvelope!.payload));

    expect(first.inputSeq()).toBe(1);
    expect(second.inputSeq()).toBe(2);
    expect(first.moveX()).toBe(1);
    expect(onSend).toHaveBeenCalledTimes(2);
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ inputSeq: 1 }));
  });

  it('repeats the last three inputs in each message', () => {
    const channel = new FakeDataChannel('afps_unreliable');
    channel.readyState = 'open';
    let moveX = 0;
    const sender = createInputSender({
      channel,
      sampler: { ...createSampler(), sample: () => ({ ...createSampler().sample(), moveX: (moveX += 0.1) }) },
      nextMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    for (let i = 0; i < 5; i += 1) sender.sendOnce();
    const last = InputCmd.getRootAsInputCmd(
      new flatbuffers.ByteBuffer(decodeEnvelope(channel.sent[4] as Uint8Array)!.payload)
    );
    expect(last.inputSeq()).toBe(5);
    expect([0, 1, 2].map((i) => last.recent(i)?.inputSeq())).toEqual([2, 3, 4]);
    expect(last.recent(2)?.moveX()).toBeCloseTo(0.4);
    expect(last.recentLength()).toBe(3);
    const first = InputCmd.getRootAsInputCmd(
      new flatbuffers.ByteBuffer(decodeEnvelope(channel.sent[0] as Uint8Array)!.payload)
    );
    expect(first.recentLength()).toBe(0);
  });

  it('sends a reload in its own input and in the repeats of that input only', () => {
    const channel = new FakeDataChannel('afps_unreliable');
    channel.readyState = 'open';
    let count = 0;
    const sender = createInputSender({
      channel,
      sampler: { ...createSampler(), sample: () => ({ ...createSampler().sample(), reload: (count += 1) === 2 }) },
      nextMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    for (let i = 0; i < 3; i += 1) sender.sendOnce();
    const [second, third] = [1, 2].map((i) =>
      InputCmd.getRootAsInputCmd(new flatbuffers.ByteBuffer(decodeEnvelope(channel.sent[i] as Uint8Array)!.payload))
    );
    expect(second!.reload()).toBe(true);
    expect(third!.reload()).toBe(false);
    expect([0, 1].map((i) => third!.recent(i)?.reload())).toEqual([false, true]);
  });

  it('warns when channel is not open', () => {
    const channel = new FakeDataChannel('afps_unreliable');
    channel.readyState = 'connecting';
    const sampler = createSampler();
    const warn = vi.fn();
    const onSend = vi.fn();

    const sender = createInputSender({
      channel,
      sampler,
      nextMessageSeq: () => 1,
      getServerSeqAck: () => 0,
      logger: { info: () => {}, warn, error: () => {} },
      onSend
    });
    expect(sender.sendOnce()).toBe(false);
    expect(warn).toHaveBeenCalledWith('input channel not open');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('returns false when channel is not open without a logger', () => {
    const channel = new FakeDataChannel('afps_unreliable');
    channel.readyState = 'connecting';
    const sampler = createSampler();

    const sender = createInputSender({
      channel,
      sampler,
      nextMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });

    expect(sender.sendOnce()).toBe(false);
  });

  it('starts and stops interval sending', () => {
    const channel = new FakeDataChannel('afps_unreliable');
    channel.readyState = 'open';
    const sampler = createSampler();

    let intervalCallback: (() => void) | null = null;
    let intervalMs = 0;
    let intervalCalls = 0;
    let clearedId: number | null = null;
    let nowMs = 1000;

    const timers = {
      setInterval: (callback: () => void, ms: number) => {
        intervalCallback = callback;
        intervalMs = ms;
        intervalCalls += 1;
        return 42;
      },
      clearInterval: (id: number) => {
        clearedId = id;
      },
      setTimeout: () => 0,
      clearTimeout: () => {}
    };

    const sender = createInputSender({
      channel,
      sampler,
      tickRate: 0,
      timers,
      now: () => nowMs,
      nextMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    sender.start();
    sender.start();

    expect(intervalCalls).toBe(1);
    expect(intervalMs).toBe(__test.POLL_INTERVAL_MS);

    nowMs += 1000 / 60;
    intervalCallback?.();
    expect(channel.sent).toHaveLength(1);

    sender.stop();
    expect(clearedId).toBe(42);
  });

  const createPolledSender = (tickRate: number) => {
    const channel = new FakeDataChannel('afps_unreliable');
    channel.readyState = 'open';
    let nowMs = 1000;
    let poll = () => {};
    const sender = createInputSender({
      channel,
      sampler: createSampler(),
      tickRate,
      nextMessageSeq: () => 1,
      getServerSeqAck: () => 0,
      now: () => nowMs,
      timers: {
        setInterval: (callback: () => void) => {
          poll = callback;
          return 1;
        },
        clearInterval: () => {},
        setTimeout: () => 0,
        clearTimeout: () => {}
      }
    });
    sender.start();
    const advance = (ms: number) => {
      nowMs += ms;
      const before = channel.sent.length;
      poll();
      return channel.sent.length - before;
    };
    return { channel, advance };
  };

  it.each([30, 60, 64])('sends at exactly %i inputs per second on average', (tickRate) => {
    const { channel, advance } = createPolledSender(tickRate);
    // Uneven polling that sums to 10 seconds.
    for (let i = 0; i < 1000; i += 1) {
      advance(i % 10 === 0 ? 28 : 8);
    }
    expect(Math.abs(channel.sent.length - tickRate * 10)).toBeLessThanOrEqual(1);
  });

  it('makes up a short hitch without sending twice in one callback', () => {
    const { advance } = createPolledSender(60);
    expect(advance(50.5)).toBe(1);
    expect(advance(1)).toBe(1);
    expect(advance(1)).toBe(1);
    expect(advance(1)).toBe(0);
  });

  it('does not burst after a long stall', () => {
    const { advance } = createPolledSender(60);
    expect(advance(5000)).toBe(1);
    expect(advance(4)).toBe(0);
    expect(advance(14)).toBe(1);
  });

  it('does nothing when stopped before start', () => {
    const channel = new FakeDataChannel('afps_unreliable');
    const sampler = createSampler();
    const clearInterval = vi.fn();

    const sender = createInputSender({
      channel,
      sampler,
      nextMessageSeq: () => 1,
      getServerSeqAck: () => 0,
      timers: { setInterval: () => 1, clearInterval, setTimeout: () => 0, clearTimeout: () => {} }
    });

    sender.stop();
    expect(clearInterval).not.toHaveBeenCalled();
  });

  it('exposes default timers and tick rate resolver', () => {
    expect(__test.resolveTickRate(undefined)).toBe(60);
    expect(__test.resolveTickRate(30)).toBe(30);

    const intervalId = __test.defaultTimers.setInterval(() => {}, 1);
    __test.defaultTimers.clearInterval(intervalId);
    const timeoutId = __test.defaultTimers.setTimeout(() => {}, 1);
    __test.defaultTimers.clearTimeout(timeoutId);
  });

  it('uses the window clock by default', () => {
    vi.useFakeTimers();
    try {
      const sender = createInputSender({
        channel: { readyState: 'open', send: vi.fn() } as unknown as RTCDataChannel,
        sampler: { sample: vi.fn() } as never,
        tickRate: 60,
        nextMessageSeq: () => 1,
        getServerSeqAck: () => 0
      });
      const clock = vi.spyOn(window.performance, 'now');
      sender.start();
      expect(clock).toHaveBeenCalled();
      sender.stop();
      clock.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });
});
