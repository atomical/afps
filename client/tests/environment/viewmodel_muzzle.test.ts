import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  findMuzzleLocal,
  resolveViewmodelTracer,
  viewmodelPointToWorld
} from '../../src/environment/viewmodel_muzzle';
import type { CameraLike, Object3DLike } from '../../src/types';

const scratch = new THREE.Vector3();
const asObject = (value: unknown) => value as Object3DLike;

const makeGun = () => {
  const root = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.3, 0.5));
  const barrel = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 0.4));
  barrel.position.set(0, 0.1, -0.4);
  root.add(body, barrel);
  root.position.set(0.4, -0.34, -0.72);
  root.rotation.set(0.05, 0.1, 0);
  root.scale.setScalar(0.6);
  return root;
};

describe('viewmodel muzzle', () => {
  it('finds the centre of the barrel tip in root space', () => {
    const muzzle = findMuzzleLocal(asObject(makeGun()), scratch)!;
    expect(muzzle.x).toBeCloseTo(0);
    expect(muzzle.y).toBeCloseTo(0.1);
    expect(muzzle.z).toBeCloseTo(-0.6);
  });

  it('returns null for models without geometry', () => {
    expect(findMuzzleLocal(asObject(new THREE.Group()), scratch)).toBeNull();
    expect(findMuzzleLocal(asObject({ position: {}, rotation: {} }), scratch)).toBeNull();
  });

  it('follows the camera and stays on the gun at any field of view', () => {
    const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 100);
    const gun = makeGun();
    camera.add(gun);
    const local = findMuzzleLocal(asObject(gun), scratch)!;
    camera.position.set(3, 1.6, -5);
    camera.rotation.set(-0.4, 1.2, 0, 'YXZ');

    for (const fov of [70, 70 * 0.68]) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
      const world = viewmodelPointToWorld(camera as unknown as CameraLike, asObject(gun), local, scratch);
      const inView = camera.worldToLocal(new THREE.Vector3(world.x, world.y, world.z));
      expect(inView.x).toBeGreaterThan(0.3);
      expect(inView.y).toBeLessThan(-0.2);
      expect(inView.z).toBeLessThan(-0.9);
    }
  });

  it('aims the tracer from the gun at the point the shot reached', () => {
    const shotDir = { x: 0, y: 0, z: -1 };
    const muzzle = { x: 0.4, y: 1.3, z: -1 };
    const tracer = resolveViewmodelTracer(muzzle, { x: 0, y: 1.6, z: -10 }, shotDir)!;
    expect(muzzle.x + tracer.dir.x * tracer.length).toBeCloseTo(0);
    expect(muzzle.y + tracer.dir.y * tracer.length).toBeCloseTo(1.6);
    expect(muzzle.z + tracer.dir.z * tracer.length).toBeCloseTo(-10);
    // The gun reaches through a wall closer than its barrel.
    expect(resolveViewmodelTracer(muzzle, { x: 0, y: 1.6, z: -0.5 }, shotDir)).toBeNull();
    expect(resolveViewmodelTracer(muzzle, muzzle, shotDir)).toBeNull();
  });
});
