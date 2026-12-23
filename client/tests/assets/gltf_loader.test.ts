import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createGltfLoader } from '../../src/assets/gltf_loader';

const ROOT = resolve(__dirname, '../..');
const MODELS = join(ROOT, 'public/assets/characters/ultimate_modular_men/models');

describe('createGltfLoader', () => {
  it('opens the compressed character models with their skeleton and clips', async () => {
    const loader = await createGltfLoader();
    const files = readdirSync(MODELS).filter((file) => file.endsWith('.glb'));
    expect(files).toHaveLength(11);
    for (const file of files) {
      const bytes = readFileSync(join(MODELS, file));
      const gltf = await loader.parseAsync(new Uint8Array(bytes).buffer, '');
      const skinned: THREE.SkinnedMesh[] = [];
      gltf.scene.traverse((node: THREE.Object3D) => {
        if ((node as THREE.SkinnedMesh).isSkinnedMesh) {
          skinned.push(node as THREE.SkinnedMesh);
        }
      });
      expect(skinned.length, file).toBeGreaterThan(0);
      expect(skinned[0]!.skeleton.bones, file).toHaveLength(62);
      expect(gltf.animations, file).toHaveLength(24);
      expect(gltf.scene.getObjectByName('WristR'), file).toBeTruthy();
      gltf.scene.updateMatrixWorld(true);
      const height = new THREE.Box3().setFromObject(gltf.scene).getSize(new THREE.Vector3()).y;
      expect(height, file).toBeGreaterThan(1.7);
      expect(height, file).toBeLessThan(2.1);
    }
  }, 60_000);

  it('is the only place that creates a loader', () => {
    const sources = readdirSync(join(ROOT, 'src'), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts'))
      .filter((file) => readFileSync(join(ROOT, 'src', file), 'utf8').includes('new GLTFLoader('));
    expect(sources).toEqual([join('assets', 'gltf_loader.ts')]);
  });
});
