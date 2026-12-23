import type { AabbCollider } from '../world/collision';

/**
 * Collision boxes for everything in the city kits that is solid but not a building.
 * Units are the model's own (before placement and map scale); y is the model's z axis.
 * Keep in sync with server/src/map_props.cpp; map_parity_matrix.test.ts compares both,
 * and map_props.test.ts compares the boxes with the models.
 */
export interface PropColliderPart {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface PropProfile {
  /** Empty when a prop stops shots but is too small to walk into (cones). */
  parts: readonly PropColliderPart[];
  surfaceType: number;
}

export interface PropPlacement {
  file: string;
  /** World metres. */
  centerX: number;
  centerY: number;
  baseZ: number;
  quarterTurns: number;
  /** Placement scale times map scale. */
  scale: number;
}

const SURFACE_STONE = 0;
const SURFACE_METAL = 1;
const SURFACE_DIRT = 2;

const box = (
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  minZ: number,
  maxZ: number
): PropColliderPart => ({ minX, maxX, minY, maxY, minZ, maxZ });

const FENCE_HALF_THICKNESS = 0.02;
const FENCE_HEIGHT = 0.26;

// Three-sided fence: planks along both sides and across the +y end.
const threeSidedFence = (halfWidth: number, halfDepth: number): PropProfile => {
  const t = FENCE_HALF_THICKNESS;
  return {
    parts: [
      box(-halfWidth - t, halfWidth + t, halfDepth - t + 0.0125, halfDepth + t + 0.0125, 0, FENCE_HEIGHT),
      box(-halfWidth - t, -halfWidth + t, -halfDepth, halfDepth, 0, FENCE_HEIGHT),
      box(halfWidth - t, halfWidth + t, -halfDepth, halfDepth, 0, FENCE_HEIGHT)
    ],
    surfaceType: SURFACE_DIRT
  };
};

const PROP_PROFILES = new Map<string, PropProfile>([
  [
    'tree-large.glb',
    {
      parts: [box(-0.026, 0.026, -0.026, 0.026, 0, 0.326), box(-0.08, 0.08, -0.092, 0.092, 0.326, 0.767)],
      surfaceType: SURFACE_DIRT
    }
  ],
  [
    'tree-small.glb',
    {
      parts: [box(-0.026, 0.026, -0.026, 0.026, 0, 0.126), box(-0.08, 0.08, -0.092, 0.092, 0.126, 0.567)],
      surfaceType: SURFACE_DIRT
    }
  ],
  ['planter.glb', { parts: [box(-0.19, 0.19, -0.14, 0.14, 0, 0.142)], surfaceType: SURFACE_DIRT }],
  [
    'fence.glb',
    {
      parts: [box(-0.2375, 0.2375, -FENCE_HALF_THICKNESS, FENCE_HALF_THICKNESS, 0, FENCE_HEIGHT)],
      surfaceType: SURFACE_DIRT
    }
  ],
  [
    'fence-low.glb',
    {
      parts: [box(-0.62, -0.58, -0.4375, 0.4, 0, 0.16), box(0.58, 0.62, -0.4375, 0.4, 0, 0.16)],
      surfaceType: SURFACE_DIRT
    }
  ],
  ['fence-1x2.glb', threeSidedFence(0.4, 0.2)],
  ['fence-1x3.glb', threeSidedFence(0.6, 0.2)],
  ['fence-1x4.glb', threeSidedFence(0.8, 0.2)],
  ['fence-2x2.glb', threeSidedFence(0.4, 0.4)],
  ['fence-2x3.glb', threeSidedFence(0.6, 0.4)],
  ['fence-3x2.glb', threeSidedFence(0.4, 0.6)],
  ['fence-3x3.glb', threeSidedFence(0.6, 0.6)],
  [
    'roads/construction-barrier.glb',
    { parts: [box(-0.045, 0.045, -0.1125, 0.1125, 0, 0.119)], surfaceType: SURFACE_STONE }
  ],
  ['roads/construction-cone.glb', { parts: [], surfaceType: SURFACE_DIRT }],
  ['roads/construction-light.glb', { parts: [], surfaceType: SURFACE_METAL }],
  ['roads/light-square.glb', { parts: [box(-0.02, 0.02, -0.02, 0.02, 0, 0.6)], surfaceType: SURFACE_METAL }],
  ['roads/light-square-double.glb', { parts: [box(-0.02, 0.02, -0.02, 0.02, 0, 0.6)], surfaceType: SURFACE_METAL }],
  ['roads/light-curved.glb', { parts: [box(-0.02, 0.02, -0.02, 0.02, 0, 0.6)], surfaceType: SURFACE_METAL }],
  [
    'roads/road-bridge.glb',
    {
      parts: [
        box(-0.475, -0.425, -0.475, -0.425, 0, 0.479),
        box(0.425, 0.475, -0.475, -0.425, 0, 0.479),
        box(-0.475, -0.425, 0.425, 0.475, 0, 0.479),
        box(0.425, 0.475, 0.425, 0.475, 0, 0.479),
        box(-0.5, 0.5, -0.5, 0.5, 0.479, 0.51)
      ],
      surfaceType: SURFACE_STONE
    }
  ]
]);

export const getPropProfile = (file: string): PropProfile | null => PROP_PROFILES.get(file) ?? null;

export const listSolidPropFiles = (): string[] => [...PROP_PROFILES.keys()];

/** Nearest quarter turn of a three.js rotation.y; a positive quarter maps (x, y) to (y, -x). */
export const toQuarterTurns = (yaw: number): number => {
  const raw = Number.isFinite(yaw) ? yaw : 0;
  let wrapped = raw % (Math.PI * 2);
  if (wrapped < 0) {
    wrapped += Math.PI * 2;
  }
  return Math.round(wrapped / (Math.PI / 2)) & 3;
};

const rotatePart = (part: PropColliderPart, quarterTurns: number): PropColliderPart => {
  const { minX, maxX, minY, maxY, minZ, maxZ } = part;
  if (quarterTurns === 1) {
    return box(minY, maxY, -maxX, -minX, minZ, maxZ);
  }
  if (quarterTurns === 2) {
    return box(-maxX, -minX, -maxY, -minY, minZ, maxZ);
  }
  if (quarterTurns === 3) {
    return box(-maxY, -minY, minX, maxX, minZ, maxZ);
  }
  return part;
};

/** Adds the prop's boxes and returns the next free collider id. */
export const appendPropColliders = (
  colliders: AabbCollider[],
  nextId: number,
  placement: PropPlacement
): number => {
  const profile = getPropProfile(placement.file);
  let id = nextId;
  for (const raw of profile?.parts ?? []) {
    const part = rotatePart(raw, placement.quarterTurns);
    colliders.push({
      id: id++,
      minX: placement.centerX + part.minX * placement.scale,
      maxX: placement.centerX + part.maxX * placement.scale,
      minY: placement.centerY + part.minY * placement.scale,
      maxY: placement.centerY + part.maxY * placement.scale,
      minZ: Math.max(0, placement.baseZ + part.minZ * placement.scale),
      maxZ: placement.baseZ + part.maxZ * placement.scale,
      surfaceType: profile!.surfaceType
    });
  }
  return id;
};
