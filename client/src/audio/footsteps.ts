import type { AvatarFootstep } from '../players/remote_avatars';

type Vec3 = { x: number; y: number; z: number };

// A step fades with distance like every positional sound, as volume / distance. The volume follows from
// how far away it should still be noticeable.
const AUDIBLE_GAIN = 0.02;
const GAITS: Record<AvatarFootstep['gait'], { range: number; rate: number }> = {
  walk: { range: 18, rate: 1 },
  sprint: { range: 28, rate: 0.88 },
  crouch: { range: 6, rate: 1.15 }
};
const STEP_SECONDS = 0.1;
// Quicker than the fastest run, so this only drops both feet coming down at once.
const MIN_GAP_MS = 120;
/** A step is dropped when this many at least as loud are already sounding. */
export const MAX_LOUDER_STEPS = 4;
export const MAX_STEP_VOICES = 8;

export interface FootstepOptions {
  play: (
    key: string,
    position: Vec3,
    options: { group: 'sfx'; volume: number; playbackRate: number }
  ) => boolean;
  getListener: () => Vec3 | null;
}

/** Plays other players' footsteps. The nearest and loudest win when many people run at once. */
export const createFootsteps = ({ play, getListener }: FootstepOptions) => {
  const lastStepAt = new Map<string, number>();
  let voices: Array<{ loudness: number; endsAt: number }> = [];
  let variation = 0;

  return {
    step: ({ clientId, position, gait }: AvatarFootstep, nowMs: number) => {
      const listener = getListener();
      if (!listener || nowMs - (lastStepAt.get(clientId) ?? -Infinity) < MIN_GAP_MS) {
        return false;
      }
      const { range, rate } = GAITS[gait];
      const distance = Math.hypot(position.x - listener.x, position.y - listener.y, position.z - listener.z);
      if (distance > range) {
        return false;
      }
      const volume = range * AUDIBLE_GAIN;
      const loudness = volume / Math.max(1, distance);
      voices = voices.filter((voice) => voice.endsAt > nowMs);
      const louder = voices.filter((voice) => voice.loudness >= loudness).length;
      if (louder >= MAX_LOUDER_STEPS || voices.length >= MAX_STEP_VOICES) {
        return false;
      }
      variation = (variation + 1) % 5;
      const playbackRate = rate * (0.95 + variation * 0.025);
      lastStepAt.set(clientId, nowMs);
      if (!play('footstep', position, { group: 'sfx', volume, playbackRate })) {
        return false;
      }
      voices.push({ loudness, endsAt: nowMs + (STEP_SECONDS * 1000) / playbackRate });
      return true;
    }
  };
};
