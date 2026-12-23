import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createTcpServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { build, preview, type PreviewServer } from 'vite';

const CLIENT_DIR = resolve(import.meta.dirname, '../..');
const AUTH_TOKEN = 'match-test';
// The default is to look once per drawn frame, and there may be hardly any.
const POLL_MS = 100;
/** Drawing is off by default: without a GPU, two pages take seconds per frame, and pixels are not under test here. */
export const DRAW = process.env.AFPS_MATCH_DRAW === '1';

const freePort = () =>
  new Promise<number>((done, fail) => {
    const probe = createTcpServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => done(port));
    });
  });

export interface Match {
  pageUrl: string;
  serverLog: () => string;
  stop: () => Promise<void>;
}

/** Starts a server and the page on an empty map, where nothing can block a shot. */
export const startMatch = async (serverArgs: string[] = []): Promise<Match> => {
  const dir = await mkdtemp(join(tmpdir(), 'afps-match-'));
  const manifest = JSON.stringify({ version: 1, seed: 1, yawChoices: [0], placements: [] });
  await writeFile(join(dir, 'map.json'), manifest);

  const serverPort = await freePort();
  const binary = resolve(process.env.AFPS_SERVER_BIN ?? join(CLIENT_DIR, '../server/build/afps_server'));
  let log = '';
  const server: ChildProcess = spawn(
    binary,
    [
      ...['--http', '--host', '127.0.0.1', '--port', String(serverPort), '--auth-token', AUTH_TOKEN],
      ...['--bots', '0'], // the test counts kills between its two players
      ...['--map-mode', 'static', '--map-manifest', join(dir, 'map.json')],
      ...serverArgs
    ],
    { cwd: join(CLIENT_DIR, '../server') }
  );
  // Also when the test runner dies without cleaning up.
  process.once('exit', () => server.kill());
  const failed = new Promise<never>((_, fail) => {
    server.once('error', fail);
    server.once('exit', (code) => fail(new Error(`server exited with ${code}\n${log.slice(-2000)}`)));
  });
  failed.catch(() => {});
  server.stdout?.on('data', (chunk) => (log += chunk));
  server.stderr?.on('data', (chunk) => (log += chunk));

  let page: PreviewServer | undefined;
  const stop = async () => {
    await page?.close();
    if (server.exitCode === null && server.signalCode === null && server.pid !== undefined) {
      const exited = new Promise((done) => server.once('exit', done));
      server.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true });
  };

  try {
    const healthy = async () => {
      const deadline = Date.now() + 60_000;
      while (!(await fetch(`http://127.0.0.1:${serverPort}/health`).then((r) => r.ok, () => false))) {
        if (Date.now() > deadline) {
          throw new Error(`server did not answer\n${log.slice(-2000)}`);
        }
        await new Promise((done) => setTimeout(done, 100));
      }
    };
    await Promise.race([healthy(), failed]);

    Object.assign(process.env, {
      VITE_SIGNALING_URL: `http://127.0.0.1:${serverPort}`,
      VITE_SIGNALING_AUTH_TOKEN: AUTH_TOKEN,
      VITE_PROCEDURAL_MAP: 'false',
      VITE_MAP_MANIFEST_URL: '/match-map.json'
    });
    // A production build, as players get it. The dev server compiles while the pages load, which is slow
    // and can leave a page waiting for a reload.
    const outDir = join(dir, 'page');
    await build({
      root: CLIENT_DIR,
      configFile: join(CLIENT_DIR, 'vite.config.ts'),
      logLevel: 'error',
      build: { outDir, emptyOutDir: true, minify: false, reportCompressedSize: false },
      plugins: [
        {
          name: 'match-test',
          enforce: 'pre',
          // The page keeps its state in module scope. Give the test a way to read it.
          transform: (code, id) =>
            id.endsWith('/src/main.ts')
              ? `${code}\n;(window as any).__match = { app, lastSnapshots, get id() { return localConnectionId; } };`
              : null
        }
      ]
    });
    await writeFile(join(outDir, 'match-map.json'), manifest);
    const pagePort = await freePort();
    page = await preview({
      root: CLIENT_DIR,
      configFile: false,
      logLevel: 'error',
      build: { outDir },
      preview: { host: '127.0.0.1', port: pagePort, strictPort: true }
    });
    return { pageUrl: `http://127.0.0.1:${pagePort}/`, serverLog: () => log, stop };
  } catch (error) {
    await stop();
    throw error;
  }
};

export interface PlayerView {
  health: number;
  kills: number;
  deaths: number;
}

