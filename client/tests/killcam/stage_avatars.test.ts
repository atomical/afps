// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadCharacterCatalog } from '../../src/characters/catalog';
import { buildKillClip } from '../../src/killcam/clip';
import { KillCamHistory } from '../../src/killcam/history';
import { createReplayStage } from '../../src/killcam/stage';
import type { PlayerProfile } from '../../src/net/protocol';
import type { ThreeLike } from '../../src/types';
import { TICK_RATE, makeKill, makeSnapshot, recordTrack } from './helpers';

vi.mock('../../src/environment/weapon_viewmodel', () => ({ loadWeaponViewmodel: async () => null }));

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');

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
    const file = path.join(publicDir, decodeURI(typeof input === 'string' ? input : input.url));
    return existsSync(file) ? new Response(readFileSync(file)) : new Response('', { status: 404 });
  });
  // Embedded textures cannot be decoded without a browser.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('draws the shipped character exactly where each replayed tick puts it', { timeout: 30_000 }, async () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const stage = createReplayStage({
    three: { ...THREE, Sprite: undefined } as unknown as ThreeLike,
    scene: scene as never,
    camera: camera as never,
    audio: { playPositional: () => true },
    getBaseFov: () => 70,
    resolveAdsFovMultiplier: () => 1,
    getFxSettings: () => ({ muzzleFlash: true, tracers: true }),
    liveObjects: []
  });
  const catalog = await loadCharacterCatalog();
  stage.setCatalog(catalog);
  stage.setProfile({ clientId: 'me', nickname: 'Me', characterId: 'beach' } as PlayerProfile);
  stage.warm(makeSnapshot('me', 900), 0);

  const speed = 5;
  const history = new KillCamHistory();
  recordTrack(history, 'killer', 0, 330, () => ({ posX: 4, posY: 30 }));
  recordTrack(history, 'me', 0, 330, (tick) => ({
    posX: (Math.min(tick, 300) / TICK_RATE) * speed,
    velX: tick < 300 ? speed : 0,
    health: tick >= 300 ? 0 : 100
  }));
  const clip = buildKillClip(history, makeKill(), TICK_RATE)!;
  const head = () => scene.getObjectByName('Head')?.getWorldPosition(new THREE.Vector3());
  await vi.waitFor(
    () => {
      stage.start(clip);
      stage.render(clip.startTick, 0, 0);
      expect(head()).toBeTruthy();
    },
    { timeout: 20_000 }
  );

  // Live play is already past these ticks, and the clip is shown twice.
  for (const nowMs of [100_000, 200_000]) {
    stage.start(clip);
    for (let tick = clip.startTick; tick <= clip.endTick; tick += 1) {
      stage.render(tick, 1 / TICK_RATE, nowMs + tick);
      const point = head()!;
      if (tick < 300 - clip.aimLagTicks) {
        // Leaning into the run puts the head a little ahead of the feet.
        const offset = point.x - (tick / TICK_RATE) * speed;
        expect(Math.abs(offset), `tick ${tick}`).toBeLessThan(0.35);
        expect(point.y, `tick ${tick}`).toBeGreaterThan(1.2);
      }
    }
    expect(head()!.y).toBeLessThan(1.2);
    stage.stop(nowMs + 1000);
  }
});
