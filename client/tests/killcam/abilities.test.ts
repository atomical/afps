import * as THREE from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildKillClip } from '../../src/killcam/clip';
import { KillCamHistory } from '../../src/killcam/history';
import { createReplayStage } from '../../src/killcam/stage';
import { AbilityKind, type StateSnapshot } from '../../src/net/protocol';
import type { ThreeLike } from '../../src/types';
import { TICK_RATE, batch, makeKill, recordTrack } from './helpers';

vi.mock('../../src/environment/weapon_viewmodel', () => ({ loadWeaponViewmodel: async () => null }));
const manager = vi.hoisted(() => ({ onFootstep: undefined as undefined | ((step: object) => void) }));
vi.mock('../../src/players/remote_avatars', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/players/remote_avatars')>();
  return {
    ...actual,
    createRemoteAvatarManager: (options: Parameters<typeof actual.createRemoteAvatarManager>[0]) => {
      manager.onFootstep = options.onFootstep as typeof manager.onFootstep;
      return actual.createRemoteAvatarManager(options);
    }
  };
});

const GRAPPLING = { playerFlags: 1 << 6, grappleXQ: 0, grappleYQ: -1500, grappleZQ: 900 } as Partial<StateSnapshot>;
const ability = (playerId: string, kind: AbilityKind, x: number, y: number) => ({
  type: 'AbilityUsedFx' as const,
  playerId,
  ability: kind,
  posXQ: x * 100,
  posYQ: y * 100,
  posZQ: 0,
  dirYawQ: 0
});

const setup = (history: KillCamHistory) => {
  const scene = new THREE.Scene();
  const audio = { playPositional: vi.fn().mockReturnValue(true) };
  const stage = createReplayStage({
    three: THREE as unknown as ThreeLike,
    scene: scene as never,
    camera: new THREE.PerspectiveCamera() as never,
    audio,
    getBaseFov: () => 70,
    resolveAdsFovMultiplier: () => 1,
    getFxSettings: () => ({ muzzleFlash: true, tracers: true }),
    liveObjects: []
  });
  stage.start(buildKillClip(history, makeKill(), TICK_RATE)!);
  const layer = scene.children[0]!;
  const count = () => layer.children.filter((child) => child.visible && (child as THREE.Mesh).isMesh).length;
  return { scene, stage, audio, layer, count, keys: () => audio.playPositional.mock.calls.map(([key]) => key as string) };
};

const record = (killer: (tick: number) => Partial<StateSnapshot> = () => ({}), me: typeof killer = () => ({})) => {
  const history = new KillCamHistory();
  recordTrack(history, 'killer', 0, 330, (tick) => ({ posX: 0, posY: 5, ...killer(tick) }));
  recordTrack(history, 'me', 0, 330, (tick) => ({ posX: 0, posY: -5, health: tick >= 300 ? 0 : 100, ...me(tick) }));
  return history;
};

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

it('replays dashes and shockwaves of everyone once', () => {
  const history = record();
  history.recordEvents(batch(250, ability('me', AbilityKind.Dash, 0, -5), ability('killer', AbilityKind.Dash, 0, 5)));
  history.recordEvents(batch(270, ability('killer', AbilityKind.Shockwave, 0, 5)));
  const t = setup(history);
  t.stage.render(249, 0.016, 0);
  const before = t.count();
  t.stage.render(251, 0.016, 16);
  expect(t.keys()).toEqual(['fx:dash', 'fx:dash']);
  // The killer is the camera: only the victim's dash leaves streaks.
  expect(t.count()).toBe(before + 5);
  t.stage.render(271, 0.5, 500);
  expect(t.keys()).toEqual(['fx:dash', 'fx:dash', 'fx:shockwave']);
  expect(t.count()).toBe(before + 1);
  t.stage.stop(600);
  expect(t.scene.children).toHaveLength(0);
});

it('shows the ropes of the killer and of others only while they hang on them', () => {
  const roped = (tick: number) => (tick >= 240 && tick < 270 ? GRAPPLING : {});
  const t = setup(record(roped, roped));
  t.stage.render(235, 0.016, 0);
  const before = t.count();
  t.stage.render(250, 0.016, 16);
  expect(t.count()).toBe(before + 2);
  t.stage.render(280, 0.016, 32);
  expect(t.count()).toBe(before);
});

it('plays the steps of replayed players through the replay', () => {
  const t = setup(record());
  t.stage.render(250, 0.016, 100);
  manager.onFootstep!({ clientId: 'me', gait: 'walk', position: { x: 0, y: 0, z: -5 } });
  expect(t.keys()).toEqual(['footstep']);
});
