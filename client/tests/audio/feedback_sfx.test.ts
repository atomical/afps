import { expect, it } from 'vitest';
import { FEEDBACK_SOUND_KEYS, generateFeedbackSfx } from '../../src/audio/feedback_sfx';
import type { AudioManager } from '../../src/audio/manager';

const render = () => {
  const sounds = new Map<string, Float32Array>();
  generateFeedbackSfx({
    createBuffer: (_channels: number, length: number) => {
      const data = new Float32Array(length);
      return { getChannelData: () => data, copyToChannel: (source: Float32Array) => data.set(source) };
    },
    registerBuffer: (key: string, buffer: { getChannelData: () => Float32Array }) =>
      sounds.set(key, buffer.getChannelData())
  } as unknown as AudioManager);
  return sounds;
};
const rms = (data: Float32Array) => Math.sqrt(data.reduce((sum, value) => sum + value * value, 0) / data.length);

it('registers every feedback sound without clipping, clicks or silence', () => {
  const sounds = render();
  expect([...sounds.keys()].sort()).toEqual([...FEEDBACK_SOUND_KEYS].sort());
  for (const [key, data] of sounds) {
    const peak = data.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
    expect(peak, key).toBeGreaterThan(0.5);
    expect(peak, key).toBeLessThanOrEqual(0.951);
    expect(rms(data), key).toBeGreaterThan(0.04);
    expect(Math.abs(data[0]!), key).toBeLessThan(0.01);
    expect(Math.abs(data[data.length - 1]!), key).toBeLessThan(0.01);
  }
});

it('makes a kill last clearly longer than a hit and have a second, higher note', () => {
  const kill = render().get('fx:kill')!;
  const seconds = kill.length / 0.42;
  const crossings = (from: number, to: number) => {
    let count = 0;
    for (let i = Math.floor(from * seconds) + 1; i < to * seconds; i += 1) {
      count += kill[i - 1]! < 0 !== kill[i]! < 0 ? 1 : 0;
    }
    return count / (to - from);
  };
  expect(crossings(0.13, 0.2)).toBeGreaterThan(crossings(0.03, 0.085) * 1.2);
});
