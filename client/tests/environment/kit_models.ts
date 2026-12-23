import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type Vec3 = [number, number, number];

export const kitDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../public/assets/environments/cc0/kenney_city_kit_suburban_20'
);

/** The triangles of a kit model, straight from its GLB. */
export const readTriangles = (file: string): Vec3[][] => {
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
