const RESEND_INTERVAL_MS = 500;
const MAX_SENDS = 10;

export interface LoadoutSync {
  request: (bits: number, nowMs: number) => void;
  /** Call with the loadout in every local snapshot. */
  observe: (bits: number | undefined, nowMs: number) => void;
}

/**
 * The loadout travels on the unreliable channel, so it is resent until a snapshot shows it. Sends are
 * capped because the server may sanitise the bits and then never report the requested value.
 */
export const createLoadoutSync = (send: (bits: number) => void): LoadoutSync => {
  let wanted: number | null = null;
  let sends = 0;
  let lastSentAt = 0;

  const transmit = (nowMs: number) => {
    sends += 1;
    lastSentAt = nowMs;
    send(wanted!);
  };

  return {
    request: (bits, nowMs) => {
      wanted = bits;
      sends = 0;
      transmit(nowMs);
    },
    observe: (bits, nowMs) => {
      if (wanted === null || bits === undefined || !Number.isFinite(bits)) {
        return;
      }
      if (bits === wanted) {
        // A stale snapshot can match by chance, so keep watching with a fresh budget.
        sends = 0;
        return;
      }
      if (sends < MAX_SENDS && nowMs - lastSentAt >= RESEND_INTERVAL_MS) {
        transmit(nowMs);
      }
    }
  };
};
