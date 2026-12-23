import type { AudioManager } from './manager';
import { SAMPLE_RATE, createBuffer, createRandom, hashString, onePoleHighpass, onePoleLowpass } from '../weapons/sfx';

const TWO_PI = Math.PI * 2;

type Voice = (t: number, noise: number) => number;

/** Renders one synthesised sound and scales it to an exact peak, so its loudness is set in one place. */
const render = (key: string, seconds: number, peak: number, lowpassHz: number, highpassHz: number, voice: Voice) => {
  const data = new Float32Array(Math.floor(seconds * SAMPLE_RATE));
  const dt = 1 / SAMPLE_RATE;
  const rand = createRandom(hashString(key));
  const lowpass = onePoleLowpass(lowpassHz, dt);
  const highpass = onePoleHighpass(highpassHz, dt);
  let low = 0;
  let high = 0;
  let previous = 0;
  let loudest = 0;
  for (let i = 0; i < data.length; i += 1) {
    const white = rand() * 2 - 1;
    high = highpass * (high + white - previous);
    previous = white;
    low += lowpass * (high - low);
    // The short fades keep the ends from clicking.
    const edge = Math.min(1, i / 60, (data.length - 1 - i) / 200);
    data[i] = voice(i * dt, low) * edge;
    loudest = Math.max(loudest, Math.abs(data[i]!));
  }
  return data.map((value) => (value / loudest) * peak);
};

const decay = (t: number, tau: number) => (t < 0 ? 0 : Math.exp(-t / tau));
const sine = (hz: number, t: number) => Math.sin(TWO_PI * hz * t);
/** Phase of a tone gliding from one frequency to another with time constant tau. */
const glide = (from: number, to: number, tau: number, t: number) =>
  Math.sin(TWO_PI * (to * t + (from - to) * tau * (1 - Math.exp(-t / tau))));

const SOUNDS: Record<string, () => Float32Array> = {
  // A dull thud: the player's own body being hit.
  'fx:hurt': () =>
    render('fx:hurt', 0.18, 0.8, 900, 60, (t, noise) => glide(210, 85, 0.04, t) * decay(t, 0.05) + noise * decay(t, 0.03)),
  // A bright ring: the same hit stopped by a shield.
  'fx:shield-hit': () =>
    render(
      'fx:shield-hit',
      0.24,
      0.9,
      6000,
      1500,
      (t, noise) =>
        (sine(740, t) + sine(1175, t) * 0.7 + sine(1890, t) * 0.45) * decay(t, 0.06) + noise * decay(t, 0.012)
    ),
  // Two rising notes. The normal hit is a single click, so the two cannot be mistaken.
  'fx:kill': () =>
    render('fx:kill', 0.42, 0.95, 5000, 900, (t, noise) => {
      const note = (hz: number, at: number, tau: number) =>
        t < at ? 0 : (sine(hz, t - at) + sine(hz * 2, t - at) * 0.35) * decay(t - at, tau);
      return note(659, 0, 0.06) + note(988, 0.09, 0.11) + noise * decay(t, 0.01) * 0.8;
    }),
  // Two soft heartbeats, once, when health becomes low.
  'fx:low-health': () =>
    render('fx:low-health', 0.6, 0.6, 400, 40, (t) => {
      const beat = (at: number) => (t < at ? 0 : glide(150, 95, 0.05, t - at) * decay(t - at, 0.07));
      return beat(0) + beat(0.24) * 0.7;
    }),
  'fx:dash': () =>
    render('fx:dash', 0.28, 0.9, 2600, 350, (t, noise) => noise * Math.sin(Math.PI * Math.min(1, t / 0.26)) ** 1.5),
  'fx:shockwave': () =>
    render(
      'fx:shockwave',
      0.6,
      0.9,
      1400,
      80,
      (t, noise) => glide(170, 48, 0.09, t) * decay(t, 0.16) + noise * decay(t, 0.12) * 0.9
    )
};

export const FEEDBACK_SOUND_KEYS = Object.keys(SOUNDS);

export const generateFeedbackSfx = (audio: AudioManager) => {
  for (const [key, generate] of Object.entries(SOUNDS)) {
    const buffer = createBuffer(audio, generate());
    if (buffer) {
      audio.registerBuffer(key, buffer);
    }
  }
};
