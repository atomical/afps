import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { ThreeLike } from '../../src/types';
import { buildKillClip } from '../../src/killcam/clip';
import { KillCamHistory } from '../../src/killcam/history';
import { createReplayStage } from '../../src/killcam/stage';
import { KillCause } from '../../src/net/protocol';
import { SIM_CONFIG, resolveEyeHeight } from '../../src/sim/config';
import { TICK_RATE, batch, makeKill, makeSnapshot, recordTrack, shotTrace } from './helpers';

const viewmodelMock = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('../../src/environment/weapon_viewmodel', () => ({ loadWeaponViewmodel: viewmodelMock.load }));
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    load(_url: string, _onLoad: unknown, _onProgress: unknown, onError: () => void) {
      onError();
    }
  }
}));

const avatarUpdate = vi.hoisted(() => vi.fn());
vi.mock('../../src/players/remote_avatars', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/players/remote_avatars')>();
  return {
    ...actual,
    createRemoteAvatarManager: (...args: Parameters<typeof actual.createRemoteAvatarManager>) => {
      const manager = actual.createRemoteAvatarManager(...args);
      return {
        ...manager,
        update: (deltaSeconds: number) => {
          avatarUpdate(deltaSeconds);
          manager.update(deltaSeconds);
        }
      };
    }
  };
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const setup = (fov = 70) => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 100);
  scene.add(camera);
  const live = new THREE.Group();
  scene.add(live);
  const audio = { playPositional: vi.fn().mockReturnValue(true) };
  const fxSettings = { muzzleFlash: true, tracers: true };
  const stage = createReplayStage({
    three: THREE as unknown as ThreeLike,
    scene: scene as never,
    camera: camera as never,
    audio,
    getBaseFov: () => fov,
    resolveAdsFovMultiplier: () => 0.5,
    getFxSettings: () => fxSettings,
    liveObjects: [live as never]
  });
  const layer = () => scene.children.find((child) => child !== camera && child !== live);
  /** Avatars are the layer's children that are not effects: they carry a position we can recognise. */
  const visibleAt = (x: number, z: number) =>
    (layer()?.children ?? []).filter(
      (child) => child.visible && Math.abs(child.position.x - x) < 0.01 && Math.abs(child.position.z - z) < 0.01
    );
  return { scene, camera, live, audio, fxSettings, stage, layer, visibleAt };
};

const makeHistory = () => {
  const history = new KillCamHistory();
  recordTrack(history, 'killer', 0, 330, () => ({ posX: 4, posY: 10, viewYawQ: 0, viewPitchQ: 3000 }));
  recordTrack(history, 'me', 0, 330, (tick) => ({ posX: 7, posY: -5, health: tick >= 300 ? 0 : 100 }));
  recordTrack(history, 'other', 0, 330, () => ({ posX: -9, posY: 2 }));
  return history;
};

