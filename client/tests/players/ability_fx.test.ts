import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { AbilityKind } from '../../src/net/protocol';
import { FIRST_PERSON_ROPE_HAND, createAbilityFx, offsetFromView, playAbility } from '../../src/players/ability_fx';
import type { SceneLike, ThreeLike } from '../../src/types';

const setup = () => {
  const scene = new THREE.Scene();
  const fx = createAbilityFx(THREE as unknown as ThreeLike, scene as unknown as SceneLike);
  const meshes = () => scene.children.filter((child) => child.visible) as THREE.Mesh[];
  /** Ends of a unit box stretched along its z axis. */
  const ends = (mesh: THREE.Object3D) => {
    mesh.updateMatrixWorld(true);
    return [-0.5, 0.5].map((z) => new THREE.Vector3(0, 0, z).applyMatrix4(mesh.matrixWorld));
  };
  return { scene, fx, meshes, ends };
};

describe('ability effects', () => {
  it('stretches each rope exactly from the hand to the anchor and hides it when let go', () => {
    const { fx, meshes, ends } = setup();
    const ropes = [
      { hand: { x: 1, y: 1.5, z: -2 }, anchor: { x: -4, y: 9, z: 6 } },
      { hand: { x: 0, y: 1, z: 0 }, anchor: { x: 0, y: 8, z: 0 } }
    ];
    fx.setRopes(ropes);
    expect(meshes()).toHaveLength(2);
    ropes.forEach((rope, i) => {
      const [a, b] = ends(meshes()[i]!);
      expect(a!.distanceTo(rope.hand as THREE.Vector3)).toBeLessThan(1e-3);
      expect(b!.distanceTo(rope.anchor as THREE.Vector3)).toBeLessThan(1e-3);
    });
    fx.setRopes([ropes[1]!]);
    expect(meshes()).toHaveLength(1);
    fx.setRopes([]);
    expect(meshes()).toHaveLength(0);
  });

  it('sends dash streaks the way the player went and cleans up', () => {
    const { scene, fx, ends } = setup();
    fx.dash({ x: 5, y: 0, z: 5 }, Math.PI / 2); // towards +x
    fx.update(0.15);
    for (const mesh of scene.children) {
      const [tail, head] = ends(mesh);
      expect(head!.x).toBeGreaterThan(tail!.x + 0.3);
      expect(head!.z).toBeCloseTo(tail!.z, 5);
      expect(head!.x).toBeLessThan(5 + 2.5);
    }
    fx.update(0.2);
    expect(scene.children).toHaveLength(0);
  });

  it('grows a shockwave to the radius that is really hit', () => {
    const { scene, fx } = setup();
    fx.shockwave({ x: 1, y: 0.85, z: 2 });
    fx.update(0.39);
    expect(scene.children[0]!.position.toArray()).toEqual([1, 0.85, 2]);
    expect(scene.children[0]!.scale.x).toBeGreaterThan(5.9);
    expect(scene.children[0]!.scale.x).toBeLessThanOrEqual(6);
    fx.update(0.1);
    expect(scene.children).toHaveLength(0);
  });

  it('never keeps more than a few effects alive', () => {
    const { scene, fx } = setup();
    for (let i = 0; i < 100; i += 1) {
      fx.shockwave({ x: i, y: 0, z: 0 });
    }
    expect(scene.children.length).toBeLessThanOrEqual(16);
    fx.clear();
    expect(scene.children).toHaveLength(0);
  });

  it('only sounds a dash for the player who makes it', () => {
    const { scene, fx } = setup();
    const audio = { playPositional: vi.fn().mockReturnValue(true) };
    const use = { ability: AbilityKind.Dash, position: { x: 0, y: 0, z: 0 }, yaw: 0 };
    playAbility(fx, audio, use, true);
    expect(scene.children).toHaveLength(0);
    playAbility(fx, audio, use, false);
    expect(scene.children.length).toBeGreaterThan(0);
    expect(audio.playPositional.mock.calls.map(([key]) => key)).toEqual(['fx:dash', 'fx:dash']);
    playAbility(fx, audio, { ...use, ability: AbilityKind.None }, false);
    expect(audio.playPositional).toHaveBeenCalledTimes(2);
  });

  it('places the first person hand like the camera would', () => {
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(3, 1.6, -2);
    const [yaw, pitch] = [0.8, 0.4];
    camera.rotation.set(-pitch, -yaw, 0, 'YXZ');
    camera.updateMatrixWorld(true);
    const { right, up, forward } = FIRST_PERSON_ROPE_HAND;
    const expected = new THREE.Vector3(right, up, -forward).applyMatrix4(camera.matrixWorld);
    const actual = offsetFromView(camera.position, yaw, pitch, FIRST_PERSON_ROPE_HAND);
    expect(expected.distanceTo(actual as THREE.Vector3)).toBeLessThan(1e-6);
  });
});
