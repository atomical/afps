export interface ControlSettings {
  /** Look sensitivity while aiming, as a share of the normal one. */
  adsSensitivity: number;
  invertY: boolean;
  adsToggle: boolean;
  crouchToggle: boolean;
}

export const ADS_SENSITIVITY_RANGE = { min: 0.1, max: 2, step: 0.05 };

export const DEFAULT_CONTROL_SETTINGS: ControlSettings = {
  adsSensitivity: 0.55,
  invertY: false,
  adsToggle: false,
  crouchToggle: false
};

const STORAGE_KEY = 'afps.controls.settings';

export const normalizeControlSettings = (value: unknown): ControlSettings => {
  const record = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const { min, max } = ADS_SENSITIVITY_RANGE;
  const ads = record.adsSensitivity;
  return {
    adsSensitivity:
      typeof ads === 'number' && Number.isFinite(ads)
        ? Math.max(min, Math.min(max, ads))
        : DEFAULT_CONTROL_SETTINGS.adsSensitivity,
    invertY: record.invertY === true,
    adsToggle: record.adsToggle === true,
    crouchToggle: record.crouchToggle === true
  };
};

export const loadControlSettings = (storage?: Storage): ControlSettings => {
  try {
    return normalizeControlSettings(JSON.parse(storage?.getItem(STORAGE_KEY) ?? 'null'));
  } catch {
    return { ...DEFAULT_CONTROL_SETTINGS };
  }
};

export const saveControlSettings = (settings: ControlSettings, storage?: Storage) => {
  storage?.setItem(STORAGE_KEY, JSON.stringify(normalizeControlSettings(settings)));
};
