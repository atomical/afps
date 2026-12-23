import { PROCEDURAL_MAP_CONSTANTS, type RetroMapPlacement } from './procedural_map';

const FILE = 'fence.glb';
const SCALE = 4.2;
const PANEL_WIDTH = 0.475;
const PANEL_HALF_DEPTH = 0.0375;

/**
 * Fence panels whose inner face lies on the arena bounds, so that the edge players and shots stop
 * at is visible. They need no colliders: the bounds already block.
 */
export const buildBoundaryFence = (arenaHalfSize: number): RetroMapPlacement[] => {
  const half = arenaHalfSize / PROCEDURAL_MAP_CONSTANTS.mapScale;
  const count = Math.max(1, Math.round((half * 2) / (PANEL_WIDTH * SCALE)));
  const step = (half * 2) / count;
  const offset = half + PANEL_HALF_DEPTH * SCALE;
  const panels: RetroMapPlacement[] = [];
  const add = (x: number, z: number, yaw: number) =>
    panels.push({ file: FILE, position: [x, 0, z], rotation: [0, yaw, 0], scale: SCALE });
  for (let i = 0; i < count; i += 1) {
    const along = -half + (i + 0.5) * step;
    for (const side of [-offset, offset]) {
      add(along, side, 0);
      add(side, along, Math.PI / 2);
    }
  }
  return panels;
};
