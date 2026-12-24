export interface GraphicsSettings {
  /** Vertical field of view in degrees, before aiming zooms in. */
  fov: number;
  /** Share of the display's resolution to draw at. */
  resolutionScale: number;
  /** Lowers the resolution further while the frame rate is too low. */
  autoResolution: boolean;
  outlines: boolean;
}

export const FOV_RANGE = { min: 55, max: 95, step: 1 };
export const RESOLUTION_SCALE_RANGE = { min: 0.5, max: 1, step: 0.05 };

export const DEFAULT_GRAPHICS_SETTINGS: GraphicsSettings = {
  fov: 70,
  resolutionScale: 1,
  autoResolution: false,
  outlines: false
};

// Beyond two device pixels per CSS pixel the extra detail is hard to see, but every pixel costs time.
export const MAX_PIXEL_RATIO = 2;

const STORAGE_KEY = 'afps.graphics.settings';

const readNumber = (value: unknown, { min, max }: { min: number; max: number }, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;

export const normalizeGraphicsSettings = (value: unknown): GraphicsSettings => {
  const record = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  return {
    fov: readNumber(record.fov, FOV_RANGE, DEFAULT_GRAPHICS_SETTINGS.fov),
    resolutionScale: readNumber(
      record.resolutionScale,
      RESOLUTION_SCALE_RANGE,
      DEFAULT_GRAPHICS_SETTINGS.resolutionScale
    ),
    autoResolution: record.autoResolution === true,
    outlines: record.outlines === true
  };
};

export const loadGraphicsSettings = (storage?: Storage): GraphicsSettings => {
  try {
    return normalizeGraphicsSettings(JSON.parse(storage?.getItem(STORAGE_KEY) ?? 'null'));
  } catch {
    return { ...DEFAULT_GRAPHICS_SETTINGS };
  }
};

export const saveGraphicsSettings = (settings: GraphicsSettings, storage?: Storage) => {
  storage?.setItem(STORAGE_KEY, JSON.stringify(normalizeGraphicsSettings(settings)));
};

export const resolvePixelRatio = (deviceRatio: number, scale: number) =>
  Math.min(MAX_PIXEL_RATIO, deviceRatio) * scale;
