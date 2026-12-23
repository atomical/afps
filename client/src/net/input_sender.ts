import type { Logger, TimerLike, DataChannelLike } from './types';
import type { InputSampler } from '../input/sampler';
import type { InputCmd } from './input_cmd';
import { buildInputCmd } from './input_cmd';
import { encodeInputCmd } from './protocol';

export interface InputSenderOptions {
  channel: DataChannelLike;
  sampler: InputSampler;
  nextMessageSeq: () => number;
  getServerSeqAck: () => number;
  tickRate?: number;
  logger?: Logger;
  timers?: TimerLike;
  now?: () => number;
  onSend?: (cmd: InputCmd) => void;
}

export interface InputSender {
  start: () => void;
  stop: () => void;
  sendOnce: () => boolean;
}

const defaultTimers: TimerLike = {
  setInterval: (callback, ms) => window.setInterval(callback, ms),
  clearInterval: (id) => window.clearInterval(id),
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  clearTimeout: (id) => window.clearTimeout(id)
};

// setInterval only takes whole milliseconds, so poll faster than the tick and send on exact deadlines.
const POLL_INTERVAL_MS = 4;
// Brief hitches are made up one input per poll. After anything longer, resume from the current time.
const MAX_CATCH_UP_INPUTS = 3;

// Earlier inputs repeated in each message, so losing one or two in a row costs nothing.
const REPEATED_INPUTS = 3;

const defaultNow = () => window.performance.now();

const resolveTickRate = (tickRate?: number) =>
  Number.isFinite(tickRate) && (tickRate as number) > 0 ? (tickRate as number) : 60;

export const createInputSender = ({
  channel,
  sampler,
  nextMessageSeq,
  getServerSeqAck,
  tickRate,
  logger,
  timers = defaultTimers,
  now = defaultNow,
  onSend
}: InputSenderOptions): InputSender => {
  let sequence = 0;
  let intervalId = 0;
  let running = false;
  let recent: InputCmd[] = [];

  const sendOnce = () => {
    if (channel.readyState !== 'open') {
      if (logger) {
        logger.warn('input channel not open');
      }
      return false;
    }
    sequence += 1;
    const cmd = buildInputCmd(sequence, sampler.sample());
    onSend?.(cmd);
    channel.send(encodeInputCmd(cmd, nextMessageSeq(), getServerSeqAck(), recent));
    recent = [...recent, cmd].slice(-REPEATED_INPUTS);
    return true;
  };

  const start = () => {
    if (running) {
      return;
    }
    running = true;
    const inputIntervalMs = 1000 / resolveTickRate(tickRate);
    let nextSendAt = now() + inputIntervalMs;
    intervalId = timers.setInterval(() => {
      const nowMs = now();
      if (nowMs < nextSendAt) {
        return;
      }
      if (nowMs - nextSendAt > inputIntervalMs * MAX_CATCH_UP_INPUTS) {
        nextSendAt = nowMs;
      }
      nextSendAt += inputIntervalMs;
      sendOnce();
    }, POLL_INTERVAL_MS);
  };

  const stop = () => {
    if (!running) {
      return;
    }
    running = false;
    timers.clearInterval(intervalId);
    intervalId = 0;
  };

  return { start, stop, sendOnce };
};

export const __test = { defaultTimers, resolveTickRate, POLL_INTERVAL_MS };
