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

/** Where a first-person hand holds a weapon model, in the model's own units. */
export type HandPlacement = {
  /** Middle of the handle, or the underside of the fore-end. */
  at: Point;
  /** How far the bottom of the handle leans back, in radians. */
  tilt?: number;
  hold:
    | { kind: 'wrap'; halfWidth: number; halfDepth: number }
    /** Palm up under a fore-end. */
    | { kind: 'cradle'; halfWidth: number; height: number };
  /** Direction from the wrist to the elbow. It must lead out of the bottom of the view. */
  arm: Point;
};

export type ViewmodelHands = {
  trigger: HandPlacement;
  support?: HandPlacement;
};

type WeaponModelEntry = {
  file: BlasterFile;
  worldScale: number;
  viewmodel: ViewmodelPose;
};

export type WeaponModelSpec = Omit<WeaponModelEntry, 'file'> & {
  file: string;
  hold: WeaponHold;
  hands: ViewmodelHands;
};

const BASE_URL = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
const NORMALIZED_BASE = BASE_URL.endsWith('/') ? BASE_URL : `${BASE_URL}/`;
const WEAPON_MODEL_ROOT = `${NORMALIZED_BASE}assets/weapons/cc0/kenney_blaster_kit/`;

type BlasterFile = `blaster-${'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h'}.glb`;

const HOLD_BY_FILE: Record<BlasterFile, WeaponHold> = {
  'blaster-a.glb': { grip: [0, -0.17, 0.19], support: [0, -0.14, -0.05], muzzle: [0, 0.07, -0.37], sight: 0.14 },
  'blaster-b.glb': { grip: [0, -0.1, 0.09], support: [0, -0.1, -0.07], muzzle: [0, 0.02, -0.26], sight: 0.11 },
  'blaster-c.glb': { grip: [0, -0.08, 0.16], support: [0, -0.1, -0.06], muzzle: [0, 0.02, -0.24], sight: 0.17 },
  'blaster-d.glb': { grip: [0, -0.06, 0.17], support: [0, -0.07, -0.23], muzzle: [0, 0.06, -0.45], sight: 0.18 },
  // The origin of this one is at its muzzle.
  'blaster-e.glb': { grip: [0, -0.08, 1.01], support: [0, -0.08, 0.57], muzzle: [0, 0.03, 0], sight: 0.17 },
  'blaster-f.glb': { grip: [0, -0.06, 0.35], support: [0, -0.05, -0.12], muzzle: [0, 0.06, -0.65], sight: 0.2 },
  'blaster-g.glb': { grip: [0, -0.08, 0.27], support: [0, -0.07, 0], muzzle: [0, 0.08, -0.35], sight: 0.17 },
  'blaster-h.glb': { grip: [0, -0.07, 0.25], support: [0, -0.05, -0.08], muzzle: [0, 0.04, -0.32], sight: 0.13 }
};

const TRIGGER_ARM: Point = [0.25, -0.75, 1];
const SUPPORT_ARM: Point = [-0.7, -0.75, 0.6];

const HANDS_BY_FILE: Record<BlasterFile, ViewmodelHands> = {
  // The grip of this one is below the view, so the hand on the magazine is the one that shows.
  'blaster-a.glb': {
    trigger: { at: [0, -0.17, 0.205], tilt: 0.21, hold: { kind: 'wrap', halfWidth: 0.033, halfDepth: 0.052 }, arm: TRIGGER_ARM },
    support: { at: [0, -0.225, -0.145], hold: { kind: 'wrap', halfWidth: 0.03, halfDepth: 0.075 }, arm: SUPPORT_ARM }
  },
  'blaster-b.glb': {
    trigger: { at: [0, -0.125, 0.085], tilt: 0.27, hold: { kind: 'wrap', halfWidth: 0.04, halfDepth: 0.04 }, arm: TRIGGER_ARM }
  },
  'blaster-c.glb': {
    trigger: { at: [0, -0.075, 0.145], tilt: 0.27, hold: { kind: 'wrap', halfWidth: 0.036, halfDepth: 0.045 }, arm: TRIGGER_ARM },
    support: { at: [0, -0.105, -0.05], hold: { kind: 'wrap', halfWidth: 0.045, halfDepth: 0.065 }, arm: SUPPORT_ARM }
  },
  'blaster-d.glb': {
    trigger: { at: [0, -0.06, 0.155], tilt: 0.27, hold: { kind: 'wrap', halfWidth: 0.036, halfDepth: 0.045 }, arm: TRIGGER_ARM },
    support: { at: [0, -0.07, -0.24], hold: { kind: 'cradle', halfWidth: 0.083, height: 0.15 }, arm: SUPPORT_ARM }
  },
  // The origin of this one is at its muzzle, so only the barrel is far enough away to be in view.
  'blaster-e.glb': {
    trigger: { at: [-0.045, -0.08, 1.01], tilt: 0.25, hold: { kind: 'wrap', halfWidth: 0.033, halfDepth: 0.05 }, arm: TRIGGER_ARM },
    support: { at: [-0.045, -0.01, 0.25], hold: { kind: 'cradle', halfWidth: 0.034, height: 0.055 }, arm: SUPPORT_ARM }
  },
  'blaster-f.glb': {
    trigger: { at: [0, -0.07, 0.365], tilt: 0.3, hold: { kind: 'wrap', halfWidth: 0.03, halfDepth: 0.05 }, arm: TRIGGER_ARM },
    support: { at: [0, -0.045, -0.08], hold: { kind: 'cradle', halfWidth: 0.07, height: 0.12 }, arm: SUPPORT_ARM }
  },
  'blaster-g.glb': {
    trigger: { at: [0, -0.075, 0.26], tilt: 0.27, hold: { kind: 'wrap', halfWidth: 0.036, halfDepth: 0.045 }, arm: TRIGGER_ARM },
    support: { at: [0, -0.08, -0.02], hold: { kind: 'cradle', halfWidth: 0.07, height: 0.12 }, arm: SUPPORT_ARM }
  },
  'blaster-h.glb': {
    trigger: { at: [0, -0.08, 0.25], tilt: 0.25, hold: { kind: 'wrap', halfWidth: 0.028, halfDepth: 0.045 }, arm: TRIGGER_ARM },
    support: { at: [0, -0.055, -0.1], hold: { kind: 'cradle', halfWidth: 0.06, height: 0.12 }, arm: SUPPORT_ARM }
  }
};

