const PROBE_KEY = 'afps.storage.probe';

/** In-memory storage; reads fall through to `source` where the browser still allows them. */
export const createMemoryStorage = (source?: Storage): Storage => {
  const entries = new Map<string, string>();
  const removed = new Set<string>();
  const readSource = (key: string) => {
    if (!source || removed.has(key)) {
      return null;
    }
    try {
      return source.getItem(key);
    } catch {
      return null;
    }
  };
  return {
    getItem: (key) => entries.get(key) ?? readSource(key),
    setItem: (key, value) => {
      entries.set(key, value);
    },
    removeItem: (key) => {
      entries.delete(key);
      removed.add(key);
    },
    clear: () => {
      entries.clear();
      source = undefined;
    },
    key: (index) => Array.from(entries.keys())[index] ?? null,
    get length() {
      return entries.size;
    }
  };
};

// Code and tools that use window.localStorage directly then share the stand-in.
const publish = (storage: Storage) => {
  try {
    Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
  } catch {
    // The caller still holds the stand-in.
  }
  return storage;
};

/**
 * Returns the browser storage when it can be written, otherwise a memory-backed stand-in. Reading
 * `window.localStorage` itself throws when the browser blocks storage for the site.
 */
export const resolveStorage = (read: () => Storage | undefined): Storage => {
  let storage: Storage | undefined;
  try {
    storage = read();
  } catch {
    return publish(createMemoryStorage());
  }
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
    return publish(createMemoryStorage());
  }
  try {
    storage.setItem(PROBE_KEY, '1');
    storage.removeItem?.(PROBE_KEY);
    return storage;
  } catch {
    return publish(createMemoryStorage(storage));
  }
};
