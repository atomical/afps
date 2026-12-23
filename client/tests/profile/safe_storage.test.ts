import { afterEach, describe, expect, it } from 'vitest';
import { resolveStorage } from '../../src/profile/safe_storage';

const original = Object.getOwnPropertyDescriptor(window, 'localStorage');
const makeStorage = (overrides: Partial<Storage> = {}) => {
  const entries = new Map<string, string>([['saved', 'old']]);
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    removeItem: (key: string) => void entries.delete(key),
    ...overrides
  } as Storage;
};

describe('resolveStorage', () => {
  afterEach(() => {
    if (original) {
      Object.defineProperty(window, 'localStorage', original);
    } else {
      delete (window as { localStorage?: Storage }).localStorage;
    }
  });

  it('uses working browser storage and leaves no probe behind', () => {
    const storage = makeStorage();
    expect(resolveStorage(() => storage)).toBe(storage);
    expect(storage.getItem('afps.storage.probe')).toBeNull();
  });

  it('falls back to memory when reading the property throws or it is missing', () => {
    const blocked = resolveStorage(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    blocked.setItem('a', '1');
    expect(blocked.getItem('a')).toBe('1');
    expect(blocked.length).toBe(1);
    expect(blocked.key(0)).toBe('a');
    expect(blocked.key(1)).toBeNull();
    expect(window.localStorage).toBe(blocked);
    expect(resolveStorage(() => undefined).getItem('a')).toBeNull();
  });

  it('keeps saved values readable when storage cannot be written', () => {
    const storage = resolveStorage(() =>
      makeStorage({
        setItem: () => {
          throw new DOMException('full', 'QuotaExceededError');
        }
      })
    );
    expect(storage.getItem('saved')).toBe('old');
    storage.setItem('saved', 'new');
    expect(storage.getItem('saved')).toBe('new');
    storage.removeItem('saved');
    expect(storage.getItem('saved')).toBeNull();
    storage.clear();
    expect(storage.getItem('other')).toBeNull();
  });

  it('survives storage that can be neither read nor written', () => {
    const fail = () => {
      throw new Error('denied');
    };
    expect(resolveStorage(() => makeStorage({ getItem: fail, setItem: fail })).getItem('saved')).toBeNull();
  });
});
