import { describe, expect, it } from 'vitest';
import { getPropProfile, listSolidPropFiles } from '../../src/environment/map_props';
import { readTriangles, type Vec3 } from './kit_models';

const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t
];

/** Points all over a model's surface, at most `step` apart. */
const surfacePoints = (file: string, step: number) => {
  const points: Vec3[] = [];
  for (const [a, b, c] of readTriangles(file) as Array<[Vec3, Vec3, Vec3]>) {
    const longest = Math.max(
      Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
      Math.hypot(b[0] - c[0], b[1] - c[1], b[2] - c[2]),
      Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2])
    );
    const steps = Math.ceil(longest / step);
    for (let i = 0; i <= steps; i += 1) {
      const left = lerp(a, b, i / steps);
      const right = lerp(a, c, i / steps);
      for (let j = 0; j <= i; j += 1) {
        points.push(i === 0 ? left : lerp(left, right, j / i));
      }
    }
  }
  return points;
};

const distanceToBox = (value: number, min: number, max: number) =>
  Math.max(min - value, value - max, 0);

// Model units; props are drawn three to seven times this size.
const SURFACE_TOLERANCE = 0.036;
const GROUND_PLATE = 0.02;
const LAMP_ARM = 0.55; // well above anyone's head

describe('prop colliders', () => {
  const solid = listSolidPropFiles().filter((file) => getPropProfile(file)!.parts.length > 0);

  it.each(solid)('cover what is drawn of %s, and nothing else', (file) => {
    const parts = getPropProfile(file)!.parts;
    // The model's z axis is the collider's y.
    const points = surfacePoints(file, 0.02).map(([x, y, z]) => ({ x, y: z, z: y }));
    const distance = (point: { x: number; y: number; z: number }, part: (typeof parts)[number]) =>
      Math.hypot(
        distanceToBox(point.x, part.minX, part.maxX),
        distanceToBox(point.y, part.minY, part.maxY),
        distanceToBox(point.z, part.minZ, part.maxZ)
      );

    const uncovered = points.filter(
      (point) =>
        point.z > GROUND_PLATE &&
        !(file.startsWith('roads/light-') && point.z > LAMP_ARM) &&
        parts.every((part) => distance(point, part) > SURFACE_TOLERANCE)
    );
    expect(uncovered).toEqual([]);

    for (const part of parts) {
      const near = points.filter((point) => distance(point, part) < 0.01);
      const span = (axis: 'x' | 'y' | 'z') => {
        const values = near.map((point) => point[axis]);
        return [Math.min(...values), Math.max(...values)] as const;
      };
      const [minX, maxX] = span('x');
      const [minY, maxY] = span('y');
      const [minZ, maxZ] = span('z');
      const beyond = Math.max(
        minX - part.minX,
        part.maxX - maxX,
        minY - part.minY,
        part.maxY - maxY,
        minZ - part.minZ,
        part.maxZ - maxZ
      );
      expect(beyond, JSON.stringify(part)).toBeLessThan(0.01);
    }
  });

  it('lets players walk through small props that still stop shots', () => {
    expect(getPropProfile('roads/construction-cone.glb')?.parts).toEqual([]);
    expect(getPropProfile('roads/road-straight.glb')).toBeNull();
  });
});
