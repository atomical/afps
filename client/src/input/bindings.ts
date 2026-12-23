import {
  DEFAULT_BINDINGS,
  INPUT_ACTIONS,
  isWheelCode,
  type InputAction,
  type InputBindings
} from './actions';

const STORAGE_KEY = 'afps.input.bindings';

export const MAX_KEYS_PER_ACTION = 2;

// Escape is how browsers release the mouse. Cmd/Windows keys never report keys released while held.
const RESERVED_CODES = new Set(['', 'Unidentified', 'Escape', 'MetaLeft', 'MetaRight']);

// These last while the key is held, and a wheel notch has no release.
const HELD_ACTIONS = new Set<InputAction>([
  'forward',
  'backward',
  'left',
  'right',
  'sprint',
  'crouch',
  'grapple',
  'shield',
  'ads',
  'scoreboard',
  'skipKillCam',
  'nameTags',
  'debugOverlay'
]);

/** Why a key cannot be used for an action, or null when it can. */
export const bindingProblem = (action: InputAction, code: string): string | null => {
  if (RESERVED_CODES.has(code)) {
    return 'That key is reserved by the browser or system.';
  }
  if (isWheelCode(code) && HELD_ACTIONS.has(action)) {
    return 'The mouse wheel cannot be used for this action.';
  }
  return null;
};

export const cloneBindings = (bindings: InputBindings): InputBindings =>
  Object.fromEntries(INPUT_ACTIONS.map((action) => [action, [...bindings[action]]])) as InputBindings;

/** Reads stored bindings. A key serves one action only, and stored choices win over defaults. */
export const normalizeBindings = (value: unknown): InputBindings => {
  const record = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const result = cloneBindings(DEFAULT_BINDINGS);
  const taken = new Set<string>();
  const claim = (action: InputAction, codes: string[]) => {
    result[action] = codes
      .filter((code) => {
        if (taken.has(code) || bindingProblem(action, code)) {
          return false;
        }
        taken.add(code);
        return true;
      })
      .slice(0, MAX_KEYS_PER_ACTION);
  };
  const missing: InputAction[] = [];
  for (const action of INPUT_ACTIONS) {
    const entry = record[action];
    const codes = Array.isArray(entry) ? entry.filter((code): code is string => typeof code === 'string') : null;
    if (codes && (codes.length > 0 || (entry as unknown[]).length === 0)) {
      claim(action, codes);
    } else {
      missing.push(action);
    }
  }
  for (const action of missing) {
    claim(action, DEFAULT_BINDINGS[action]);
  }
  return result;
};

export const loadBindings = (storage?: Storage): InputBindings => {
  const raw = storage?.getItem(STORAGE_KEY);
  if (!raw) {
    return cloneBindings(DEFAULT_BINDINGS);
  }
  try {
    return normalizeBindings(JSON.parse(raw) as unknown);
  } catch {
    return cloneBindings(DEFAULT_BINDINGS);
  }
};

export const saveBindings = (bindings: InputBindings, storage?: Storage) => {
  storage?.setItem(STORAGE_KEY, JSON.stringify(bindings));
};

export const isBound = (bindings: InputBindings, action: InputAction, code: string) =>
  bindings[action].includes(code);

export interface BindingChange {
  bindings: InputBindings;
  /** The action that used the key before, and the key it was given instead, if any. */
  displaced: { action: InputAction; replacement: string | null } | null;
}

/**
 * Puts a key in one of an action's slots. If another action used the key, the two trade keys, so
 * nothing ends up without one unless there was nothing to trade.
 */
export const assignBinding = (
  bindings: InputBindings,
  action: InputAction,
  slot: number,
  code: string
): BindingChange => {
  const next = cloneBindings(bindings);
  const previous = next[action][slot] ?? null;
  if (previous === code) {
    return { bindings: next, displaced: null };
  }
  const owner = INPUT_ACTIONS.find((candidate) => next[candidate].includes(code));
  const replacement = owner && previous && !bindingProblem(owner, previous) ? previous : null;
  if (owner) {
    next[owner] = next[owner].flatMap((entry) => (entry === code ? (replacement ?? []) : entry));
  }
  next[action][Math.min(slot, next[action].length)] = code;
  return { bindings: next, displaced: owner && owner !== action ? { action: owner, replacement } : null };
};
