import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createViewmodelHands } from '../../src/environment/viewmodel_hands';
import { findMuzzleLocal } from '../../src/environment/viewmodel_muzzle';
import type { Object3DLike } from '../../src/types';
import { WEAPON_DEFS } from '../../src/weapons/config';
import { hasWeaponModel, resolveWeaponModelSpec } from '../../src/weapons/model_catalog';

const HIP_FOV = 70;
const AIM_FOV = 70 * 0.68;
const ASPECT = 16 / 9;

type OnScreen = { x: number; y: number; depth: number; fromHand: number };

/** Vertices of the hands as the player sees them: x and y run from -1 to 1 across the view. */
const project = (weaponId: string, fov: number): OnScreen[] => {
  const spec = resolveWeaponModelSpec(weaponId);
  const camera = new THREE.PerspectiveCamera(fov, ASPECT, 0.1, 100);
  const gun = new THREE.Group();
  gun.position.set(...spec.viewmodel.position);
  gun.rotation.set(...spec.viewmodel.rotation);
  gun.scale.setScalar(spec.viewmodel.scale);
  const hands = createViewmodelHands(spec);
  gun.add(hands);
  gun.updateMatrixWorld(true);
  const holds = [spec.hands.trigger, spec.hands.support]
    .filter((placement) => placement !== undefined)
    .map((placement) => gun.localToWorld(new THREE.Vector3(...placement.at)));
  const positions = hands.geometry.getAttribute('position');
  const points: OnScreen[] = [];
  for (let i = 0; i < positions.count; i += 1) {
    const point = gun.localToWorld(new THREE.Vector3().fromBufferAttribute(positions, i));
    const fromHand = Math.min(...holds.map((hold) => hold.distanceTo(point)));
    const depth = -point.z;
    point.applyMatrix4(camera.projectionMatrix);
    points.push({ x: point.x, y: point.y, depth, fromHand });
  }
  return points;
};

describe('viewmodel hands', () => {
  it.each(WEAPON_DEFS.map((weapon) => weapon.id))(
    '%s has a model, and a hand that shows on it',
    (id) => {
      // Without an entry the weapon would silently borrow the default gun.
      expect(hasWeaponModel(id)).toBe(true);
      const file = resolveWeaponModelSpec(id).file;
      expect(existsSync(resolve(__dirname, '../../public', file.replace(/^\//, '')))).toBe(true);

      const shown = project(id, HIP_FOV).filter(
        (point) =>
          point.depth > 0.1 &&
          point.fromHand < 0.1 &&
          Math.abs(point.x) < 1 &&
          Math.abs(point.y) < 1
      );
      expect(shown.length).toBeGreaterThan(50);
    }
  );

  it.each(WEAPON_DEFS.map((weapon) => weapon.id))('%s: hands leave the crosshair clear', (id) => {
    for (const fov of [HIP_FOV, AIM_FOV]) {
      const inFront = project(id, fov).filter((point) => point.depth > 0.1);
      expect(Math.max(...inFront.map((point) => point.y))).toBeLessThan(-0.3);
    }
  });

  it.each(WEAPON_DEFS.map((weapon) => weapon.id))('%s: sleeves end below the view', (id) => {
    const ends = project(id, HIP_FOV).filter((point) => point.fromHand > 0.36);
    expect(ends.length).toBeGreaterThan(0);
    for (const end of ends) {
      expect(end.depth < 0.1 || end.y < -1).toBe(true);
    }
  });

  it('leaves the measured muzzle where it was', () => {
    const gun = new THREE.Group();
    gun.add(new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.2)));
    const scratch = new THREE.Vector3();
    const before = findMuzzleLocal(gun as unknown as Object3DLike, scratch);
    // The supporting hand of this gun is further forward than the short box.
    gun.add(createViewmodelHands(resolveWeaponModelSpec('AR_556')));
    expect(findMuzzleLocal(gun as unknown as Object3DLike, scratch)).toEqual(before);
  });

  it('builds solid hands: every face points outwards on both sides', () => {
    const spec = resolveWeaponModelSpec('SMG_9MM');
    const both = createViewmodelHands(spec).geometry;
    const triggerOnly = createViewmodelHands({
      ...spec,
      hands: { trigger: spec.hands.trigger }
    }).geometry;
    // Signed volume is positive for outward faces. A mirrored hand with unflipped faces would subtract.
    const volume = (geometry: THREE.BufferGeometry) => {
      const positions = geometry.getAttribute('position');
      const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
      let total = 0;
      for (let i = 0; i < positions.count; i += 3) {
        a.fromBufferAttribute(positions, i);
        b.fromBufferAttribute(positions, i + 1);
        c.fromBufferAttribute(positions, i + 2);
        total += a.dot(b.cross(c)) / 6;
      }
      return total;
    };
    expect(volume(triggerOnly)).toBeGreaterThan(0);
    expect(volume(both)).toBeGreaterThan(volume(triggerOnly) * 1.5);
  });
});
