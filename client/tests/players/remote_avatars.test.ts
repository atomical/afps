// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCharacterCatalog } from '../../src/characters/catalog';
import type { PlayerProfile } from '../../src/net/protocol';
import { createRemoteAvatarManager } from '../../src/players/remote_avatars';
import type { NetworkSnapshot, SceneLike, ThreeLike } from '../../src/types';
import { WEAPON_SLOTS } from '../../src/weapons/config';

// These tests run the avatar manager against the shipped character and weapon GLBs,
// because the behaviour depends on real bone names, hierarchies and clips.
const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');
const FLAG_CROUCHED = 1 << 5;
const PLAYER = 'remote-player';
const FRAME = 1 / 60;

const snapshot = (overrides: Partial<NetworkSnapshot> = {}): NetworkSnapshot =>
  ({
    type: 'StateSnapshot',
    serverTick: 0,
    lastProcessedInputSeq: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
    velX: 0,
    velY: 0,
    velZ: 0,
    weaponSlot: 0,
    ammoInMag: 1,
    dashCooldown: 0,
    health: 100,
    kills: 0,
    deaths: 0,
    viewYawQ: 0,
    viewPitchQ: 0,
    playerFlags: 0,
    weaponHeatQ: 0,
    loadoutBits: 0,
    clientId: PLAYER,
    ...overrides
  }) as NetworkSnapshot;

const createHarness = async (characterId: string, threeOverrides: Record<string, unknown> = {}) => {
  const scene = new THREE.Scene();
  const manager = createRemoteAvatarManager({
    three: { ...THREE, Sprite: undefined, ...threeOverrides } as unknown as ThreeLike,
    scene: scene as unknown as SceneLike
  });
  manager.setCatalog(await loadCharacterCatalog());
  manager.setProfile({ clientId: PLAYER, nickname: 'Remote', characterId } as PlayerProfile);
  const root = () => scene.children[scene.children.length - 1]!;
  const bone = (name: string) => {
    const found = root().getObjectByName(name);
    if (!found) {
      throw new Error(`missing bone ${name}`);
    }
    return found;
  };
  const weapon = () => bone('WristR').children.find((child) => !(child as THREE.Bone).isBone)!;
  const weaponMeshCount = () => {
    let count = 0;
    weapon().traverse((node) => {
      count += (node as THREE.Mesh).isMesh ? 1 : 0;
    });
    return count;
  };
  const run = (frames: number, overrides: Partial<NetworkSnapshot> = {}) => {
    for (let i = 0; i < frames; i += 1) {
      manager.upsertSnapshot(snapshot(overrides), 0);
      manager.update(FRAME);
    }
    root().updateMatrixWorld(true);
  };
  const equip = async (slot: number) => {
    run(1, { weaponSlot: slot });
    await vi.waitFor(() => expect(weaponMeshCount()).toBeGreaterThan(0), { timeout: 5000 });
  };
  run(1);
  await vi.waitFor(() => expect(manager.listAvatars()[0]?.modelUrl).toBeTruthy(), {
    timeout: 5000
  });
  await equip(0);
  return { scene, manager, root, bone, weapon, weaponMeshCount, run, equip };
};

