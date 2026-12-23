import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateProceduralRetroUrbanMap } from '../../src/environment/procedural_map';
import { kitDir, readTriangles, type Vec3 } from './kit_models';

type Side = 'N' | 'E' | 'S' | 'W';
interface RoadTile {
  file: string;
  position: Vec3;
  rotation?: Vec3;
  scale?: number;
}

// North is +z in the scene.
const SIDES: Record<Side, [number, number]> = { N: [0, 1], E: [1, 0], S: [0, -1], W: [-1, 0] };

const surfaceHeight = (triangles: Vec3[][], x: number, z: number) => {
  let height = Number.NEGATIVE_INFINITY;
  for (const [a, b, c] of triangles as Array<[Vec3, Vec3, Vec3]>) {
    const det = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
    if (Math.abs(det) < 1e-9) continue;
    const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / det;
    const v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / det;
    if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
    height = Math.max(height, u * a[1] + v * b[1] + (1 - u - v) * c[1]);
  }
  return height;
};

// Asphalt sits lower than the kerbs, so a side is open when its middle is lower than
// both of its corners.
const openingsCache = new Map<string, Side[]>();
const modelOpenings = (file: string): Side[] => {
  let open = openingsCache.get(file);
  if (!open) {
    const triangles = readTriangles(file);
    open = (Object.keys(SIDES) as Side[]).filter((side) => {
      const [dx, dz] = SIDES[side];
      const at = (along: number) =>
        surfaceHeight(triangles, dx * 0.485 + dz * along, dz * 0.485 + dx * along);
      const middle = at(0.01);
      return Number.isFinite(middle) && middle < at(0.45) - 0.005 && middle < at(-0.45) - 0.005;
    });
    openingsCache.set(file, open);
  }
  return open;
};

const placedOpenings = (tile: RoadTile) => {
  const yaw = tile.rotation?.[1] ?? 0;
  return modelOpenings(tile.file)
    .map((side) => {
      const [x, z] = SIDES[side];
      const worldX = Math.round(x * Math.cos(yaw) + z * Math.sin(yaw));
      const worldZ = Math.round(-x * Math.sin(yaw) + z * Math.cos(yaw));
      return (Object.keys(SIDES) as Side[]).find(
        (entry) => SIDES[entry][0] === worldX && SIDES[entry][1] === worldZ
      )!;
    })
    .sort()
    .join('');
};

const neighbourSides = (tiles: RoadTile[], tile: RoadTile, tileSize: number) =>
  (Object.keys(SIDES) as Side[])
    .filter((side) =>
      tiles.some(
        (other) =>
          Math.abs(other.position[0] - tile.position[0] - SIDES[side][0] * tileSize) < 1e-6 &&
          Math.abs(other.position[2] - tile.position[2] - SIDES[side][1] * tileSize) < 1e-6
      )
    )
    .sort()
    .join('');

const expectConnected = (tiles: RoadTile[], tileSize: number) => {
  expect(tiles.length).toBeGreaterThan(0);
  for (const tile of tiles) {
    expect(placedOpenings(tile), `${tile.file} at ${tile.position.join()}`).toBe(
      neighbourSides(tiles, tile, tileSize)
    );
  }
};

describe('road tile orientation', () => {
  it('lines up the static map roads with their neighbours', () => {
    const manifest = JSON.parse(readFileSync(path.join(kitDir, 'map.json'), 'utf8')) as {
      placements: RoadTile[];
    };
    expectConnected(
      manifest.placements.filter((entry) => entry.file.startsWith('roads/')),
      4
    );
  });

  it.each(['legacy', 'advanced'] as const)('lines up %s generator roads', (generator) => {
    for (const seed of [1, 42, 1337, 9001]) {
      const map = generateProceduralRetroUrbanMap({ seed, arenaHalfSize: 30, generator });
      const roads = map.placements.filter((entry) => entry.kind === 'road');
      const elevated = roads.filter((entry) => entry.file === 'roads/road-bridge.glb');
      expectConnected(
        roads.filter((entry) => !elevated.includes(entry)),
        map.tileSize
      );
      for (const tile of elevated) {
        const axis = neighbourSides(elevated, tile, map.tileSize);
        expect(placedOpenings(tile), tile.file).toBe(/N|S/.test(axis) ? 'NS' : 'EW');
      }
      // Street tiles are one unit wide, so this is what makes neighbours touch.
      for (const tile of roads) {
        expect(tile.scale, tile.file).toBe(map.tileSize);
      }
    }
  });
});
