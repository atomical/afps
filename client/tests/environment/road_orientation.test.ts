import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { generateProceduralRetroUrbanMap } from '../../src/environment/procedural_map';

type Vec3 = [number, number, number];
type Side = 'N' | 'E' | 'S' | 'W';
interface RoadTile {
  file: string;
  position: Vec3;
  rotation?: Vec3;
}

const kitDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../public/assets/environments/cc0/kenney_city_kit_suburban_20'
);

// North is +z in the scene.
const SIDES: Record<Side, [number, number]> = { N: [0, 1], E: [1, 0], S: [0, -1], W: [-1, 0] };

// These do not have a regular one-tile edge profile to sample, but are laid out like
// the plain piece they replace.
const LAID_OUT_LIKE: Record<string, string> = {
  'roads/road-straight-half.glb': 'roads/road-straight.glb',
  'roads/road-straight-barrier.glb': 'roads/road-straight.glb',
  'roads/road-straight-barrier-half.glb': 'roads/road-straight.glb',
  'roads/road-side.glb': 'roads/road-straight.glb',
  'roads/road-curve.glb': 'roads/road-bend.glb',
  'roads/road-curve-pavement.glb': 'roads/road-bend.glb'
};

const readTriangles = (file: string): Vec3[][] => {
  const data = readFileSync(path.join(kitDir, 'glb', file));
  const jsonLength = data.readUInt32LE(12);
  const gltf = JSON.parse(data.toString('utf8', 20, 20 + jsonLength));
  const binStart = 20 + jsonLength + 8;
  const readAccessor = (index: number): number[][] => {
    const accessor = gltf.accessors[index];
    const view = gltf.bufferViews[accessor.bufferView];
    const width = { SCALAR: 1, VEC3: 3 }[accessor.type as 'SCALAR' | 'VEC3'];
    const size = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 }[accessor.componentType as 5121]!;
    const start = binStart + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    const stride = view.byteStride ?? width * size;
    return Array.from({ length: accessor.count }, (_row, row) =>
      Array.from({ length: width }, (_col, col) => {
        const at = start + row * stride + col * size;
        if (accessor.componentType === 5126) return data.readFloatLE(at);
        return data.readUIntLE(at, size);
      })
    );
  };
  const triangles: Vec3[][] = [];
  for (const node of gltf.nodes) {
    if (node.mesh === undefined) continue;
    const offset = node.translation ?? [0, 0, 0];
    for (const primitive of gltf.meshes[node.mesh].primitives) {
      const points = readAccessor(primitive.attributes.POSITION).map(
        (point) => point.map((value, axis) => value + offset[axis]) as Vec3
      );
      const indices = readAccessor(primitive.indices).map((entry) => entry[0]!);
      for (let i = 0; i < indices.length; i += 3) {
        triangles.push([points[indices[i]!]!, points[indices[i + 1]!]!, points[indices[i + 2]!]!]);
      }
    }
  }
  return triangles;
};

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
  const source = LAID_OUT_LIKE[file] ?? file;
  let open = openingsCache.get(source);
  if (!open) {
    const triangles = readTriangles(source);
    open = (Object.keys(SIDES) as Side[]).filter((side) => {
      const [dx, dz] = SIDES[side];
      const at = (along: number) =>
        surfaceHeight(triangles, dx * 0.485 + dz * along, dz * 0.485 + dx * along);
      const middle = at(0.01);
      return Number.isFinite(middle) && middle < at(0.45) - 0.005 && middle < at(-0.45) - 0.005;
    });
    openingsCache.set(source, open);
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
      expectConnected(
        roads.filter((entry) => entry.position[1] === 0),
        map.tileSize
      );
      for (const tile of roads.filter((entry) => entry.position[1] > 0)) {
        const axis = neighbourSides(
          roads.filter((entry) => entry.position[1] > 0),
          tile,
          map.tileSize
        );
        expect(placedOpenings(tile), tile.file).toBe(/N|S/.test(axis) ? 'NS' : 'EW');
      }
    }
  });
});
