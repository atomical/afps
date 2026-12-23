import { describe, expect, it } from 'vitest';
import { DEFAULT_BINDINGS, INPUT_ACTIONS, formatBinding } from '../../src/input/actions';
import {
  assignBinding,
  bindingProblem,
  isBound,
  loadBindings,
  normalizeBindings,
  saveBindings
} from '../../src/input/bindings';

const createStorage = () => {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    }
  } as Storage;
};

describe('default bindings', () => {
  it('give every action a key that no other action uses', () => {
    const codes = INPUT_ACTIONS.flatMap((action) => DEFAULT_BINDINGS[action]);
    expect(new Set(codes).size).toBe(codes.length);
    for (const action of INPUT_ACTIONS) {
      expect(DEFAULT_BINDINGS[action].length).toBeGreaterThan(0);
      expect(DEFAULT_BINDINGS[action].map((code) => bindingProblem(action, code))).toEqual(
        DEFAULT_BINDINGS[action].map(() => null)
      );
    }
    expect(DEFAULT_BINDINGS).toMatchObject({ reload: ['KeyR'], shockwave: ['KeyV'], skipKillCam: ['KeyX'] });
  });
});

describe('input bindings', () => {
  it('normalizes invalid payloads', () => {
    expect(normalizeBindings(null)).toEqual(DEFAULT_BINDINGS);
    expect(normalizeBindings({ forward: 'KeyI', dash: [3, null] })).toEqual(DEFAULT_BINDINGS);
    expect(normalizeBindings({ forward: ['KeyI', 'KeyI'] }).forward).toEqual(['KeyI']);
    expect(normalizeBindings({ jump: ['Escape', 'KeyJ', 'KeyK', 'KeyL'] }).jump).toEqual(['KeyJ', 'KeyK']);
  });

  it('keeps an action unbound when that was saved', () => {
    expect(normalizeBindings({ dash: [] }).dash).toEqual([]);
  });

  it('never lets one key do two things, and prefers what was saved over a default', () => {
    // Saved before reloading had a key of its own.
    const loaded = normalizeBindings({ shockwave: ['KeyR'], jump: ['KeyR', 'Space'] });
    expect(loaded.jump).toEqual(['KeyR', 'Space']);
    expect(loaded.shockwave).toEqual([]);
    expect(loaded.reload).toEqual([]);
  });

  it('loads defaults when storage is missing, empty or invalid', () => {
    const storage = createStorage();
    expect(loadBindings(storage)).toEqual(DEFAULT_BINDINGS);
    storage.setItem('afps.input.bindings', 'not-json');
    expect(loadBindings(storage)).toEqual(DEFAULT_BINDINGS);
    expect(loadBindings(undefined)).toEqual(DEFAULT_BINDINGS);
  });

  it('saves and loads bindings', () => {
    const storage = createStorage();
    const { bindings } = assignBinding(DEFAULT_BINDINGS, 'forward', 0, 'KeyI');
    saveBindings(bindings, storage);
    expect(loadBindings(storage)).toEqual(bindings);
    expect(isBound(loadBindings(storage), 'forward', 'KeyI')).toBe(true);
    expect(() => saveBindings(bindings, undefined)).not.toThrow();
  });
});

describe('assignBinding', () => {
  it('replaces one key and leaves the other and the input alone', () => {
    const { bindings, displaced } = assignBinding(DEFAULT_BINDINGS, 'forward', 0, 'KeyI');
    expect(bindings.forward).toEqual(['KeyI', 'ArrowUp']);
    expect(displaced).toBeNull();
    expect(DEFAULT_BINDINGS.forward).toEqual(['KeyW', 'ArrowUp']);
    expect(assignBinding(DEFAULT_BINDINGS, 'jump', 1, 'Mouse4').bindings.jump).toEqual(['Space', 'Mouse4']);
  });

  it('trades keys with the action that used the new one', () => {
    const { bindings, displaced } = assignBinding(DEFAULT_BINDINGS, 'jump', 0, 'KeyX');
    expect(bindings.jump).toEqual(['KeyX']);
    expect(bindings.skipKillCam).toEqual(['Space']);
    expect(displaced).toEqual({ action: 'skipKillCam', replacement: 'Space' });
  });

  it('reports an action left without a key when there is nothing to trade', () => {
    const { bindings, displaced } = assignBinding(DEFAULT_BINDINGS, 'jump', 1, 'KeyE');
    expect(bindings.jump).toEqual(['Space', 'KeyE']);
    expect(bindings.dash).toEqual([]);
    expect(displaced).toEqual({ action: 'dash', replacement: null });
  });

  it('does not hand over a key the other action cannot use', () => {
    const { bindings, displaced } = assignBinding(DEFAULT_BINDINGS, 'nextWeapon', 0, 'KeyC');
    expect(bindings.crouch).toEqual([]);
    expect(displaced).toEqual({ action: 'crouch', replacement: null });
  });

  it('swaps the two keys of one action without a conflict', () => {
    const { bindings, displaced } = assignBinding(DEFAULT_BINDINGS, 'forward', 0, 'ArrowUp');
    expect(bindings.forward).toEqual(['ArrowUp', 'KeyW']);
    expect(displaced).toBeNull();
    expect(assignBinding(DEFAULT_BINDINGS, 'jump', 1, 'Space').bindings.jump).toEqual(['Space']);
  });
});

describe('bindingProblem', () => {
  it('refuses reserved keys, and the wheel for anything that is held', () => {
    expect(bindingProblem('jump', 'Escape')).toBeTruthy();
    expect(bindingProblem('jump', 'MetaLeft')).toBeTruthy();
    expect(bindingProblem('crouch', 'WheelUp')).toBeTruthy();
    expect(bindingProblem('jump', 'WheelUp')).toBeNull();
    expect(bindingProblem('crouch', 'Mouse3')).toBeNull();
  });
});

describe('formatBinding', () => {
  it('names keys the way players know them', () => {
    expect(formatBinding(['KeyW', 'ArrowUp'])).toBe('W / Up arrow');
    expect(formatBinding(['Digit1', 'Numpad1', 'Mouse0', 'Mouse3', 'WheelUp', 'F5', 'ShiftLeft'])).toBe(
      '1 / Num 1 / Left mouse / Mouse 4 / Wheel up / F5 / Left Shift'
    );
    expect(formatBinding([])).toBe('');
  });
});