interface MatchWindow {
  __match?: {
    app: {
      getPlayerPose: () => { posX: number; posY: number; posZ: number };
      getLookAngles: () => { yaw: number; pitch: number };
      applyLookDelta: (x: number, y: number) => void;
    };
    lastSnapshots: Map<string, PlayerView & { posX: number; posY: number; posZ: number; ammoInMag: number }>;
    id: string | null;
  };
}

const openPage = async (browser: Browser, url: string, name: string): Promise<Page> => {
  const page = await (await browser.newContext()).newPage();
  // Headless pages cannot lock the pointer.
  await page.addInitScript(() => {
    Object.defineProperty(document, 'pointerLockElement', { get: () => document.querySelector('#app canvas') });
  });
  if (!DRAW) {
    await page.addInitScript(() => {
      for (const context of [WebGLRenderingContext, WebGL2RenderingContext]) {
        context.prototype.drawArrays = () => {};
        context.prototype.drawElements = () => {};
      }
      WebGL2RenderingContext.prototype.drawArraysInstanced = () => {};
      WebGL2RenderingContext.prototype.drawElementsInstanced = () => {};
      // Ten frames a second is plenty: input, prediction and the network run on timers of their own.
      const nextFrame = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback) => window.setTimeout(() => nextFrame(callback), 100);
      window.cancelAnimationFrame = (id) => window.clearTimeout(id);
    });
  }
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await page.locator('.prejoin-input').fill(name, { timeout: 120_000 });
  await page.waitForFunction(
    () => document.querySelector<HTMLButtonElement>('.prejoin-join')?.disabled === false,
    null,
    { timeout: 120_000, polling: POLL_MS }
  );
  // The click handler, without waiting for the busy page to hold still under a mouse.
  await page.locator('.prejoin-join').dispatchEvent('click');
  return page;
};

/** Opens the page and asks to join, without waiting for the answer. */
export const requestJoin = openPage;

export const joinMatch = async (browser: Browser, url: string, name: string) => {
  const page = await openPage(browser, url, name);
  await page.waitForFunction(
    () => {
      const match = (window as unknown as MatchWindow).__match;
      return !!match?.id && match.lastSnapshots.has(match.id);
    },
    null,
    { timeout: 120_000, polling: POLL_MS }
  );
  const id = await page.evaluate(() => (window as unknown as MatchWindow).__match!.id!);
  /** What this page currently believes about a player. */
  const view = (playerId: string) =>
    page.evaluate((key): PlayerView | null => {
      const snapshot = (window as unknown as MatchWindow).__match!.lastSnapshots.get(key);
      return snapshot ? { health: snapshot.health, kills: snapshot.kills, deaths: snapshot.deaths } : null;
    }, playerId);
  return { page, id, view };
};

/** Walks towards the target and shoots, through the same key and mouse events a player causes. */
export const hunt = (page: Page, targetId: string) =>
  page.evaluate((target) => {
    const { app, lastSnapshots, id } = (window as unknown as MatchWindow).__match!;
    const key = (code: string, down: boolean) =>
      window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
    let firing = false;
    const setFiring = (next: boolean) => {
      if (next !== firing) {
        firing = next;
        window.dispatchEvent(new MouseEvent(next ? 'mousedown' : 'mouseup', { button: 0 }));
      }
    };
    window.setInterval(() => {
      const enemy = lastSnapshots.get(target);
      const own = lastSnapshots.get(id!);
      if (!enemy || !own) {
        return;
      }
      const from = app.getPlayerPose();
      const [dx, dy, dz] = [enemy.posX - from.posX, enemy.posY - from.posY, enemy.posZ + 0.9 - (from.posZ + 1.6)];
      const distance = Math.hypot(dx, dy, dz);
      const look = app.getLookAngles();
      const turn = Math.atan2(dx, -dy) - look.yaw;
      const yaw = Math.atan2(Math.sin(turn), Math.cos(turn));
      const pitch = -Math.asin(dz / distance) - look.pitch;
      // 0.002 is the default look sensitivity. Undershooting keeps the aim from swinging.
      app.applyLookDelta((yaw / 0.002) * 0.6, (pitch / 0.002) * 0.6);
      const aimed = Math.abs(yaw) < 0.05 && Math.abs(pitch) < 0.05;
      setFiring(aimed && distance < 20 && enemy.health > 0 && own.ammoInMag > 0);
      key('KeyW', distance > 6);
      key('KeyR', own.ammoInMag === 0);
    }, 50);
  }, targetId);
