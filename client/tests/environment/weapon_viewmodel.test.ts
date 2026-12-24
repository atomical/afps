import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isViewmodelHands } from '../../src/environment/viewmodel_hands';
import { loadWeaponViewmodel } from '../../src/environment/weapon_viewmodel';

let loadMock: ReturnType<typeof vi.fn>;
let shouldThrow = false;

const GLTFLoader = vi.fn(function MockGLTFLoader(this: { load?: typeof loadMock }) {
  if (shouldThrow) {
    throw new Error('boom');
  }
  this.load = loadMock;
});

vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader
}));

const makeVector = () => ({
  x: 0,
  y: 0,
  z: 0,
  set: vi.fn()
});

const makeScene = () => ({
  add: vi.fn(),
  position: makeVector(),
  rotation: { x: 0, y: 0, z: 0 }
});

const makeCamera = () => ({
  add: vi.fn(),
  position: makeVector(),
  rotation: { x: 0, y: 0, z: 0 }
});

describe('loadWeaponViewmodel', () => {
  beforeEach(() => {
    loadMock = vi.fn();
    shouldThrow = false;
    GLTFLoader.mockClear();
  });

  it('attaches a launcher viewmodel to the camera', async () => {
    const scene = makeScene();
    const camera = makeCamera();
    const positionSet = vi.fn();
    const scaleSet = vi.fn();
    const root = {
      position: { x: 0, y: 0, z: 0, set: positionSet },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { set: scaleSet }
    };

    loadMock.mockImplementation((file: string, onLoad: (gltf: { scene: typeof root }) => void) => {
      onLoad({ scene: root });
    });

    await loadWeaponViewmodel({ scene: scene as unknown as any, camera: camera as unknown as any, weaponId: 'launcher' });

    expect(loadMock).toHaveBeenCalled();
    expect(loadMock.mock.calls[0][0]).toContain('blaster-f.glb');
    expect(positionSet).toHaveBeenCalledWith(0.4, -0.36, -0.72);
    expect(root.rotation.x).toBeCloseTo(0.06);
    expect(root.rotation.y).toBeCloseTo(0.08);
    expect(scaleSet).toHaveBeenCalledWith(0.6, 0.6, 0.6);
    expect(scene.add).toHaveBeenCalledWith(camera);
    expect(camera.add).toHaveBeenCalledWith(root);
  });

  it('falls back to the default viewmodel when the id is unknown', async () => {
    const scene = makeScene();
    const camera = { position: makeVector(), rotation: { x: 0, y: 0, z: 0 } };
    const root = {
      position: { x: 0, y: 0, z: 0, set: vi.fn() },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { set: vi.fn() }
    };

    loadMock.mockImplementation((file: string, onLoad: (gltf: { scene: typeof root }) => void) => {
      onLoad({ scene: root });
    });

    await loadWeaponViewmodel({ scene: scene as unknown as any, camera: camera as unknown as any, weaponId: 'unknown' });

    expect(loadMock.mock.calls[0][0]).toContain('blaster-a.glb');
    expect(scene.add).toHaveBeenCalledWith(camera);
    expect(scene.add).toHaveBeenCalledWith(root);
  });

  it('warns when the loader reports an error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scene = makeScene();
    const camera = makeCamera();

    loadMock.mockImplementation(
      (_file: string, _onLoad: unknown, _onProgress: unknown, onError: (error: Error) => void) => {
        onError(new Error('bad'));
      }
    );

    await loadWeaponViewmodel({ scene: scene as unknown as any, camera: camera as unknown as any, weaponId: 'rifle' });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('weapon viewmodel failed'), expect.any(Error));
    warn.mockRestore();
  });

  it('warns when the loader cannot be created', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scene = makeScene();
    const camera = makeCamera();
    shouldThrow = true;

    await loadWeaponViewmodel({ scene: scene as unknown as any, camera: camera as unknown as any, weaponId: 'rifle' });

    expect(warn).toHaveBeenCalledWith('weapon viewmodel load skipped', expect.any(Error));
    warn.mockRestore();
  });

  const loadGun = async (gun: THREE.Group) => {
    loadMock.mockImplementation((_file: string, onLoad: (gltf: { scene: THREE.Group }) => void) => {
      onLoad({ scene: gun });
    });
    return loadWeaponViewmodel({
      scene: makeScene() as never,
      camera: makeCamera() as never,
      weaponId: 'AR_556',
      attach: false
    });
  };

  it('puts hands inside the gun, made anew for each load', async () => {
    const first = new THREE.Group();
    const second = new THREE.Group();
    await loadGun(first);
    await loadGun(second);
    const [handsA, handsB] = [first, second].map((gun) => gun.children.find(isViewmodelHands) as THREE.Mesh);
    expect(handsA).toBeDefined();
    // The gun's owner disposes of everything inside it, so nothing here may be shared.
    expect(handsA!.geometry).not.toBe(handsB!.geometry);
    expect(handsA!.material).not.toBe(handsB!.material);
  });

  it('still returns the gun when the hands cannot be made', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const gun = new THREE.Group();
    gun.add = () => {
      throw new Error('no hands');
    };
    expect(await loadGun(gun)).toBe(gun);
    expect(warn).toHaveBeenCalledWith('weapon viewmodel has no hands', expect.any(Error));
    warn.mockRestore();
  });
});
