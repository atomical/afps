import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GRAPHICS_SETTINGS,
  loadGraphicsSettings,
  resolvePixelRatio,
  saveGraphicsSettings
} from '../../src/rendering/graphics_settings';

const createStorage = (raw?: string) => {
  let value = raw ?? null;
  return { getItem: () => value, setItem: (_key: string, next: string) => void (value = next) } as unknown as Storage;
};

describe('graphics settings', () => {
  it('falls back to defaults for missing or broken values', () => {
    expect(loadGraphicsSettings(undefined)).toEqual(DEFAULT_GRAPHICS_SETTINGS);
    expect(loadGraphicsSettings(createStorage('nope'))).toEqual(DEFAULT_GRAPHICS_SETTINGS);
    expect(loadGraphicsSettings(createStorage('{"fov":null,"outlines":3}'))).toEqual(DEFAULT_GRAPHICS_SETTINGS);
  });

  it('saves and loads, within the allowed ranges', () => {
    const storage = createStorage();
    const chosen = { fov: 90, resolutionScale: 0.7, autoResolution: true, outlines: false };
    saveGraphicsSettings(chosen, storage);
    expect(loadGraphicsSettings(storage)).toEqual(chosen);
    saveGraphicsSettings({ ...chosen, fov: 170, resolutionScale: 0 }, storage);
    expect(loadGraphicsSettings(storage)).toMatchObject({ fov: 95, resolutionScale: 0.5 });
  });

  it('caps the pixel ratio before scaling', () => {
    expect(resolvePixelRatio(1, 1)).toBe(1);
    expect(resolvePixelRatio(3, 1)).toBe(2);
    expect(resolvePixelRatio(3, 0.5)).toBe(1);
  });
});
