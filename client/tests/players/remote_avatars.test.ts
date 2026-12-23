// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCharacterCatalog } from '../../src/characters/catalog';
import type { PlayerProfile } from '../../src/net/protocol';
import { decodePitchQ, decodeYawQ } from '../../src/net/quantization';
import { createRemoteAvatarManager, type AvatarFootstep } from '../../src/players/remote_avatars';
import type { NetworkSnapshot, SceneLike, ThreeLike } from '../../src/types';
import { WEAPON_SLOTS } from '../../src/weapons/config';

// These tests run the avatar manager against the shipped character and weapon GLBs,
// because the behaviour depends on real bone names, hierarchies and clips.
const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');
const FLAG_SPRINT = 1 << 1;
const FLAG_SHIELD = 1 << 3;
const FLAG_CROUCHED = 1 << 5;
const FLAG_GRAPPLING = 1 << 6;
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
  const steps: AvatarFootstep[] = [];
  const manager = createRemoteAvatarManager({
    three: { ...THREE, Sprite: undefined, ...threeOverrides } as unknown as ThreeLike,
    scene: scene as unknown as SceneLike,
    onFootstep: (step) => steps.push(step)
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
  return { scene, manager, steps, root, bone, weapon, weaponMeshCount, run, equip };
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

  it('tucks the legs of an airborne player and lands without a pop', async () => {
    const avatar = await createHarness('beach');
    const foot = (side: string) => avatar.bone(`Foot${side}`).getWorldPosition(new THREE.Vector3());
    avatar.run(30);
    const rest = foot('R').y;
    avatar.run(20, { posZ: 1, velZ: 5 });
    expect(foot('R').y - 1).toBeGreaterThan(rest + 0.25);
    expect(foot('L').z).toBeGreaterThan(foot('R').z + 0.2);
    avatar.run(20, { posZ: 1, velZ: -6 });
    expect(foot('R').y - 1).toBeLessThan(rest + 0.25);
    // Standing on a roof is not flying.
    avatar.run(40, { posZ: 3 });
    expect(foot('R').y - 3).toBeCloseTo(rest, 2);
  });

  it.each([
    ['forward', 0, -5],
    ['backward', 0, 5],
    ['right', 5, 0],
    ['left', -5, 0],
    ['diagonally', 3.54, -3.54],
    ['at a sprint', 0, -7.5],
    ['slowly', 0, -1]
  ])('keeps planted feet still when moving %s', async (_name, velX, velY) => {
    const avatar = await createHarness('beach');
    let distance = 0;
    const step = () => {
      distance += FRAME;
      avatar.run(1, { velX, velY, posX: velX * distance, posY: velY * distance });
      return ['L', 'R'].map((side) => avatar.bone(`Foot${side}`).getWorldPosition(new THREE.Vector3()));
    };
    for (let i = 0; i < 60; i += 1) {
      step();
    }
    const frames = Array.from({ length: 120 }, step);
    const lowest = Math.min(...frames.flat().map((point) => point.y));
    const slides: number[] = [];
    frames.slice(1).forEach((feet, i) =>
      feet.forEach((point, side) => {
        const previous = frames[i]![side]!;
        if (point.y < lowest + 0.015 && previous.y < lowest + 0.015) {
          slides.push(Math.hypot(point.x - previous.x, point.z - previous.z) / FRAME);
        }
      })
    );
    expect(slides.length).toBeGreaterThan(10);
    expect(slides.reduce((sum, value) => sum + value, 0) / slides.length).toBeLessThan(0.3);
  });

  it('faces the view while the legs follow the direction of travel', async () => {
    const avatar = await createHarness('beach');
    // The hip bones sit either side of the pelvis, so the line between them shows its heading.
    const hipHeading = () => {
      const left = avatar.bone('UpperLegL').getWorldPosition(new THREE.Vector3());
      const right = avatar.bone('UpperLegR').getWorldPosition(new THREE.Vector3());
      return Math.atan2(right.z - left.z, right.x - left.x);
    };
    const average = (overrides: Partial<NetworkSnapshot>) => {
      avatar.run(60, overrides);
      let sum = 0;
      for (let i = 0; i < 48; i += 1) {
        avatar.run(1, overrides);
        sum += hipHeading() / 48;
      }
      return sum;
    };
    const straight = average({ velY: -5 });
    expect(average({ velX: 3.54, velY: -3.54 }) - straight).toBeCloseTo(Math.PI / 4, 0);
    const barrel = new THREE.Vector3(0, 0, -1).transformDirection(avatar.weapon().matrixWorld);
    expect(barrel.z).toBeLessThan(-0.999);
  });

  it('keeps the feet planted while looking around and steps when turning far', async () => {
    const avatar = await createHarness('beach');
    const yaw = (degrees: number) => ({ viewYawQ: Math.round((degrees / 180) * 32767) });
    const foot = () => avatar.bone('FootL').getWorldPosition(new THREE.Vector3());
    avatar.run(60);
    const planted = foot();
    avatar.run(60, yaw(30));
    expect(foot().distanceTo(planted)).toBeLessThan(0.01);
    avatar.run(60, yaw(90));
    expect(foot().distanceTo(planted)).toBeGreaterThan(0.1);
  });

  it('holds the weapon with both hands', async () => {
    const avatar = await createHarness('beach');
    for (const overrides of [{}, { velY: -5 }, { playerFlags: FLAG_CROUCHED }, { viewPitchQ: 9000 }]) {
      avatar.run(60, overrides);
      const weapon = new THREE.Box3().setFromObject(avatar.weapon()).expandByScalar(0.06);
      for (const name of ['Middle2L', 'Middle2R']) {
        expect(weapon.containsPoint(avatar.bone(name).getWorldPosition(new THREE.Vector3())), name).toBe(true);
      }
    }
  });

  it('closes the fingers towards the palm', async () => {
    const avatar = await createHarness('beach');
    avatar.run(60);
    for (const side of ['L', 'R']) {
      const tip = avatar.bone(`Middle3${side}`).getWorldPosition(new THREE.Vector3());
      // The back of the hand is +Z.
      expect(avatar.bone(`Wrist${side}`).worldToLocal(tip).z).toBeLessThan(-0.03);
    }
  });

  it('does not sink into the ground when killed while crouched', async () => {
    const avatar = await createHarness('beach');
    avatar.run(60, { playerFlags: FLAG_CROUCHED });
    for (let i = 0; i < 70; i += 1) {
      avatar.run(1, { health: 0 });
      expect(new THREE.Box3().setFromObject(avatar.root(), true).min.y).toBeGreaterThan(-0.15);
    }
    const fallen = new THREE.Box3().setFromObject(avatar.root(), true);
    expect(fallen.max.y).toBeLessThan(0.8);
    avatar.run(1);
    expect(avatar.bone('Head').getWorldPosition(new THREE.Vector3()).y).toBeGreaterThan(1.3);
  });

  it('shows a shield only while it is up', async () => {
    const avatar = await createHarness('beach');
    const shield = () =>
      avatar.root().children.find((child) => (child as THREE.Mesh).geometry?.type === 'SphereGeometry');
    expect(shield()).toBeUndefined();
    avatar.run(30, { playerFlags: FLAG_SHIELD });
    expect(shield()?.visible).toBe(true);
    avatar.run(60);
    expect(shield()?.visible).toBe(false);
  });

  it('reports the muzzle of the drawn weapon', async () => {
    const avatar = await createHarness('beach');
    avatar.run(60);
    const muzzle = avatar.manager.getMuzzlePosition(PLAYER)!;
    // In front of the player at chest height, looking along -Z.
    expect(muzzle.z).toBeLessThan(-0.4);
    expect(muzzle.y).toBeGreaterThan(1);
    expect(muzzle.y).toBeLessThan(1.5);
    expect(avatar.manager.getMuzzlePosition('nobody')).toBeNull();
  });

  it('keeps the run animation on the torso and legs while standing', async () => {
    const avatar = await createHarness('beach');
    avatar.run(30, { velY: -5 });
    for (const name of ['Torso', 'UpperLegL', 'LowerLegL', 'FootL']) {
      const poses = new Set<string>();
      for (let i = 0; i < 20; i += 1) {
        avatar.run(1, { velY: -5 });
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

  /** Walks forward and reports the legs (skin below knee height) relative to the player's own centre. */
  const measureLegs = (avatar: Awaited<ReturnType<typeof createHarness>>, speed: number, playerFlags = 0) => {
    let seconds = 0;
    let reach = 0;
    let lowest = Infinity;
    let knee = Infinity;
    const point = new THREE.Vector3();
    for (let i = 0; i < 150; i += 1) {
      seconds += FRAME;
      const posY = -speed * seconds;
      avatar.run(1, { velY: -speed, posY, playerFlags });
      if (i < 60 || i % 2 === 1) {
        continue;
      }
      for (const side of ['L', 'R']) {
        knee = Math.min(knee, avatar.bone(`LowerLeg${side}`).getWorldPosition(point).y);
      }
      avatar.root().traverse((node) => {
        const mesh = node as THREE.SkinnedMesh;
        if (!mesh.isSkinnedMesh || !mesh.visible) {
          return;
        }
        for (let v = 0; v < mesh.geometry.attributes.position!.count; v += 7) {
          mesh.getVertexPosition(v, point).applyMatrix4(mesh.matrixWorld);
          lowest = Math.min(lowest, point.y);
          if (point.y < 0.5) {
            reach = Math.max(reach, Math.hypot(point.x, point.z - posY));
          }
        }
      });
    }
    return { reach, lowest, knee };
  };

  // The server's hit cylinder is 0.5 m wide. A lifted shoe tip may leave it briefly, a whole shin may not.
  it.each([
    ['walking', 5, 0],
    ['sprinting', 7.5, FLAG_SPRINT],
    ['crouched', 2.5, FLAG_CROUCHED]
  ])('keeps the legs close to the hit cylinder while %s', async (_name, speed, flags) => {
    const legs = measureLegs(await createHarness('beach'), speed, flags);
    expect(legs.reach).toBeGreaterThan(0.4);
    expect(legs.reach).toBeLessThan(0.62);
  });

  it('keeps the trailing knee and shoe above the ground in a crouch walk', async () => {
    const legs = measureLegs(await createHarness('adventurer'), 2.5, FLAG_CROUCHED);
    expect(legs.knee).toBeGreaterThan(0.12);
    expect(legs.lowest).toBeGreaterThan(-0.03);
  });

  it('reports a footstep where and when each foot comes down', async () => {
    const avatar = await createHarness('beach');
    avatar.run(60);
    avatar.steps.length = 0;
    const travel = (speed: number, playerFlags: number) => {
      const before = avatar.steps.length;
      for (let i = 0; i < 120; i += 1) {
        const posY = -speed * (i + 1) * FRAME;
        avatar.run(1, { velY: -speed, posY, playerFlags });
        for (const step of avatar.steps.slice(before)) {
          expect(step.position.y).toBeCloseTo(0, 5);
        }
      }
      return avatar.steps.slice(before);
    };
    const walked = travel(5, 0);
    expect(walked.length).toBeGreaterThanOrEqual(5);
    expect(walked.length).toBeLessThanOrEqual(16);
    expect(walked.every((step) => step.clientId === PLAYER && step.gait === 'walk')).toBe(true);
    // The last step was made right under the player, not where they started.
    expect(Math.abs(walked.at(-1)!.position.z + 10)).toBeLessThan(2);
    expect(travel(7.5, FLAG_SPRINT).slice(1).every((step) => step.gait === 'sprint')).toBe(true);
    expect(travel(2.5, FLAG_CROUCHED).slice(1).every((step) => step.gait === 'crouch')).toBe(true);
    avatar.run(30);
    const standing = avatar.steps.length;
    avatar.run(120);
    expect(avatar.steps.length).toBe(standing);
    // Holding the sprint key without the speed for it is still a walk.
    expect(travel(5, FLAG_SPRINT).slice(1).every((step) => step.gait === 'walk')).toBe(true);
    avatar.run(20, { posZ: 2, velZ: 4 });
    const airborne = avatar.steps.length;
    avatar.run(60, { posZ: 2, velZ: 4, velY: -5 });
    expect(avatar.steps.length).toBe(airborne);
  });

  it('holds the grapple rope in the left hand, pointing at its anchor', async () => {
    const avatar = await createHarness('beach');
    avatar.run(60);
    expect(avatar.manager.listRopes()).toEqual([]);
    const flags = { playerFlags: FLAG_GRAPPLING, grappleXQ: 300, grappleYQ: -900, grappleZQ: 700, posZ: 1, velZ: 3 };
    avatar.run(60, flags);
    const [rope] = avatar.manager.listRopes();
    expect(rope!.anchor).toEqual({ x: 3, y: 7, z: -9 });
    const hand = avatar.bone('WristL').getWorldPosition(new THREE.Vector3());
    expect(hand.distanceTo(rope!.hand as THREE.Vector3)).toBeLessThan(1e-6);
    const shoulder = avatar.bone('UpperArmL').getWorldPosition(new THREE.Vector3());
    const arm = hand.clone().sub(shoulder).normalize();
    const toAnchor = new THREE.Vector3(3, 7, -9).sub(shoulder).normalize();
    expect(arm.angleTo(toAnchor)).toBeLessThan(0.15);
    avatar.run(1, { ...flags, health: 0 });
    expect(avatar.manager.listRopes()).toEqual([]);
    avatar.run(1);
    expect(avatar.manager.listRopes()).toEqual([]);
  });

  it('hangs the shirt over the trousers, once for all players who share a model', async () => {
    const avatar = await createHarness('beach');
    avatar.manager.setProfile({ clientId: 'second', nickname: 'Two', characterId: 'beach' } as PlayerProfile);
    avatar.manager.upsertSnapshot(snapshot({ clientId: 'second' }), 0);
    await vi.waitFor(() => expect(avatar.manager.listAvatars()[1]?.modelUrl).toBeTruthy(), { timeout: 5000 });
    const lowest = (root: THREE.Object3D, material: string, from: number) => {
      let y = Infinity;
      root.traverse((node: THREE.Object3D) => {
        const mesh = node as THREE.SkinnedMesh;
        if (mesh.isSkinnedMesh && (mesh.material as THREE.Material).name === material) {
          const position = mesh.geometry.getAttribute('position');
          for (let i = 0; i < position.count; i += 1) {
            y = position.getY(i) > from ? Math.min(y, position.getY(i)) : y;
          }
        }
      });
      return y;
    };
    // The white waistband lies above 0.98 m; as shipped the shirt ends at 1.02 m.
    expect(lowest(avatar.root(), 'LightBrown', 0)).toBeLessThan(0.98);
    expect(lowest(avatar.root(), 'LightBrown', 0)).toBeGreaterThan(0.95);
  });

  it('removes a player who left at once', async () => {
    const avatar = await createHarness('beach');
    avatar.manager.remove(PLAYER);
    expect(avatar.manager.listAvatars()).toEqual([]);
    expect(avatar.scene.children).toHaveLength(0);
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
      const pitch = decodePitchQ(pitchQ);
      expect(look(0)).toBeCloseTo(0, 3);
      expect(look(pitchQ)).toBeCloseTo(-pitch, 3);
      expect(look(-pitchQ)).toBeCloseTo(pitch, 3);
      const barrel = new THREE.Vector3(0, 0, -1).transformDirection(avatar.weapon().matrixWorld);
      expect(Math.atan2(barrel.x, -barrel.z)).toBeCloseTo(decodeYawQ(viewYawQ), 3);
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