const DEFAULT_SPEC: WeaponModelEntry = {
  file: 'blaster-a.glb',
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
    file: 'blaster-d.glb',
    worldScale: 0.62,
    viewmodel: { ...SHARED_LONG_GUN }
  },
  AR_556: {
    file: 'blaster-d.glb',
    worldScale: 0.62,
    viewmodel: { ...SHARED_LONG_GUN }
  },
  launcher: {
    file: 'blaster-f.glb',
    worldScale: 0.6,
    viewmodel: { ...SHARED_LAUNCHER }
  },
  PISTOL_9MM: {
    file: 'blaster-a.glb',
    worldScale: 0.58,
    viewmodel: { ...DEFAULT_SPEC.viewmodel }
  },
  PISTOL_45: {
    file: 'blaster-b.glb',
    worldScale: 0.58,
    viewmodel: {
      ...DEFAULT_SPEC.viewmodel
    }
  },
  REVOLVER_357: {
    file: 'blaster-b.glb',
    worldScale: 0.6,
    viewmodel: {
      ...DEFAULT_SPEC.viewmodel,
      scale: 0.58
    }
  },
  SMG_9MM: {
    file: 'blaster-c.glb',
    worldScale: 0.62,
    viewmodel: { ...SHARED_LONG_GUN }
  },
  CARBINE_762: {
    file: 'blaster-e.glb',
    worldScale: 0.64,
    viewmodel: {
      position: [0.4, -0.35, -0.74],
      rotation: [0.05, 0.1, 0],
      scale: 0.62
    }
  },
  DMR_762: {
    file: 'blaster-e.glb',
    worldScale: 0.66,
    viewmodel: {
      position: [0.4, -0.35, -0.74],
      rotation: [0.05, 0.1, 0],
      scale: 0.64
    }
  },
  LMG_556: {
    file: 'blaster-h.glb',
    worldScale: 0.7,
    viewmodel: {
      position: [0.42, -0.38, -0.78],
      rotation: [0.06, 0.08, 0],
      scale: 0.7
    }
  },
  SHOTGUN_PUMP: {
    file: 'blaster-g.glb',
    worldScale: 0.66,
    viewmodel: {
      position: [0.41, -0.36, -0.76],
      rotation: [0.06, 0.08, 0],
      scale: 0.66
    }
  },
  SHOTGUN_AUTO: {
    file: 'blaster-g.glb',
    worldScale: 0.66,
    viewmodel: {
      position: [0.41, -0.36, -0.76],
      rotation: [0.06, 0.08, 0],
      scale: 0.66
    }
  },
  SNIPER_BOLT: {
    file: 'blaster-g.glb',
    worldScale: 0.68,
    viewmodel: {
      position: [0.42, -0.37, -0.78],
      rotation: [0.06, 0.08, 0],
      scale: 0.68
    }
  },
  GRENADE_LAUNCHER: {
    file: 'blaster-f.glb',
    worldScale: 0.6,
    viewmodel: { ...SHARED_LAUNCHER }
  },
  ROCKET_LAUNCHER: {
    file: 'blaster-f.glb',
    worldScale: 0.6,
    viewmodel: { ...SHARED_LAUNCHER }
  },
  ENERGY_RIFLE: {
    file: 'blaster-a.glb',
    worldScale: 0.62,
    viewmodel: { ...SHARED_LONG_GUN }
  }
};

export const resolveWeaponModelSpec = (weaponId?: string): WeaponModelSpec => {
  const entry = (weaponId && WEAPON_MODELS_BY_ID[weaponId]) || DEFAULT_SPEC;
  return {
    ...entry,
    file: `${WEAPON_MODEL_ROOT}${entry.file}`,
    hold: HOLD_BY_FILE[entry.file],
    hands: HANDS_BY_FILE[entry.file]
  };
};

/** Whether a weapon has a model of its own. Without one it is drawn as the default gun. */
export const hasWeaponModel = (weaponId: string) => Object.hasOwn(WEAPON_MODELS_BY_ID, weaponId);