describe('replay stage', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    viewmodelMock.load.mockReset();
    viewmodelMock.load.mockImplementation(async () => new THREE.Group());
  });
  afterEach(() => warn.mockRestore());

  it('looks through the killer, hides them, and shows everyone else', () => {
    const t = setup();
    const clip = buildKillClip(makeHistory(), makeKill(), TICK_RATE)!;
    t.stage.start(clip);
    const view = t.stage.render(290, 0.016, 1000);
    expect(view.position).toEqual({ x: 4, y: resolveEyeHeight(SIM_CONFIG), z: 10 });
    expect(view.pitch).toBeGreaterThan(0);
    expect(view.hidden).toEqual([t.live]);
    expect(t.visibleAt(7, -5)).toHaveLength(1);
    expect(t.visibleAt(-9, 2)).toHaveLength(1);
    expect(t.visibleAt(4, 10)).toHaveLength(0);
  });

  it('leaves nothing in the scene afterwards, and starts clean the next time', async () => {
    const t = setup();
    const clip = buildKillClip(makeHistory(), makeKill(), TICK_RATE)!;
    const before = [...t.scene.children];
    t.stage.warm(makeSnapshot('me', 1), 0);
    expect(t.scene.children).toEqual(before);
    t.stage.start(clip);
    t.stage.render(290, 0.016, 1000);
    await flush();
    t.stage.render(291, 0.016, 1016);
    expect(t.camera.children).toHaveLength(1);
    t.stage.stop(1100);
    expect(t.scene.children).toEqual(before);
    expect(t.camera.children).toHaveLength(0);

    // A player who is not in the next clip must not linger where the last replay left them.
    const history = new KillCamHistory();
    recordTrack(history, 'killer', 600, 900, () => ({ posX: 4 }));
    recordTrack(history, 'me', 600, 900, () => ({ posX: 1 }));
    t.stage.start(buildKillClip(history, makeKill({ tick: 870 }), TICK_RATE)!);
    t.stage.render(860, 0.016, 2000);
    const other = t.layer()!.children.filter((child) => Math.abs(child.position.x + 9) < 0.01);
    expect(other.every((child) => child.position.y < -500)).toBe(true);
  });

  it('replays shots once with sound, flash, tracer and impact', () => {
    const t = setup();
    const history = makeHistory();
    history.recordEvents(
      batch(
        280,
        { type: 'ShotFiredFx', shooterId: 'killer', weaponSlot: 0, shotSeq: 1, dryFire: false },
        shotTrace(1, 7, -5, 1)
      )
    );
    t.stage.start(buildKillClip(history, makeKill(), TICK_RATE)!);
    t.stage.render(279, 0.016, 1000);
    const meshes = t.layer()!.children.length;
    expect(t.audio.playPositional).not.toHaveBeenCalled();
    t.stage.render(281, 0.016, 1016);
    expect(t.audio.playPositional).toHaveBeenCalledTimes(1);
    expect(t.layer()!.children.length).toBe(meshes + 3);
    t.stage.render(282, 0.016, 1032);
    expect(t.audio.playPositional).toHaveBeenCalledTimes(1);
  });

  it('honours the muzzle flash and tracer settings', () => {
    const t = setup();
    Object.assign(t.fxSettings, { muzzleFlash: false, tracers: false });
    const history = makeHistory();
    history.recordEvents(batch(280, shotTrace(1, 7, -5, 0)));
    t.stage.start(buildKillClip(history, makeKill(), TICK_RATE)!);
    t.stage.render(279, 0.016, 1000);
    const meshes = t.layer()!.children.length;
    t.stage.render(281, 0.016, 1016);
    expect(t.layer()!.children.length).toBe(meshes);
  });

  it('does not play a burst of sounds after a stalled frame', () => {
    const t = setup();
    const history = makeHistory();
    for (let i = 0; i < 10; i += 1) {
      history.recordEvents(batch(200 + i * 9, shotTrace(i, 7, -5)));
    }
    t.stage.start(buildKillClip(history, makeKill(), TICK_RATE)!);
    t.stage.render(190, 0.016, 1000);
    t.stage.render(281, 1.5, 2500);
    expect(t.audio.playPositional.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('flies projectiles and removes them at the impact', () => {
    const t = setup();
    const history = makeHistory();
    const at = { posXQ: 0, posYQ: 0, posZQ: 100 };
    history.recordEvents(
      batch(240, {
        type: 'ProjectileSpawnFx',
        shooterId: 'killer',
        weaponSlot: 1,
        shotSeq: 1,
        projectileId: 9,
        ...at,
        velXQ: 600,
        velYQ: 0,
        velZQ: 0,
        ttlQ: 500
      })
    );
    history.recordEvents(
      batch(300, {
        type: 'ProjectileImpactFx',
        projectileId: 9,
        hitWorld: true,
        targetId: '',
        ...at,
        normalOctX: 0,
        normalOctY: 0,
        surfaceType: 0
      })
    );
    t.stage.start(buildKillClip(history, makeKill({ cause: KillCause.Explosion }), TICK_RATE)!);
    t.stage.render(270, 0.016, 1000);
    expect(t.visibleAt(3, 0)).toHaveLength(1);
    t.stage.render(280, 0.016, 1016);
    expect(t.visibleAt(3, 0)).toHaveLength(0);
    expect(t.visibleAt(4, 0)).toHaveLength(1);
    t.stage.render(300, 0.016, 1032);
    expect(t.visibleAt(6, 0)).toHaveLength(0);
    expect(t.audio.playPositional).toHaveBeenLastCalledWith('impact', expect.anything(), expect.anything());
  });

  it('zooms with the killer and lowers the camera when they crouch', () => {
    const t = setup();
    const history = new KillCamHistory();
    recordTrack(history, 'killer', 0, 330, () => ({ playerFlags: (1 << 0) | (1 << 5) }));
    recordTrack(history, 'me', 0, 330);
    const clip = buildKillClip(history, makeKill(), TICK_RATE)!;
    t.stage.start(clip);
    const view = t.stage.render(clip.startTick, 0, 1000);
    expect(view.fov).toBe(35);
    const wide = setup(90);
    wide.stage.start(clip);
    expect(wide.stage.render(clip.startTick, 0, 1000).fov).toBe(45);
    expect(view.position.y).toBeCloseTo(resolveEyeHeight(SIM_CONFIG, resolveEyeHeight(SIM_CONFIG), true));
  });

  it('turns blasts to the camera and lets effects burn out while the last frame is held', () => {
    const t = setup();
    const history = makeHistory();
    const flat = { hitWorld: true, targetId: '', posXQ: 0, posYQ: 0, posZQ: 0, normalOctX: 0, normalOctY: 0, surfaceType: 0 };
    history.recordEvents(batch(328, { type: 'ProjectileImpactFx', projectileId: 9, ...flat }));
    const clip = buildKillClip(history, makeKill({ cause: KillCause.Explosion }), TICK_RATE)!;
    t.stage.start(clip);
    t.stage.render(327, 0.016, 1000);
    const before = new Set(t.layer()!.children);
    const view = t.stage.render(clip.endTick, 0.016, 1016);
    const blast = t.layer()!.children.find((child) => !before.has(child))!;
    expect(blast.visible).toBe(true);
    expect(avatarUpdate).toHaveBeenLastCalledWith(0.016);
    const facing = new THREE.Vector3(0, 0, 1).applyEuler(blast.rotation);
    const toCamera = new THREE.Vector3(view.position.x, view.position.y, view.position.z).normalize();
    expect(Math.abs(facing.dot(toCamera))).toBeCloseTo(1, 2);

    for (let i = 0; i < 25; i += 1) {
      t.stage.render(clip.endTick, 0.016, 1032 + i * 16);
    }
    expect(blast.visible).toBe(false);
    // Bodies stand still on the held frame instead of running on the spot.
    expect(avatarUpdate).toHaveBeenLastCalledWith(0);
  });
});
