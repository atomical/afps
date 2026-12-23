import { describe, expect, it } from 'vitest';
import { createRetryPolicy, MAX_RETRY_ATTEMPTS } from '../../src/net/retry_policy';

describe('retry policy', () => {
  it('backs off, stops after the last attempt and starts over on reset', () => {
    const policy = createRetryPolicy();
    const delays = Array.from({ length: MAX_RETRY_ATTEMPTS }, () => policy.next()?.delayMs);
    expect(delays.slice(0, 6)).toEqual([1000, 2000, 4000, 8000, 8000, 8000]);
    expect(delays).not.toContain(undefined);
    expect(policy.next()).toBeNull();
    policy.reset();
    expect(policy.next()).toEqual({ attempt: 1, delayMs: 1000 });
  });
});
