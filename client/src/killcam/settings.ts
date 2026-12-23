const STORAGE_KEY = 'afps.killcam.enabled';

export const loadKillCamEnabled = (storage?: Storage): boolean => storage?.getItem(STORAGE_KEY) !== 'false';

export const saveKillCamEnabled = (enabled: boolean, storage?: Storage) => {
  storage?.setItem(STORAGE_KEY, enabled ? 'true' : 'false');
};
