import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { resolveViewmodelScale } from '../../src/environment/viewmodel_fov';
import { attachWeaponViewmodel } from '../../src/environment/weapon_viewmodel';

describe('viewmodel field of view', () => {
  it('keeps the gun where it is on screen, hip and aimed', () => {
    const onScreen = (baseFov: number, zoom: number) => {
      const camera = new THREE.PerspectiveCamera(baseFov * zoom, 16 / 9, 0.1, 100);
      const mount = new THREE.Object3D();
      const gun = new THREE.Object3D();
      gun.position.set(0.4, -0.34, -0.85);
      attachWeaponViewmodel(new THREE.Scene() as never, camera as never, gun as never, mount as never);
      const scale = resolveViewmodelScale(camera.fov, baseFov);
      mount.scale.set(scale, scale, 1);
      camera.updateMatrixWorld(true);
      return gun.getWorldPosition(new THREE.Vector3()).project(camera);
    };
    for (const zoom of [1, 0.78, 0.68]) {
      const normal = onScreen(70, zoom);
      for (const fov of [55, 95]) {
        const point = onScreen(fov, zoom);
        expect(point.x).toBeCloseTo(normal.x, 5);
        expect(point.y).toBeCloseTo(normal.y, 5);
      }
    }
    expect(resolveViewmodelScale(54.6, 70)).toBe(1);
  });
});
