import type { FireWeaponRequestMessage } from './protocol';

// Copies sent with the inputs that follow a shot. The server fires each clientShotSeq once.
const RESENDS = 2;

export interface ShotSender {
  /** Sends a shot now and remembers it for resending. */
  fire: (request: FireWeaponRequestMessage) => void;
  /** Call once per input tick, before any new shot is fired. */
  resend: () => void;
}

export const createShotSender = (send: (request: FireWeaponRequestMessage) => void): ShotSender => {
  let recent: { request: FireWeaponRequestMessage; remaining: number }[] = [];
  return {
    fire: (request) => {
      send(request);
      recent.push({ request, remaining: RESENDS });
    },
    resend: () => {
      for (const shot of recent) {
        send(shot.request);
        shot.remaining -= 1;
      }
      recent = recent.filter((shot) => shot.remaining > 0);
    }
  };
};
