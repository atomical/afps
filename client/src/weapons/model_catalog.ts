type ViewmodelPose = {
  position: [number, number, number];
  rotation: [number, number, number];
  scale: number;
};

type Point = readonly [number, number, number];

/** How a character holds a weapon model, in the model's own units. Barrels point along -Z. */
export type WeaponHold = {
  grip: Point;
  support: Point;
  muzzle: Point;
  /** Height of the top of the weapon, which is raised to the eye when aiming. */
  sight: number;
  stance?: 'pistol' | 'rifle';
};

type WeaponModelEntry = {
  file: string;
  worldScale: number;
  viewmodel: ViewmodelPose;
};

export type WeaponModelSpec = WeaponModelEntry & { hold: WeaponHold };

const BASE_URL = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
const NORMALIZED_BASE = BASE_URL.endsWith('/') ? BASE_URL : `${BASE_URL}/`;
const WEAPON_MODEL_ROOT = `${NORMALIZED_BASE}assets/weapons/cc0/kenney_blaster_kit/`;

const withRoot = (file: string) => `${WEAPON_MODEL_ROOT}${file}`;

const HOLD_BY_FILE: Record<string, WeaponHold> = {
  [withRoot('blaster-a.glb')]: { grip: [0, -0.17, 0.19], support: [0, -0.14, -0.05], muzzle: [0, 0.07, -0.37], sight: 0.14 },
  [withRoot('blaster-b.glb')]: { grip: [0, -0.1, 0.09], support: [0, -0.1, -0.07], muzzle: [0, 0.02, -0.26], sight: 0.11 },
  [withRoot('blaster-c.glb')]: { grip: [0, -0.08, 0.16], support: [0, -0.1, -0.06], muzzle: [0, 0.02, -0.24], sight: 0.17 },
  [withRoot('blaster-d.glb')]: { grip: [0, -0.06, 0.17], support: [0, -0.07, -0.23], muzzle: [0, 0.06, -0.45], sight: 0.18 },
  // The origin of this one is at its muzzle.
  [withRoot('blaster-e.glb')]: { grip: [0, -0.08, 1.01], support: [0, -0.08, 0.57], muzzle: [0, 0.03, 0], sight: 0.17 },
  [withRoot('blaster-f.glb')]: { grip: [0, -0.06, 0.35], support: [0, -0.05, -0.12], muzzle: [0, 0.06, -0.65], sight: 0.2 },
  [withRoot('blaster-g.glb')]: { grip: [0, -0.08, 0.27], support: [0, -0.07, 0], muzzle: [0, 0.08, -0.35], sight: 0.17 },
  [withRoot('blaster-h.glb')]: { grip: [0, -0.07, 0.25], support: [0, -0.05, -0.08], muzzle: [0, 0.04, -0.32], sight: 0.13 }
};

const DEFAULT_SPEC: WeaponModelEntry = {
  file: withRoot('blaster-a.glb'),
  worldScale: 0.6,
  viewmodel: {
    position: [0.38, -0.32, -0.65],
    rotation: [0.04, 0.12, 0],
    scale: 0.55
  }
};

const SHARED_LONG_GUN: ViewmodelPose = {
  position: [0.4, -0.34, -0.72],
  rotation: [0.05, 0.1, 0],
  scale: 0.6
};

const SHARED_LAUNCHER: ViewmodelPose = {
  position: [0.4, -0.36, -0.72],
  rotation: [0.06, 0.08, 0],
  scale: 0.6
};

const WEAPON_MODELS_BY_ID: Record<string, WeaponModelEntry> = {
  rifle: {
    file: withRoot('blaster-d.glb'),
    worldScale: 0.62,
    viewmodel: { ...SHARED_LONG_GUN }
  },
  AR_556: {
    file: withRoot('blaster-d.glb'),
    worldScale: 0.62,
    viewmodel: { ...SHARED_LONG_GUN }
  },
  launcher: {
    file: withRoot('blaster-f.glb'),
    worldScale: 0.6,
    viewmodel: { ...SHARED_LAUNCHER }
  },
  PISTOL_9MM: {
    file: withRoot('blaster-a.glb'),
    worldScale: 0.58,
    viewmodel: { ...DEFAULT_SPEC.viewmodel }
  },
  PISTOL_45: {
    file: withRoot('blaster-b.glb'),
    worldScale: 0.58,
    viewmodel: {
      ...DEFAULT_SPEC.viewmodel
    }
  },
  REVOLVER_357: {
    file: withRoot('blaster-b.glb'),
    worldScale: 0.6,
    viewmodel: {
      ...DEFAULT_SPEC.viewmodel,
      scale: 0.58
    }
  },
  SMG_9MM: {
    file: withRoot('blaster-c.glb'),
    worldScale: 0.62,
    viewmodel: { ...SHARED_LONG_GUN }
  },
  CARBINE_762: {
    file: withRoot('blaster-e.glb'),
    worldScale: 0.64,
    viewmodel: {
      position: [0.4, -0.35, -0.74],
      rotation: [0.05, 0.1, 0],
      scale: 0.62
    }
  },
  DMR_762: {
    file: withRoot('blaster-e.glb'),
    worldScale: 0.66,
    viewmodel: {
      position: [0.4, -0.35, -0.74],
      rotation: [0.05, 0.1, 0],
      scale: 0.64
    }
  },
  LMG_556: {
    file: withRoot('blaster-h.glb'),
    worldScale: 0.7,
    viewmodel: {
      position: [0.42, -0.38, -0.78],
      rotation: [0.06, 0.08, 0],
      scale: 0.7
    }
  },
  SHOTGUN_PUMP: {
    file: withRoot('blaster-g.glb'),
    worldScale: 0.66,
    viewmodel: {
      position: [0.41, -0.36, -0.76],
      rotation: [0.06, 0.08, 0],
      scale: 0.66
    }
  },
  SHOTGUN_AUTO: {
    file: withRoot('blaster-g.glb'),
    worldScale: 0.66,
    viewmodel: {
      position: [0.41, -0.36, -0.76],
      rotation: [0.06, 0.08, 0],
      scale: 0.66
    }
  },
  SNIPER_BOLT: {
    file: withRoot('blaster-g.glb'),
    worldScale: 0.68,
    viewmodel: {
      position: [0.42, -0.37, -0.78],
      rotation: [0.06, 0.08, 0],
      scale: 0.68
    }
  },
  GRENADE_LAUNCHER: {
    file: withRoot('blaster-f.glb'),
    worldScale: 0.6,
    viewmodel: { ...SHARED_LAUNCHER }
  },
  ROCKET_LAUNCHER: {
    file: withRoot('blaster-f.glb'),
    worldScale: 0.6,
    viewmodel: { ...SHARED_LAUNCHER }
  },
  ENERGY_RIFLE: {
    file: withRoot('blaster-a.glb'),
    worldScale: 0.62,
    viewmodel: { ...SHARED_LONG_GUN }
  }
};

export const resolveWeaponModelSpec = (weaponId?: string): WeaponModelSpec => {
  const entry = (weaponId && WEAPON_MODELS_BY_ID[weaponId]) || DEFAULT_SPEC;
  return { ...entry, hold: HOLD_BY_FILE[entry.file]! };
};
