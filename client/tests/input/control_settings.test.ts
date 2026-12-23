import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONTROL_SETTINGS,
  loadControlSettings,
  saveControlSettings
} from '../../src/input/control_settings';

const createStorage = (raw?: string) => {
  let value = raw ?? null;
  return { getItem: () => value, setItem: (_key: string, next: string) => void (value = next) } as unknown as Storage;
};

describe('control settings', () => {
  it('keeps the original feel by default', () => {
    expect(loadControlSettings(undefined)).toEqual({
      adsSensitivity: 0.55,
      invertY: false,
      adsToggle: false,
      crouchToggle: false
    });
    expect(loadControlSettings(createStorage('{broken'))).toEqual(DEFAULT_CONTROL_SETTINGS);
    expect(loadControlSettings(createStorage('{"adsSensitivity":"fast","invertY":"yes"}'))).toEqual(
      DEFAULT_CONTROL_SETTINGS
    );
  });

  it('saves and loads, within the allowed range', () => {
    const storage = createStorage();
    const chosen = { adsSensitivity: 0.8, invertY: true, adsToggle: true, crouchToggle: true };
    saveControlSettings(chosen, storage);
    expect(loadControlSettings(storage)).toEqual(chosen);
    saveControlSettings({ ...chosen, adsSensitivity: 50 }, storage);
    expect(loadControlSettings(storage).adsSensitivity).toBe(2);
  });
});