// These load the shipped GLBs, which can exceed the 5 s default on a busy machine.
describe('remote avatars', { timeout: 30_000 }, () => {
  beforeEach(() => {
    vi.stubGlobal('self', globalThis);
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('ProgressEvent', class {});
    vi.stubGlobal(
      'Request',
      class {
        constructor(readonly url: string) {}
      }
    );
    vi.stubGlobal('fetch', async (input: string | { url: string }) => {
      const url = typeof input === 'string' ? input : input.url;
      const file = path.join(publicDir, decodeURI(url));
      return existsSync(file)
        ? new Response(readFileSync(file), { status: 200 })
        : new Response('', { status: 404 });
    });
    // Embedded textures cannot be decoded without a browser.
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows the new weapon when switching between weapons that share a model file', async () => {
    const avatar = await createHarness('beach');
    await avatar.equip(WEAPON_SLOTS.indexOf('SHOTGUN_PUMP'));
    await avatar.equip(WEAPON_SLOTS.indexOf('SHOTGUN_AUTO'));
    expect(avatar.weaponMeshCount()).toBeGreaterThan(0);
  });

  it('does not play an unrelated clip while airborne when the rig has no jump clip', async () => {
    const started: string[] = [];
    const reset = THREE.AnimationAction.prototype.reset;
    vi.spyOn(THREE.AnimationAction.prototype, 'reset').mockImplementation(function (
      this: THREE.AnimationAction
    ) {
      started.push(this.getClip().name);
      return reset.call(this);
    });
    const avatar = await createHarness('beach');
    avatar.run(10, { posZ: 0.8, velZ: 5 });
    expect(started).toEqual([]);
    avatar.run(10, { posZ: 0.8, velZ: 5, velX: 4 });
    expect(started).toEqual(['Run']);
  });

  it('leaves kneel bones to the animation while standing', async () => {
    const avatar = await createHarness('beach');
    avatar.run(30, { velX: 5 });
    for (const name of ['Torso', 'UpperLegL', 'LowerLegL', 'FootL']) {
      const poses = new Set<string>();
      for (let i = 0; i < 20; i += 1) {
        avatar.run(1, { velX: 5 });
        poses.add(
          avatar
            .bone(name)
            .quaternion.toArray()
            .map((value) => value.toFixed(4))
            .join()
        );
      }
      expect(poses.size, name).toBeGreaterThan(5);
    }
  });

  it.each(['beach', 'adventurer'])('keeps the feet of a crouching %s on the ground', async (id) => {
    const avatar = await createHarness(id);
    const bounds = () => new THREE.Box3().setFromObject(avatar.root(), true);
    avatar.run(60);
    const standing = bounds();
    const standingFoot = avatar.bone('FootL').position.clone();

    for (let i = 0; i < 60; i += 1) {
      avatar.run(1, { playerFlags: FLAG_CROUCHED });
      expect(bounds().min.y).toBeGreaterThan(-0.12);
    }
    const crouched = bounds();
    expect(Math.abs(crouched.min.y)).toBeLessThan(0.06);
    expect(crouched.max.y).toBeLessThan(standing.max.y - 0.4);

    avatar.run(120);
    expect(bounds().min.y).toBeCloseTo(standing.min.y, 1);
    expect(avatar.bone('FootL').position.distanceTo(standingFoot)).toBeLessThan(0.02);
  });

  it('does not compound the finger grip across weapon switches', async () => {
    const avatar = await createHarness('beach');
    const rifle = 0;
    const pistol = WEAPON_SLOTS.indexOf('PISTOL_9MM');
    avatar.run(120, { weaponSlot: rifle });
    const grip = avatar.bone('Middle2R').quaternion.clone();
    for (let i = 0; i < 3; i += 1) {
      await avatar.equip(pistol);
      avatar.run(60, { weaponSlot: pistol });
      await avatar.equip(rifle);
      avatar.run(60, { weaponSlot: rifle });
    }
    expect(avatar.bone('Middle2R').quaternion.angleTo(grip)).toBeLessThan(0.01);
  });

  it.each(['beach', 'adventurer'])('points the weapon of a %s where the player looks', async (id) => {
    const avatar = await createHarness(id);
    const elevation = () => {
      const barrel = new THREE.Vector3(0, 0, -1).transformDirection(avatar.weapon().matrixWorld);
      return Math.asin(barrel.y);
    };
    for (const viewYawQ of [0, 12000]) {
      // Look pitch is positive when aiming down.
      const pitchQ = 6000;
      const look = (viewPitchQ: number) => {
        avatar.run(120, { viewYawQ, viewPitchQ });
        return elevation();
      };
      const level = look(0);
      expect(look(pitchQ)).toBeLessThan(level - 0.2);
      expect(look(-pitchQ)).toBeGreaterThan(level + 0.2);
    }

    avatar.run(120);
    const rest = elevation();
    for (let i = 0; i < 4; i += 1) {
      avatar.manager.pulseWeaponRecoil(PLAYER, i, 0);
    }
    avatar.manager.update(1e-4);
    avatar.root().updateMatrixWorld(true);
    expect(elevation()).toBeGreaterThan(rest + 0.01);
  });

  it('releases nameplate and skeleton GPU resources when an avatar is pruned', async () => {
    const context = new Proxy({}, { get: () => () => {}, set: () => true });
    vi.stubGlobal('document', {
      createElement: () => ({ width: 0, height: 0, getContext: () => context })
    });
    const avatar = await createHarness('beach', { Sprite: THREE.Sprite });
    let texture: THREE.Texture | null = null;
    let material: THREE.SpriteMaterial | null = null;
    const skeletons = new Set<THREE.Skeleton>();
    avatar.root().traverse((node) => {
      if ((node as THREE.Sprite).isSprite) {
        material = (node as THREE.Sprite).material;
        texture = material.map;
      }
      if ((node as THREE.SkinnedMesh).isSkinnedMesh) {
        skeletons.add((node as THREE.SkinnedMesh).skeleton);
      }
    });
    expect(texture).not.toBeNull();
    expect(skeletons.size).toBeGreaterThan(0);
    const released = [texture!, material!, ...skeletons].map((resource) =>
      vi.spyOn(resource as { dispose: () => void }, 'dispose')
    );

    avatar.manager.prune(60_000);

    expect(avatar.manager.listAvatars()).toHaveLength(0);
    expect(avatar.scene.children).toHaveLength(0);
    released.forEach((dispose) => expect(dispose).toHaveBeenCalled());
  });
});
