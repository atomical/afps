const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000];
export const MAX_RETRY_ATTEMPTS = 12;

export interface RetryPolicy {
  /** Delay before the next attempt, or null once the attempts are used up. */
  next: () => { attempt: number; delayMs: number } | null;
  reset: () => void;
}

export const createRetryPolicy = (): RetryPolicy => {
  let attempt = 0;
  return {
    next: () => {
      if (attempt >= MAX_RETRY_ATTEMPTS) {
        return null;
      }
      const delayMs = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)]!;
      attempt += 1;
      return { attempt, delayMs };
    },
    reset: () => {
      attempt = 0;
    }
  };
};
