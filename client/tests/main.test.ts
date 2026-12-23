import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as flatbuffers from 'flatbuffers';
import * as THREE from 'three';
import { LOADOUT_BITS } from '../src/weapons/loadout';
import { WEAPON_DEFS } from '../src/weapons/config';
import { DEFAULT_BINDINGS, type InputBindings } from '../src/input/actions';
import { DEFAULT_CONTROL_SETTINGS, type ControlSettings } from '../src/input/control_settings';
import { DEFAULT_GRAPHICS_SETTINGS, type GraphicsSettings } from '../src/rendering/graphics_settings';
import { decodeEnvelope, MessageType } from '../src/net/protocol';
import { FireWeaponRequest } from '../src/net/fbs/afps/protocol/fire-weapon-request';

const startAppMock = vi.fn();
const connectMock = vi.fn();
const createInputSamplerMock = vi.fn();
const createInputSenderMock = vi.fn();
const sceneMock = {
  add: vi.fn(),
  remove: vi.fn(),
  children: [] as unknown[],
  position: { x: 0, y: 0, z: 0, set: vi.fn() },
  rotation: { x: 0, y: 0, z: 0 }
};
const refreshViewportMock = vi.fn();
let beforeRenderHook: ((deltaSeconds: number, nowMs: number) => void) | null = null;
const appInstance = {
  ingestSnapshot: vi.fn(),
  setSnapshotRate: vi.fn(),
  setBeforePose: vi.fn(),
  setViewOverride: vi.fn(),
  setBeforeRender: vi.fn((hook: ((deltaSeconds: number, nowMs: number) => void) | null) => {
    beforeRenderHook = hook;
  }),
  getPlayerPose: vi.fn().mockReturnValue({ posX: 0, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0 }),
  getSurfaceHeight: vi.fn().mockReturnValue(0),
  getViewmodelMuzzle: vi.fn().mockReturnValue({ x: 0.4, y: 1.3, z: -1 }),
  recordInput: vi.fn(),
  recordWeaponFired: vi.fn(),
  spawnProjectileVfx: vi.fn(),
  removeProjectileVfx: vi.fn(),
  setResetTick: vi.fn(),
  resetRound: vi.fn(),
  spawnTracerVfx: vi.fn(),
  spawnMuzzleFlashVfx: vi.fn(),
  spawnImpactVfx: vi.fn(),
  spawnDecalVfx: vi.fn(),
  getFxPoolStats: vi.fn().mockReturnValue({
    tracers: { active: 0, free: 0, max: 0 },
    muzzleFlashes: { active: 0, free: 0, max: 0 },
    impacts: { active: 0, free: 0, max: 0 },
    decals: { active: 0, free: 0, max: 0 }
  }),
  getWeaponCooldown: vi.fn().mockReturnValue(0),
  getAbilityCooldowns: vi.fn().mockReturnValue({
    dash: 0,
    shockwave: 0,
    shieldCooldown: 0,
    shieldTimer: 0,
    shieldActive: false
  }),
  getRenderTick: vi.fn().mockReturnValue(0),
  setWeaponViewmodel: vi.fn(),
  setMapSeed: vi.fn(),
  startSession: vi.fn(),
  setTickRate: vi.fn(),
  setPredictionSim: vi.fn(),
  applyLookDelta: vi.fn(),
  getLookAngles: vi.fn().mockReturnValue({ yaw: 0, pitch: 0 }),
  setLookSensitivity: vi.fn(),
  setBaseFov: vi.fn(),
  setOutlinesEnabled: vi.fn(),
  setLocalProxyVisible: vi.fn(),
  setOutlineTeam: vi.fn(),
  triggerOutlineFlash: vi.fn(),
  state: {
    cube: { rotation: { x: 0 } },
    scene: sceneMock,
    camera: { position: { x: 0, y: 0, z: 0 } }
  }
};
const inputSenderInstance = {
  start: vi.fn(),
  stop: vi.fn(),
  sendOnce: vi.fn()
};
const samplerInstance = {
  takeLook: vi.fn(() => ({ x: 0, y: 0 })),
  sample: vi.fn(),
  setBindings: vi.fn(),
  setToggles: vi.fn(),
  releaseToggles: vi.fn(),
  reset: vi.fn(),
  dispose: vi.fn()
};
const statusMock = {
  element: document.createElement('div'),
  setState: vi.fn(),
  setDetail: vi.fn(),
  setMetrics: vi.fn(),
  setMetricsVisible: vi.fn(),
  setVisible: vi.fn(),
  dispose: vi.fn()
};
const hudMock = {
  element: document.createElement('div'),
  setLockState: vi.fn(),
  setSensitivity: vi.fn(),
  setVitals: vi.fn(),
  setMagazine: vi.fn(),
  setScore: vi.fn(),
  setWeapon: vi.fn(),
  setWeaponCooldown: vi.fn(),
  setAbilityCooldowns: vi.fn(),
  triggerHitmarker: vi.fn(),
  dispose: vi.fn()
};
const settingsMock = {
  element: document.createElement('div'),
  isVisible: vi.fn(),
  setVisible: vi.fn(),
  toggle: vi.fn(),
  setSensitivity: vi.fn(),
  setMetricsVisible: vi.fn(),
  setAudioSettings: vi.fn(),
  dispose: vi.fn()
};
const pointerLockMock = {
  supported: false,
  request: vi.fn(),
  isLocked: vi.fn().mockReturnValue(false),
  dispose: vi.fn()
};
const loadCatalogMock = vi.fn();
const prejoinOverlayMock = {
  element: document.createElement('div'),
  waitForSubmit: vi.fn(),
  setVisible: vi.fn(),
  dispose: vi.fn()
};
const profileStorageMock = {
  loadProfile: vi.fn(),
  saveProfile: vi.fn()
};

const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0));

vi.mock('../src/bootstrap', () => ({
  startApp: startAppMock
}));

vi.mock('../src/net/runtime', () => ({
  connectIfConfigured: connectMock
}));

const envMock = {
  getSignalingUrl: vi.fn(),
  getSignalingAuthToken: vi.fn(),
  getLookSensitivity: vi.fn(),
  getWasmSimUrl: vi.fn(),
  getWasmSimParity: vi.fn()
};

vi.mock('../src/net/env', () => envMock);

vi.mock('../src/ui/status', () => ({
  createStatusOverlay: () => statusMock
}));

vi.mock('../src/ui/hud', () => ({
  createHudOverlay: () => hudMock
}));

vi.mock('../src/characters/catalog', () => ({
  loadCharacterCatalog: (...args: unknown[]) => loadCatalogMock(...args),
  resolveCharacterEntry: (catalog: { entries: Array<{ id: string }> }, id?: string | null) => {
    const match = id ? catalog.entries.find((entry) => entry.id === id) : undefined;
    return match ?? catalog.entries[0];
  }
}));

vi.mock('../src/ui/prejoin', () => ({
  createPrejoinOverlay: () => prejoinOverlayMock
}));

vi.mock('../src/profile/storage', () => ({
  loadProfile: (...args: unknown[]) => profileStorageMock.loadProfile(...args),
  saveProfile: (...args: unknown[]) => profileStorageMock.saveProfile(...args)
}));

const wasmLoaderMock = vi.fn();
const wasmAdapterMock = vi.fn();
const wasmParityMock = vi.fn();

vi.mock('../src/sim/wasm', () => ({
  loadWasmSimFromUrl: (...args: unknown[]) => wasmLoaderMock(...args)
}));

vi.mock('../src/sim/wasm_adapter', () => ({
  createWasmPredictionSim: (...args: unknown[]) => wasmAdapterMock(...args)
}));

vi.mock('../src/sim/parity', () => ({
  runWasmParityCheck: (...args: unknown[]) => wasmParityMock(...args)
}));

let settingsOptions:
  | {
      onSensitivityChange?: (value: number) => void;
      onShowMetricsChange?: (visible: boolean) => void;
      initialShowMetrics?: boolean;
      initialAudioSettings?: Record<string, number | boolean>;
      onAudioSettingsChange?: (settings: Record<string, number | boolean>) => void;
      initialFxSettings?: Record<string, boolean>;
      onFxSettingsChange?: (settings: Record<string, boolean>) => void;
      initialLoadoutBits?: number;
      onLoadoutBitsChange?: (bits: number) => void;
      initialKillCamEnabled?: boolean;
      onKillCamEnabledChange?: (enabled: boolean) => void;
      onControlsChange?: (settings: ControlSettings) => void;
      onGraphicsChange?: (settings: GraphicsSettings) => void;
      onBindingsChange?: (bindings: InputBindings) => void;
    }
  | undefined;
vi.mock('../src/ui/settings', () => ({
  createSettingsOverlay: (_doc: Document, options?: typeof settingsOptions) => {
    settingsOptions = options;
    return settingsMock;
  }
}));

const audioManagerMock = {
  state: {
    supported: true,
    status: 'suspended',
    settings: { master: 0.5, sfx: 0.5, ui: 0.5, music: 0.5, muted: false }
  },
  resume: vi.fn(),
  setMuted: vi.fn(),
  setVolume: vi.fn(),
  getSettings: vi.fn().mockReturnValue({ master: 0.5, sfx: 0.5, ui: 0.5, music: 0.5, muted: false }),
  createBuffer: vi.fn().mockReturnValue({
    getChannelData: () => new Float32Array(1)
  }),
  registerBuffer: vi.fn(),
  hasBuffer: vi.fn().mockReturnValue(true),
  load: vi.fn(),
  preload: vi.fn(),
  play: vi.fn().mockReturnValue(true),
  playPositional: vi.fn().mockReturnValue(true),
  setListenerPosition: vi.fn(),
  dispose: vi.fn()
};

const audioSettingsMock = {
  loadAudioSettings: vi.fn().mockReturnValue({ master: 0.5, sfx: 0.5, ui: 0.5, music: 0.5, muted: false }),
  saveAudioSettings: vi.fn()
};

const fxSettingsMock = {
  loadFxSettings: vi.fn().mockReturnValue({ muzzleFlash: true, tracers: true, decals: true, aimDebug: false }),
  saveFxSettings: vi.fn()
};

vi.mock('../src/audio/manager', () => ({
  createAudioManager: () => audioManagerMock
}));

const casingPoolMock = {
  ready: Promise.resolve(true),
  spawn: vi.fn(),
  update: vi.fn(),
  dispose: vi.fn()
};

vi.mock('../src/weapons/sfx', () => ({
  generateWeaponSfx: vi.fn()
}));

vi.mock('../src/audio/feedback_sfx', () => ({ generateFeedbackSfx: vi.fn() }));

vi.mock('../src/weapons/casing_pool', () => ({
  createCasingPool: () => casingPoolMock
}));

vi.mock('../src/audio/settings', () => ({
  loadAudioSettings: (...args: unknown[]) => audioSettingsMock.loadAudioSettings(...args),
  saveAudioSettings: (...args: unknown[]) => audioSettingsMock.saveAudioSettings(...args)
}));

vi.mock('../src/rendering/fx_settings', () => ({
  loadFxSettings: (...args: unknown[]) => fxSettingsMock.loadFxSettings(...args),
  saveFxSettings: (...args: unknown[]) => fxSettingsMock.saveFxSettings(...args)
}));

vi.mock('../src/input/sampler', () => ({
  createInputSampler: (...args: unknown[]) => createInputSamplerMock(...args)
}));

vi.mock('../src/net/input_sender', () => ({
  createInputSender: (...args: unknown[]) => createInputSenderMock(...args)
}));


const sensitivityMock = {
  loadSensitivity: vi.fn(),
  saveSensitivity: vi.fn()
};

vi.mock('../src/input/sensitivity', () => sensitivityMock);

const metricsSettingsMock = {
  loadMetricsVisibility: vi.fn(),
  saveMetricsVisibility: vi.fn()
};

vi.mock('../src/ui/metrics_settings', () => metricsSettingsMock);

vi.mock('../src/input/pointer_lock', () => ({
  createPointerLockController: (options: { onChange?: (locked: boolean) => void }) => {
    options?.onChange?.(false);
    return pointerLockMock;
  }
}));

describe('main entry', () => {
  afterEach(() => {
    // Failed connections retry on a timer; leaving the page stops it before the next test.
    window.dispatchEvent(new Event('beforeunload'));
  });

  beforeEach(() => {
    for (const key of ['loadout.bits', 'controls.settings', 'graphics.settings', 'input.bindings']) {
      window.localStorage?.removeItem?.(`afps.${key}`);
    }
    refreshViewportMock.mockReset();
    startAppMock.mockReset();
    connectMock.mockReset();
    appInstance.ingestSnapshot.mockReset();
    appInstance.setSnapshotRate.mockReset();
    appInstance.recordInput.mockReset();
    appInstance.recordWeaponFired.mockReset();
    appInstance.setMapSeed.mockReset();
    appInstance.startSession.mockReset();
    appInstance.setTickRate.mockReset();
    appInstance.setPredictionSim.mockReset();
    appInstance.applyLookDelta.mockReset();
    appInstance.getLookAngles.mockReset();
    appInstance.getLookAngles.mockReturnValue({ yaw: 0, pitch: 0 });
    appInstance.setLookSensitivity.mockReset();
    appInstance.setOutlineTeam.mockReset();
    appInstance.triggerOutlineFlash.mockReset();
    appInstance.getRenderTick.mockReset();
    appInstance.getRenderTick.mockReturnValue(0);
    appInstance.setViewOverride.mockReset();
    appInstance.setBeforeRender.mockReset();
    appInstance.setBeforeRender.mockImplementation((hook: ((deltaSeconds: number, nowMs: number) => void) | null) => {
      beforeRenderHook = hook;
    });
    beforeRenderHook = null;
    sceneMock.add.mockReset();
    sceneMock.remove.mockReset();
    sceneMock.children = [];
    statusMock.setState.mockReset();
    statusMock.setDetail.mockReset();
    statusMock.setMetrics.mockReset();
    statusMock.setMetricsVisible.mockReset();
    statusMock.setVisible.mockReset();
    statusMock.dispose.mockReset();
    statusMock.element.removeAttribute('data-reconnect');
    statusMock.element.removeAttribute('data-debug');
    hudMock.setLockState.mockReset();
    hudMock.setSensitivity.mockReset();
    hudMock.setVitals.mockReset();
    hudMock.setMagazine.mockReset();
    hudMock.setScore.mockReset();
    hudMock.setWeapon.mockReset();
    hudMock.setWeaponCooldown.mockReset();
    hudMock.setAbilityCooldowns.mockReset();
    hudMock.triggerHitmarker.mockReset();
    hudMock.dispose.mockReset();
    appInstance.spawnProjectileVfx.mockReset();
    appInstance.removeProjectileVfx.mockReset();
    appInstance.spawnTracerVfx.mockReset();
    appInstance.spawnMuzzleFlashVfx.mockReset();
    appInstance.spawnImpactVfx.mockReset();
    appInstance.spawnDecalVfx.mockReset();
    appInstance.getFxPoolStats.mockReset();
    appInstance.getFxPoolStats.mockReturnValue({
      tracers: { active: 0, free: 0, max: 0 },
      muzzleFlashes: { active: 0, free: 0, max: 0 },
      impacts: { active: 0, free: 0, max: 0 },
      decals: { active: 0, free: 0, max: 0 }
    });
    casingPoolMock.spawn.mockReset();
    casingPoolMock.update.mockReset();
    casingPoolMock.dispose.mockReset();
    settingsMock.isVisible.mockReset();
    settingsMock.setVisible.mockReset();
    settingsMock.toggle.mockReset();
    settingsMock.setSensitivity.mockReset();
    settingsMock.setMetricsVisible.mockReset();
    settingsMock.dispose.mockReset();
    settingsOptions = undefined;
    envMock.getLookSensitivity.mockReset();
    envMock.getWasmSimUrl.mockReset();
    envMock.getWasmSimParity.mockReset();
    createInputSamplerMock.mockReset();
    createInputSenderMock.mockReset();
    inputSenderInstance.start.mockReset();
    inputSenderInstance.stop.mockReset();
    inputSenderInstance.sendOnce.mockReset();
    pointerLockMock.supported = false;
    pointerLockMock.request.mockReset();
    pointerLockMock.isLocked.mockReset();
    pointerLockMock.isLocked.mockReturnValue(false);
    pointerLockMock.dispose.mockReset();
    samplerInstance.sample.mockReset();
    samplerInstance.reset.mockReset();
    samplerInstance.dispose.mockReset();
    createInputSamplerMock.mockReturnValue(samplerInstance);
    createInputSenderMock.mockReturnValue(inputSenderInstance);
    startAppMock.mockReturnValue({
      app: appInstance,
      stop: vi.fn(),
      canvas: document.createElement('canvas'),
      refreshViewport: refreshViewportMock
    });
    envMock.getLookSensitivity.mockReturnValue(undefined);
    envMock.getWasmSimUrl.mockReturnValue(undefined);
    envMock.getWasmSimParity.mockReturnValue(false);
    sensitivityMock.loadSensitivity.mockReset();
    sensitivityMock.saveSensitivity.mockReset();
    sensitivityMock.loadSensitivity.mockReturnValue(undefined);
    metricsSettingsMock.loadMetricsVisibility.mockReset();
    metricsSettingsMock.saveMetricsVisibility.mockReset();
    metricsSettingsMock.loadMetricsVisibility.mockReturnValue(true);
    fxSettingsMock.loadFxSettings.mockReset();
    fxSettingsMock.saveFxSettings.mockReset();
    fxSettingsMock.loadFxSettings.mockReturnValue({ muzzleFlash: true, tracers: true, decals: true, aimDebug: false });
    loadCatalogMock.mockReset();
    prejoinOverlayMock.waitForSubmit.mockReset();
    prejoinOverlayMock.setVisible.mockReset();
    prejoinOverlayMock.dispose.mockReset();
    profileStorageMock.loadProfile.mockReset();
    profileStorageMock.saveProfile.mockReset();
    wasmLoaderMock.mockReset();
    wasmAdapterMock.mockReset();
    wasmParityMock.mockReset();
    loadCatalogMock.mockResolvedValue({
      defaultId: 'placeholder-a',
      entries: [{ id: 'placeholder-a', displayName: 'Placeholder Alpha' }]
    });
    prejoinOverlayMock.waitForSubmit.mockResolvedValue({
      nickname: 'TestPilot',
      characterId: 'placeholder-a'
    });
    profileStorageMock.loadProfile.mockReturnValue(null);
    vi.resetModules();
  });

  it('starts the app with global document/window', async () => {
    envMock.getSignalingUrl.mockReturnValue(undefined);
    envMock.getSignalingAuthToken.mockReturnValue(undefined);
    await import('../src/main');

    expect(startAppMock).toHaveBeenCalledTimes(1);
    const args = startAppMock.mock.calls[0][0];
    expect(args.three.Scene).toBeTypeOf('function');
    expect(args.document).toBe(document);
    expect(args.window).toBe(window);
    expect(sensitivityMock.loadSensitivity).toHaveBeenCalledWith(window.localStorage);
    expect(metricsSettingsMock.loadMetricsVisibility).toHaveBeenCalledWith(window.localStorage);
    expect(audioSettingsMock.loadAudioSettings).toHaveBeenCalledWith(window.localStorage);
    expect(fxSettingsMock.loadFxSettings).toHaveBeenCalledWith(window.localStorage);
    expect(settingsOptions?.initialShowMetrics).toBe(true);
    expect(settingsOptions?.initialAudioSettings).toEqual({
      master: 0.5,
      sfx: 0.5,
      ui: 0.5,
      music: 0.5,
      muted: false
    });
    expect(settingsOptions?.initialFxSettings).toEqual({
      muzzleFlash: true,
      tracers: true,
      decals: true,
      aimDebug: false
    });
    expect(settingsOptions?.initialLoadoutBits).toBe(0);
    expect(connectMock).not.toHaveBeenCalled();
    expect(statusMock.setState).toHaveBeenCalledWith('disabled', 'Set VITE_SIGNALING_URL');
    expect(statusMock.setMetricsVisible).toHaveBeenCalledWith(true);
    expect(hudMock.setSensitivity).toHaveBeenCalledWith(undefined);
    expect(hudMock.setVitals).toHaveBeenCalledWith({ ammo: 30 });
    expect(hudMock.setWeapon).toHaveBeenCalledWith(0, expect.any(String));
    expect(hudMock.setWeaponCooldown).toHaveBeenCalledWith(0);
    expect(hudMock.setAbilityCooldowns).toHaveBeenCalledWith({
      dash: 0,
      shockwave: 0,
      shieldCooldown: 0,
      shieldTimer: 0,
      shieldActive: false
    });
    expect(hudMock.setLockState).toHaveBeenCalled();
    expect(createInputSamplerMock).not.toHaveBeenCalled();
  });

  it('passes look sensitivity into bootstrap', async () => {
    envMock.getSignalingUrl.mockReturnValue(undefined);
    envMock.getSignalingAuthToken.mockReturnValue(undefined);
    envMock.getLookSensitivity.mockReturnValue(0.004);

    await import('../src/main');

    const args = startAppMock.mock.calls[0][0];
    expect(args.lookSensitivity).toBe(0.004);
  });

  it('prefers stored sensitivity over env', async () => {
    envMock.getSignalingUrl.mockReturnValue(undefined);
    envMock.getSignalingAuthToken.mockReturnValue(undefined);
    envMock.getLookSensitivity.mockReturnValue(0.004);
    sensitivityMock.loadSensitivity.mockReturnValue(0.006);

    await import('../src/main');

    const args = startAppMock.mock.calls[0][0];
    expect(args.lookSensitivity).toBe(0.006);
  });

  it('sets locked HUD state when pointer lock is supported', async () => {
    pointerLockMock.supported = true;
    pointerLockMock.isLocked.mockReturnValue(true);
    envMock.getSignalingUrl.mockReturnValue(undefined);
    envMock.getSignalingAuthToken.mockReturnValue(undefined);

    await import('../src/main');

    expect(hudMock.setLockState).toHaveBeenCalledWith('locked');
  });

  it('connects without a built-in auth token, using join tokens', async () => {
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue(undefined);
    connectMock.mockResolvedValue(null);

    await import('../src/main');
    await flushPromises();

    expect(connectMock).toHaveBeenCalledWith(expect.objectContaining({ signalingAuthToken: undefined }));
  });

  it('routes logger messages to status detail', async () => {
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');
    connectMock.mockImplementation(async (config: { logger?: { info: (message: string) => void; warn: (message: string) => void; error: (message: string) => void } }) => {
      config.logger?.info('hello');
      config.logger?.warn('caution');
      config.logger?.error('boom');
      return null;
    });

    await import('../src/main');
    await flushPromises();

    expect(statusMock.setDetail).toHaveBeenCalledWith('hello');
    expect(statusMock.setDetail).toHaveBeenCalledWith('warn: caution');
    expect(statusMock.setDetail).toHaveBeenCalledWith('error: boom');
  });

  it('logs errors when network bootstrap fails', async () => {
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');
    connectMock.mockRejectedValue(new Error('boom'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await import('../src/main');
    await flushPromises();

    expect(errorSpy).toHaveBeenCalled();
    expect(statusMock.setState).toHaveBeenCalledWith('error', 'boom');
    errorSpy.mockRestore();
  });

  it('says the server is full', async () => {
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');
    connectMock.mockRejectedValue(
      Object.assign(new Error('all 16 player slots are taken'), { code: 'server_full' })
    );
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await import('../src/main');
    await flushPromises();

    expect(statusMock.setState).toHaveBeenCalledWith('error', 'Server full: all 16 player slots are taken');
    errorSpy.mockRestore();
  });

  it('skips setup when connect resolves null', async () => {
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');
    connectMock.mockResolvedValue(null);

    await import('../src/main');
    await flushPromises();

    expect(statusMock.setState).toHaveBeenCalledWith('connecting', 'https://example.test');
    expect(createInputSamplerMock).not.toHaveBeenCalled();
  });

  it('skips ping send when channel not open', async () => {
    const sendPing = vi.fn();
    connectMock.mockResolvedValue({
      connectionId: '',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'connecting', send: sendPing },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    await import('../src/main');
    await flushPromises();

    expect(sendPing).not.toHaveBeenCalled();
    expect(appInstance.setOutlineTeam).toHaveBeenCalledWith(0);
  });

  it('sends loadout requests on the unreliable channel', async () => {
    const sendReliable = vi.fn();
    const sendUnreliable = vi.fn();
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      reliableChannel: { label: 'afps_reliable', readyState: 'open', send: sendReliable },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: sendUnreliable },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    await import('../src/main');
    await flushPromises();

    const sentLoadout = sendUnreliable.mock.calls.some((call) => {
      const payload = call[0] as ArrayBuffer | Uint8Array;
      const envelope = decodeEnvelope(payload);
      return envelope?.header.msgType === MessageType.SetLoadoutRequest;
    });
    expect(sentLoadout).toBe(true);
    expect(sendReliable).not.toHaveBeenCalled();
  });

  it('handles non-error rejections', async () => {
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');
    connectMock.mockRejectedValue('bad');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await import('../src/main');
    await flushPromises();

    expect(statusMock.setState).toHaveBeenCalledWith('error', 'bad');
    errorSpy.mockRestore();
  });

  it('sets connecting and connected states when signaling url present', async () => {
    const snapshot = {
      type: 'StateSnapshot',
      serverTick: 1,
      lastProcessedInputSeq: 1,
      posX: 1,
      posY: 2,
      posZ: 0,
      velX: 0,
      velY: 0,
      velZ: 0,
      weaponSlot: 0,
      ammoInMag: 12,
      dashCooldown: 0,
      health: 100,
      kills: 0,
      deaths: 0,
      viewYawQ: 0,
      viewPitchQ: 0,
      playerFlags: 0,
      weaponHeatQ: 0,
      loadoutBits: 0
    };
    const sendPing = vi.fn();
    connectMock.mockImplementation(
      async (config: {
        onSnapshot?: (snapshot: typeof snapshot) => void;
        onPong?: (pong: { clientTimeMs: number }) => void;
        onGameEvent?: (event: { type: string; serverTick: number; events: unknown[] }) => void;
      }) => {
      config.onSnapshot?.(snapshot);
      config.onPong?.({ clientTimeMs: 5 });
      config.onGameEvent?.({
        type: 'GameEventBatch',
        serverTick: 0,
        events: [{ type: 'HitConfirmedFx', targetId: 'target', damage: 1, killed: true }]
      });
      config.onGameEvent?.({
        type: 'GameEventBatch',
        serverTick: 0,
        events: [
          {
            type: 'ProjectileSpawnFx',
            shooterId: 'other',
            weaponSlot: 0,
            shotSeq: 0,
            projectileId: 7,
            posXQ: 100,
            posYQ: 200,
            posZQ: 300,
            velXQ: 400,
            velYQ: 500,
            velZQ: 600,
            ttlQ: 50
          }
        ]
      });
      config.onGameEvent?.({
        type: 'GameEventBatch',
        serverTick: 0,
        events: [
          {
            type: 'ProjectileSpawnFx',
            shooterId: 'conn',
            weaponSlot: 0,
            shotSeq: 0,
            projectileId: 8,
            posXQ: 900,
            posYQ: 900,
            posZQ: 900,
            velXQ: 100,
            velYQ: 100,
            velZQ: 100,
            ttlQ: 100
          }
        ]
      });
      config.onGameEvent?.({ type: 'GameEventBatch', serverTick: 0, events: [{ type: 'ProjectileRemoveFx', projectileId: 7 }] });
      beforeRenderHook?.(0.016, 1000);
      return {
        connectionId: 'conn',
        serverHello: { serverTickRate: 60, snapshotRate: 20, snapshotKeyframeInterval: 5 },
        unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: sendPing },
        nextClientMessageSeq: () => 1,
        getServerSeqAck: () => 0
      };
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');
    appInstance.ingestSnapshot.mockReturnValue(1.234);

    await import('../src/main');
    await flushPromises();

    expect(statusMock.setState).toHaveBeenCalledWith('connecting', 'https://example.test');
    expect(connectMock).toHaveBeenCalledWith(
      expect.objectContaining({
        signalingUrl: 'https://example.test',
        signalingAuthToken: 'token',
        onSnapshot: expect.any(Function),
        onGameEvent: expect.any(Function)
      })
    );
    expect(statusMock.setState).toHaveBeenCalledWith('connected', 'conn conn (kf 5)');
    expect(appInstance.setSnapshotRate).toHaveBeenCalledWith(20);
    expect(appInstance.startSession).toHaveBeenCalledTimes(1);
    expect(appInstance.setTickRate).toHaveBeenCalledWith(60);
    expect(appInstance.ingestSnapshot).toHaveBeenCalledWith(snapshot, expect.any(Number));
    expect(hudMock.setVitals).toHaveBeenCalledWith({ health: 100, ammo: 12 });
    expect(hudMock.setScore).toHaveBeenCalledWith({ kills: 0, deaths: 0 });
    expect(hudMock.triggerHitmarker).toHaveBeenCalledWith(true, undefined);
    expect(appInstance.triggerOutlineFlash).toHaveBeenCalledWith({ killed: true });
    expect(appInstance.spawnProjectileVfx).toHaveBeenCalledWith({
      origin: { x: 1, y: 3, z: 2 },
      velocity: { x: 4, y: 6, z: 5 },
      ttl: 0.5,
      projectileId: 7
    });
    expect(appInstance.spawnProjectileVfx).toHaveBeenCalledTimes(2);
    expect(appInstance.removeProjectileVfx).toHaveBeenCalledWith(7);
    const onGameEvent = connectMock.mock.calls[0]?.[0]?.onGameEvent as
      | ((event: { type: string; serverTick: number; events: unknown[] }) => void)
      | undefined;
    onGameEvent?.({
      type: 'GameEventBatch',
      serverTick: 0,
      events: [
        {
          type: 'ProjectileSpawnFx',
          shooterId: 'conn',
          weaponSlot: 0,
          shotSeq: 0,
          projectileId: 9,
          posXQ: 0,
          posYQ: 0,
          posZQ: 0,
          velXQ: 0,
          velYQ: 0,
          velZQ: 0,
          ttlQ: 100
        }
      ]
    });
    expect(appInstance.spawnProjectileVfx).toHaveBeenCalledTimes(3);
    expect(sendPing).toHaveBeenCalled();
    expect(createInputSamplerMock).toHaveBeenCalledWith(
      expect.objectContaining({
        target: window
      })
    );
    const senderArgs = createInputSenderMock.mock.calls[0]?.[0] as { onSend?: (cmd: unknown) => void };
    expect(senderArgs?.onSend).toEqual(expect.any(Function));
    const cmd = {
      type: 'InputCmd',
      inputSeq: 1,
      moveX: 1,
      moveY: 1,
      lookDeltaX: 0,
      lookDeltaY: 0,
      viewYaw: 0,
      viewPitch: 0,
      weaponSlot: Number.NaN,
      jump: false,
      fire: false,
      sprint: false,
      dash: false,
      grapple: false,
      shield: false,
      shockwave: false
    };
    senderArgs.onSend?.(cmd);
    expect(appInstance.recordInput).toHaveBeenCalledWith(cmd);
    expect(appInstance.applyLookDelta).toHaveBeenCalledWith(0, 0);
    const nextCmd = { ...cmd, weaponSlot: 1 };
    senderArgs.onSend?.(nextCmd);
    expect(hudMock.setWeapon).toHaveBeenCalledWith(1, expect.any(String));
    expect(inputSenderInstance.start).toHaveBeenCalled();
    expect(statusMock.setMetrics).toHaveBeenCalledWith(expect.stringContaining('kf 5'));
    expect(statusMock.setMetrics).toHaveBeenCalledWith(expect.stringContaining('drift 1.23'));

    window.dispatchEvent(new Event('beforeunload'));
    expect(inputSenderInstance.stop).toHaveBeenCalled();
    expect(samplerInstance.dispose).toHaveBeenCalled();
  });

  it('pauses and retries when the active data channel closes', async () => {
    vi.useFakeTimers();
    try {
      const sendUnreliable1 = vi.fn();
      const closeSession1 = vi.fn();
      const unreliable1 = {
        label: 'afps_unreliable',
        readyState: 'open' as 'open' | 'closed',
        send: sendUnreliable1
      };
      connectMock
        .mockResolvedValueOnce({
          connectionId: 'conn-1',
          serverHello: { serverTickRate: 60, snapshotRate: 20 },
          peerConnection: { connectionState: 'connected', iceConnectionState: 'connected' },
          unreliableChannel: unreliable1,
          nextClientMessageSeq: () => 1,
          getServerSeqAck: () => 0,
          close: closeSession1
        })
        .mockResolvedValueOnce({
          connectionId: 'conn-2',
          serverHello: { serverTickRate: 60, snapshotRate: 20 },
          peerConnection: { connectionState: 'connected', iceConnectionState: 'connected' },
          unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
          nextClientMessageSeq: () => 1,
          getServerSeqAck: () => 0,
          close: vi.fn()
        });
      envMock.getSignalingUrl.mockReturnValue('https://example.test');
      envMock.getSignalingAuthToken.mockReturnValue('token');

      await import('../src/main');
      await Promise.resolve();
      await Promise.resolve();
      expect(connectMock).toHaveBeenCalledTimes(1);

      const senderArgs = createInputSenderMock.mock.calls[0]?.[0] as {
        onSend?: (cmd: Record<string, unknown>) => void;
      };
      unreliable1.readyState = 'closed';

      await vi.advanceTimersByTimeAsync(600);
      await Promise.resolve();
      await Promise.resolve();

      expect(statusMock.setState).toHaveBeenCalledWith('connecting', expect.stringContaining('data channel closed'));
      expect(statusMock.setVisible).toHaveBeenCalledWith(true);
      expect(hudMock.setLockState).toHaveBeenCalledWith('reconnecting');
      expect(closeSession1).toHaveBeenCalledTimes(1);
      expect(statusMock.element.dataset.reconnect).toBe('true');

      const cmd: Record<string, unknown> = {
        type: 'InputCmd',
        inputSeq: 8,
        moveX: 1,
        moveY: -1,
        lookDeltaX: 0.7,
        lookDeltaY: -0.4,
        viewYaw: 0,
        viewPitch: 0,
        weaponSlot: 0,
        jump: true,
        fire: true,
        ads: true,
        sprint: true,
        crouch: true,
        dash: true,
        grapple: true,
        shield: true,
        shockwave: true
      };
      senderArgs.onSend?.(cmd);
      expect(cmd.moveX).toBe(0);
      expect(cmd.moveY).toBe(0);
      expect(cmd.lookDeltaX).toBe(0);
      expect(cmd.lookDeltaY).toBe(0);
      expect(cmd.jump).toBe(false);
      expect(cmd.fire).toBe(false);
      expect(cmd.ads).toBe(false);
      expect(cmd.sprint).toBe(false);
      expect(cmd.crouch).toBe(false);
      expect(cmd.dash).toBe(false);
      expect(cmd.grapple).toBe(false);
      expect(cmd.shield).toBe(false);
      expect(cmd.shockwave).toBe(false);

      await vi.advanceTimersByTimeAsync(1200);
      await Promise.resolve();
      await Promise.resolve();

      expect(connectMock).toHaveBeenCalledTimes(2);
      expect(statusMock.setState).toHaveBeenCalledWith('connected', 'conn conn-2');
      expect(statusMock.setVisible.mock.calls.at(-1)?.[0]).toBe(false);
      expect(statusMock.element.dataset.reconnect).toBe('false');
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends fire direction with downward z when look pitch is positive', async () => {
    const sendUnreliable = vi.fn();
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: sendUnreliable },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    await import('../src/main');
    await flushPromises();

    appInstance.getLookAngles.mockReturnValue({ yaw: 0, pitch: 0.25 });
    const senderArgs = createInputSenderMock.mock.calls[0]?.[0] as { onSend?: (cmd: Record<string, unknown>) => void };
    senderArgs.onSend?.({
      type: 'InputCmd',
      inputSeq: 1,
      moveX: 0,
      moveY: 0,
      lookDeltaX: 0,
      lookDeltaY: 0,
      viewYaw: 0,
      viewPitch: 0,
      weaponSlot: 0,
      jump: false,
      fire: true,
      ads: false,
      sprint: false,
      dash: false,
      grapple: false,
      shield: false,
      shockwave: false
    });

    const firePayload = sendUnreliable.mock.calls
      .map((call) => call[0] as ArrayBuffer | Uint8Array)
      .map((payload) => decodeEnvelope(payload))
      .find((envelope) => envelope?.header.msgType === MessageType.FireWeaponRequest);
    expect(firePayload).toBeTruthy();
    const fire = FireWeaponRequest.getRootAsFireWeaponRequest(new flatbuffers.ByteBuffer(firePayload!.payload));
    expect(fire.dirZ()).toBeLessThan(0);
    expect(fire.debugEnabled()).toBe(false);
  });

  it('includes debug shot payload fields when debug overlay is active', async () => {
    const sendUnreliable = vi.fn();
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: sendUnreliable },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    await import('../src/main');
    await flushPromises();

    appInstance.getPlayerPose.mockReturnValue({
      posX: 20.584,
      posY: -5.424,
      posZ: 0,
      velX: 0,
      velY: 0,
      velZ: 0
    });
    appInstance.getLookAngles.mockReturnValue({ yaw: 0.3, pitch: 0.15 });
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Backquote' }));

    const senderArgs = createInputSenderMock.mock.calls[0]?.[0] as { onSend?: (cmd: Record<string, unknown>) => void };
    senderArgs.onSend?.({
      type: 'InputCmd',
      inputSeq: 1,
      moveX: 0,
      moveY: 0,
      lookDeltaX: 0,
      lookDeltaY: 0,
      viewYaw: 0,
      viewPitch: 0,
      weaponSlot: 0,
      jump: false,
      fire: true,
      ads: false,
      sprint: false,
      dash: false,
      grapple: false,
      shield: false,
      shockwave: false
    });

    const firePayload = sendUnreliable.mock.calls
      .map((call) => call[0] as ArrayBuffer | Uint8Array)
      .map((payload) => decodeEnvelope(payload))
      .find((envelope) => envelope?.header.msgType === MessageType.FireWeaponRequest);
    expect(firePayload).toBeTruthy();
    const fire = FireWeaponRequest.getRootAsFireWeaponRequest(new flatbuffers.ByteBuffer(firePayload!.payload));
    expect(fire.debugEnabled()).toBe(true);
    expect(fire.debugPlayerPosX()).toBeCloseTo(20.584);
    expect(fire.debugPlayerPosY()).toBeCloseTo(-5.424);
    expect(fire.debugPlayerPosZ()).toBeCloseTo(0);
    expect(fire.debugViewYaw()).toBeCloseTo(0.3);
    expect(fire.debugViewPitch()).toBeCloseTo(0.15);
    expect(fire.debugProjectionTelemetryEnabled()).toBe(true);
  });

  it('spawns decals for remote world hit traces even when tracer rendering is culled', async () => {
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    await import('../src/main');
    await flushPromises();

    appInstance.spawnDecalVfx.mockClear();
    const onGameEvent = connectMock.mock.calls[0]?.[0]?.onGameEvent as
      | ((event: { type: string; serverTick: number; events: unknown[] }) => void)
      | undefined;
    onGameEvent?.({
      type: 'GameEventBatch',
      serverTick: 0,
      events: [
        {
          type: 'ShotTraceFx',
          shooterId: 'other',
          weaponSlot: 0,
          shotSeq: 19,
          dirOctX: 0,
          dirOctY: 0,
          hitDistQ: 320,
          hitKind: 1,
          surfaceType: 0,
          normalOctX: 0,
          normalOctY: 0,
          showTracer: false,
          hitPosXQ: 100,
          hitPosYQ: 0,
          hitPosZQ: 140
        }
      ]
    });
    beforeRenderHook?.(0.016, 1000);

    expect(appInstance.spawnDecalVfx).toHaveBeenCalledTimes(1);
    expect(appInstance.spawnDecalVfx).toHaveBeenCalledWith(
      expect.objectContaining({
        surfaceType: 0
      })
    );
  });

  it('uses authoritative world hit coordinates for decals without client reprojection', async () => {
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    const staticRoot = new THREE.Object3D();
    staticRoot.userData.afpsStaticSurface = true;
    sceneMock.children = [staticRoot];

    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    mesh.userData.afpsStaticSurface = true;
    mesh.updateMatrixWorld(true);

    const raycastSpy = vi
      .spyOn(THREE.Raycaster.prototype, 'intersectObjects')
      .mockImplementation(() => [
        {
          distance: 1.0,
          point: new THREE.Vector3(88, 77, 66),
          object: mesh,
          face: { normal: new THREE.Vector3(0, 1, 0) }
        } as unknown as THREE.Intersection
      ]);

    try {
      await import('../src/main');
      await flushPromises();

      appInstance.spawnImpactVfx.mockClear();
      appInstance.spawnDecalVfx.mockClear();

      const onGameEvent = connectMock.mock.calls[0]?.[0]?.onGameEvent as
        | ((event: { type: string; serverTick: number; events: unknown[] }) => void)
        | undefined;
      onGameEvent?.({
        type: 'GameEventBatch',
        serverTick: 0,
        events: [
          {
            type: 'ShotTraceFx',
            shooterId: 'other',
            weaponSlot: 0,
            shotSeq: 73,
            dirOctX: 0,
            dirOctY: 0,
            hitDistQ: 220,
            hitKind: 1,
            surfaceType: 0,
            normalOctX: 0,
            normalOctY: 0,
            showTracer: false,
            hitPosXQ: 100,
            hitPosYQ: 200,
            hitPosZQ: 300
          }
        ]
      });
      beforeRenderHook?.(0.016, 1000);

      expect(appInstance.spawnDecalVfx).toHaveBeenCalledTimes(1);
      expect(appInstance.spawnImpactVfx).toHaveBeenCalledTimes(1);

      const expectedServerHit = { x: 1, y: 3, z: 2 };
      const decalCall = appInstance.spawnDecalVfx.mock.calls[0]?.[0] as { position: { x: number; y: number; z: number } };
      const impactCall = appInstance.spawnImpactVfx.mock.calls[0]?.[0] as { position: { x: number; y: number; z: number } };
      const decalError = Math.hypot(
        decalCall.position.x - expectedServerHit.x,
        decalCall.position.y - expectedServerHit.y,
        decalCall.position.z - expectedServerHit.z
      );
      const impactError = Math.hypot(
        impactCall.position.x - expectedServerHit.x,
        impactCall.position.y - expectedServerHit.y,
        impactCall.position.z - expectedServerHit.z
      );
      expect(decalError).toBeLessThan(0.03);
      expect(impactError).toBeLessThan(0.03);
    } finally {
      raycastSpy.mockRestore();
    }
  });

  it('forces decals on even if legacy stored FX settings disabled them', async () => {
    fxSettingsMock.loadFxSettings.mockReturnValue({
      muzzleFlash: true,
      tracers: true,
      decals: false,
      aimDebug: false
    });
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    await import('../src/main');
    await flushPromises();

    appInstance.spawnDecalVfx.mockClear();
    const onGameEvent = connectMock.mock.calls[0]?.[0]?.onGameEvent as
      | ((event: { type: string; serverTick: number; events: unknown[] }) => void)
      | undefined;
    onGameEvent?.({
      type: 'GameEventBatch',
      serverTick: 0,
      events: [
        {
          type: 'ShotTraceFx',
          shooterId: 'other',
          weaponSlot: 0,
          shotSeq: 21,
          dirOctX: 0,
          dirOctY: 0,
          hitDistQ: 320,
          hitKind: 1,
          surfaceType: 0,
          normalOctX: 0,
          normalOctY: 0,
          showTracer: false,
          hitPosXQ: 120,
          hitPosYQ: 0,
          hitPosZQ: 145
        }
      ]
    });
    beforeRenderHook?.(0.016, 1000);

    expect(appInstance.spawnDecalVfx).toHaveBeenCalledTimes(1);
  });

  it('deduplicates repeated shot trace world hits across batches', async () => {
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    await import('../src/main');
    await flushPromises();

    appInstance.spawnDecalVfx.mockClear();
    const onGameEvent = connectMock.mock.calls[0]?.[0]?.onGameEvent as
      | ((event: { type: string; serverTick: number; events: unknown[] }) => void)
      | undefined;
    const repeatedTrace = {
      type: 'ShotTraceFx',
      shooterId: 'other',
      weaponSlot: 0,
      shotSeq: 88,
      dirOctX: 0,
      dirOctY: 0,
      hitDistQ: 320,
      hitKind: 1,
      surfaceType: 0,
      normalOctX: 0,
      normalOctY: 0,
      showTracer: false,
      hitPosXQ: 140,
      hitPosYQ: 0,
      hitPosZQ: 145
    };
    onGameEvent?.({
      type: 'GameEventBatch',
      serverTick: 0,
      events: [repeatedTrace]
    });
    beforeRenderHook?.(0.016, 1000);
    onGameEvent?.({
      type: 'GameEventBatch',
      serverTick: 0,
      events: [repeatedTrace]
    });

    expect(appInstance.spawnDecalVfx).toHaveBeenCalledTimes(1);
  });

  it('does not spawn decals for authoritative miss traces', async () => {
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    const staticRoot = new THREE.Object3D();
    staticRoot.userData.afpsStaticSurface = true;
    sceneMock.children = [staticRoot];

    const raycastSpy = vi
      .spyOn(THREE.Raycaster.prototype, 'intersectObjects')
      .mockImplementation(function () {
        const origin = this.ray.origin.clone();
        const dir = this.ray.direction.clone();
        const point = origin.clone().addScaledVector(dir, 2);
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
        mesh.userData.afpsStaticSurface = true;
        mesh.updateMatrixWorld(true);
        return [
          {
            distance: 2,
            point,
            object: mesh,
            face: { normal: new THREE.Vector3(0, 0, 1) }
          } as unknown as THREE.Intersection
        ];
      });

    try {
      await import('../src/main');
      await flushPromises();

      appInstance.spawnDecalVfx.mockClear();
      const onGameEvent = connectMock.mock.calls[0]?.[0]?.onGameEvent as
        | ((event: { type: string; serverTick: number; events: unknown[] }) => void)
        | undefined;
      onGameEvent?.({
        type: 'GameEventBatch',
        serverTick: 0,
        events: [
          {
            type: 'ShotTraceFx',
            shooterId: 'other',
            weaponSlot: 0,
            shotSeq: 121,
            dirOctX: 0,
            dirOctY: 0,
            hitDistQ: 480,
            hitKind: 0,
            surfaceType: 0,
            normalOctX: 0,
            normalOctY: 0,
            showTracer: false,
            hitPosXQ: 120,
            hitPosYQ: 0,
            hitPosZQ: 140
          }
        ]
      });
      beforeRenderHook?.(0.016, 1000);

      expect(appInstance.spawnImpactVfx).not.toHaveBeenCalled();
      expect(appInstance.spawnDecalVfx).not.toHaveBeenCalled();
    } finally {
      raycastSpy.mockRestore();
    }
  });

  it('projects miss traces with bounds fallback when mesh ray intersections are unavailable', async () => {
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    const staticRoot = new THREE.Object3D();
    staticRoot.userData.afpsStaticSurface = true;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(200, 200, 200), new THREE.MeshBasicMaterial());
    mesh.userData.afpsStaticSurface = true;
    mesh.position.set(0, 0, 0);
    staticRoot.add(mesh);
    staticRoot.updateMatrixWorld(true);
    sceneMock.children = [staticRoot];

    const raycastSpy = vi
      .spyOn(THREE.Raycaster.prototype, 'intersectObjects')
      .mockReturnValue([]);

    try {
      await import('../src/main');
      await flushPromises();

      const worldSurface = (window as unknown as {
        __afpsWorldSurface?: {
          raycastStaticSurface: (
            origin: { x: number; y: number; z: number },
            dir: { x: number; y: number; z: number },
            maxDistance?: number
          ) => { position: { x: number; y: number; z: number } } | null;
        };
      }).__afpsWorldSurface;
      expect(worldSurface).toBeDefined();
      const hit = worldSurface!.raycastStaticSurface(
        { x: 0, y: 0, z: 150 },
        { x: 0, y: 0, z: -1 },
        400
      );
      expect(hit).not.toBeNull();
    } finally {
      raycastSpy.mockRestore();
    }
  });

  it('prefers wall-aligned projection for world hits with roof-biased hints at close range', async () => {
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    const staticRoot = new THREE.Object3D();
    staticRoot.userData.afpsStaticSurface = true;
    sceneMock.children = [staticRoot];

    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    mesh.userData.afpsStaticSurface = true;
    mesh.updateMatrixWorld(true);

    const raycastSpy = vi
      .spyOn(THREE.Raycaster.prototype, 'intersectObjects')
      .mockImplementation(function () {
        const origin = this.ray.origin.clone();
        const dir = this.ray.direction.clone();
        if (Math.abs(dir.x) > 0.9 && Math.abs(dir.y) < 0.2 && Math.abs(dir.z) < 0.2) {
          const point = new THREE.Vector3(origin.x + dir.x * 0.6, 0.9, -6.0);
          return [
            {
              distance: 0.6,
              point,
              object: mesh,
              face: { normal: new THREE.Vector3(1, 0, 0) }
            } as unknown as THREE.Intersection
          ];
        }
        const point = origin.clone().addScaledVector(dir, 1.0);
        point.y = 3.4;
        return [
          {
            distance: 1.0,
            point,
            object: mesh,
            face: { normal: new THREE.Vector3(0, 1, 0) }
          } as unknown as THREE.Intersection
        ];
      });

    try {
      await import('../src/main');
      await flushPromises();

      const worldSurface = (window as unknown as {
        __afpsWorldSurface?: {
          projectTraceWorldHit: (trace: {
            dir: { x: number; y: number; z: number };
            normal: { x: number; y: number; z: number };
            hitKind?: number;
            hitDistance: number;
            hitPos: { x: number; y: number; z: number };
            muzzlePos: { x: number; y: number; z: number } | null;
          }) => { position: { x: number; y: number; z: number }; normal: { x: number; y: number; z: number } } | null;
        };
      }).__afpsWorldSurface;
      expect(worldSurface).toBeDefined();

      const projected = worldSurface!.projectTraceWorldHit({
        dir: { x: 0, y: 0, z: -1 },
        normal: { x: 1, y: 0, z: 0 },
        hitKind: 1,
        hitDistance: 6,
        hitPos: { x: 0, y: 3.2, z: -6 },
        muzzlePos: { x: 0, y: 1.6, z: 0 }
      });

      expect(projected).not.toBeNull();
      expect(projected!.position.y).toBeLessThan(2.0);
      expect(Math.abs(projected!.normal.y)).toBeLessThan(0.25);
    } finally {
      raycastSpy.mockRestore();
    }
  });

  it('accepts deep static-surface ancestry when projecting world hits', async () => {
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    const staticRoot = new THREE.Object3D();
    staticRoot.userData.afpsStaticSurface = true;
    let parent: THREE.Object3D = staticRoot;
    for (let i = 0; i < 24; i += 1) {
      const branch = new THREE.Object3D();
      parent.add(branch);
      parent = branch;
    }
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    parent.add(mesh);
    staticRoot.updateMatrixWorld(true);
    sceneMock.children = [staticRoot];

    const raycastSpy = vi
      .spyOn(THREE.Raycaster.prototype, 'intersectObjects')
      .mockImplementation(function () {
        const origin = this.ray.origin.clone();
        const dir = this.ray.direction.clone();
        const point = origin.clone().addScaledVector(dir, 1.0);
        return [
          {
            distance: 1.0,
            point,
            object: mesh,
            face: { normal: new THREE.Vector3(0, 0, 1) }
          } as unknown as THREE.Intersection
        ];
      });

    try {
      await import('../src/main');
      await flushPromises();

      const worldSurface = (window as unknown as {
        __afpsWorldSurface?: {
          projectTraceWorldHit: (trace: {
            dir: { x: number; y: number; z: number };
            normal: { x: number; y: number; z: number };
            hitKind?: number;
            hitDistance: number;
            hitPos: { x: number; y: number; z: number };
            muzzlePos: { x: number; y: number; z: number } | null;
          }) => { position: { x: number; y: number; z: number }; normal: { x: number; y: number; z: number } } | null;
        };
      }).__afpsWorldSurface;
      expect(worldSurface).toBeDefined();

      const projected = worldSurface!.projectTraceWorldHit({
        dir: { x: 0, y: 0, z: -1 },
        normal: { x: 0, y: 0, z: 1 },
        hitKind: 1,
        hitDistance: 6,
        hitPos: { x: 0, y: 1.6, z: -6 },
        muzzlePos: { x: 0, y: 1.6, z: 0 }
      });

      expect(projected).not.toBeNull();
    } finally {
      raycastSpy.mockRestore();
    }
  });

  it('records projection telemetry for trace hits', async () => {
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    const staticRoot = new THREE.Object3D();
    staticRoot.userData.afpsStaticSurface = true;
    sceneMock.children = [staticRoot];
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    mesh.userData.afpsStaticSurface = true;
    mesh.updateMatrixWorld(true);

    const raycastSpy = vi
      .spyOn(THREE.Raycaster.prototype, 'intersectObjects')
      .mockImplementation(function () {
        const origin = this.ray.origin.clone();
        const dir = this.ray.direction.clone();
        const point = origin.clone().addScaledVector(dir, 1.0);
        return [
          {
            distance: 1.0,
            point,
            object: mesh,
            face: { normal: new THREE.Vector3(0, 0, 1) }
          } as unknown as THREE.Intersection
        ];
      });

    try {
      await import('../src/main');
      await flushPromises();

      const worldSurface = (window as unknown as {
        __afpsWorldSurface?: {
          projectTraceWorldHit: (trace: {
            dir: { x: number; y: number; z: number };
            normal: { x: number; y: number; z: number };
            hitKind?: number;
            hitDistance: number;
            hitPos: { x: number; y: number; z: number };
            muzzlePos: { x: number; y: number; z: number } | null;
          }) => { position: { x: number; y: number; z: number }; normal: { x: number; y: number; z: number } } | null;
        };
        __afpsProjectionTelemetry?: {
          clear: () => void;
          getLast: () =>
            | {
                mode?: string;
                status?: string;
                selected?: { source?: string };
              }
            | null;
        };
      }).__afpsWorldSurface;
      const telemetry = (window as unknown as {
        __afpsProjectionTelemetry?: {
          clear: () => void;
          getLast: () =>
            | {
                mode?: string;
                status?: string;
                selected?: { source?: string };
              }
            | null;
        };
      }).__afpsProjectionTelemetry;
      expect(worldSurface).toBeDefined();
      expect(telemetry).toBeDefined();
      telemetry?.clear();

      const projected = worldSurface!.projectTraceWorldHit({
        dir: { x: 0, y: 0, z: -1 },
        normal: { x: 0, y: 0, z: 1 },
        hitKind: 1,
        hitDistance: 6,
        hitPos: { x: 0, y: 1.6, z: -6 },
        muzzlePos: { x: 0, y: 1.6, z: 0 }
      });

      expect(projected).not.toBeNull();
      const last = telemetry?.getLast() ?? null;
      expect(last).toBeTruthy();
      expect(last?.mode).toBe('trace');
      expect(last?.status).toBe('projected');
      expect(last?.selected?.source).toBe('mesh');
    } finally {
      raycastSpy.mockRestore();
    }
  });

  it('uses a larger impact effect for grenade launcher projectile explosions', async () => {
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    await import('../src/main');
    await flushPromises();

    appInstance.spawnImpactVfx.mockClear();
    const onGameEvent = connectMock.mock.calls[0]?.[0]?.onGameEvent as
      | ((event: { type: string; serverTick: number; events: unknown[] }) => void)
      | undefined;
    onGameEvent?.({
      type: 'GameEventBatch',
      serverTick: 0,
      events: [
        {
          type: 'ProjectileSpawnFx',
          shooterId: 'conn',
          weaponSlot: 1,
          shotSeq: 77,
          projectileId: 501,
          posXQ: 0,
          posYQ: 0,
          posZQ: 0,
          velXQ: 0,
          velYQ: 0,
          velZQ: 100,
          ttlQ: 80
        },
        {
          type: 'ProjectileImpactFx',
          projectileId: 501,
          hitWorld: true,
          targetId: '',
          posXQ: 10,
          posYQ: 11,
          posZQ: 12,
          normalOctX: 0,
          normalOctY: 0,
          surfaceType: 0
        }
      ]
    });
    beforeRenderHook?.(0.016, 1000);

    expect(appInstance.spawnImpactVfx).toHaveBeenCalledWith(
      expect.objectContaining({
        size: 1.35,
        ttl: 0.32
      })
    );
  });

  it('projects projectile world-hit decals onto wall-aligned static surfaces', async () => {
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    const staticRoot = new THREE.Object3D();
    staticRoot.userData.afpsStaticSurface = true;
    sceneMock.children = [staticRoot];

    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    mesh.userData.afpsStaticSurface = true;
    mesh.updateMatrixWorld(true);

    const raycastSpy = vi
      .spyOn(THREE.Raycaster.prototype, 'intersectObjects')
      .mockImplementation(function () {
        const origin = this.ray.origin.clone();
        const dir = this.ray.direction.clone();
        if (Math.abs(dir.x) > 0.9 && Math.abs(dir.y) < 0.2 && Math.abs(dir.z) < 0.2) {
          const point = new THREE.Vector3(origin.x + dir.x * 0.65, 0.95, -6.0);
          return [
            {
              distance: 0.65,
              point,
              object: mesh,
              face: { normal: new THREE.Vector3(1, 0, 0) }
            } as unknown as THREE.Intersection
          ];
        }
        const point = origin.clone().addScaledVector(dir, 1.0);
        point.y = 3.4;
        return [
          {
            distance: 1.0,
            point,
            object: mesh,
            face: { normal: new THREE.Vector3(0, 1, 0) }
          } as unknown as THREE.Intersection
        ];
      });

    try {
      await import('../src/main');
      await flushPromises();

      appInstance.spawnDecalVfx.mockClear();
      const onGameEvent = connectMock.mock.calls[0]?.[0]?.onGameEvent as
        | ((event: { type: string; serverTick: number; events: unknown[] }) => void)
        | undefined;
      onGameEvent?.({
        type: 'GameEventBatch',
        serverTick: 0,
        events: [
          {
            type: 'ProjectileImpactFx',
            projectileId: 999,
            hitWorld: true,
            targetId: '',
            posXQ: 0,
            posYQ: 340,
            posZQ: -600,
            normalOctX: 32767,
            normalOctY: 0,
            surfaceType: 0
          }
        ]
      });
      beforeRenderHook?.(0.016, 1000);

      expect(appInstance.spawnDecalVfx).toHaveBeenCalledTimes(1);
      const decalCall = appInstance.spawnDecalVfx.mock.calls[0]?.[0] as
        | { position?: { x: number; y: number; z: number }; normal?: { x: number; y: number; z: number } }
        | undefined;
      expect(decalCall).toBeDefined();
      expect(decalCall?.position?.y ?? 999).toBeLessThan(2.1);
      expect(Math.abs(decalCall?.normal?.y ?? 1)).toBeLessThan(0.3);
    } finally {
      raycastSpy.mockRestore();
    }
  });

  it('shows explosion overlay when local player is hit by grenade projectile', async () => {
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    await import('../src/main');
    await flushPromises();

    const onGameEvent = connectMock.mock.calls[0]?.[0]?.onGameEvent as
      | ((event: { type: string; serverTick: number; events: unknown[] }) => void)
      | undefined;
    onGameEvent?.({
      type: 'GameEventBatch',
      serverTick: 0,
      events: [
        {
          type: 'ProjectileSpawnFx',
          shooterId: 'other',
          weaponSlot: 1,
          shotSeq: 3,
          projectileId: 9001,
          posXQ: 0,
          posYQ: 0,
          posZQ: 0,
          velXQ: 0,
          velYQ: 0,
          velZQ: 100,
          ttlQ: 60
        },
        {
          type: 'ProjectileImpactFx',
          projectileId: 9001,
          hitWorld: false,
          targetId: 'conn',
          posXQ: 0,
          posYQ: 0,
          posZQ: 0,
          normalOctX: 0,
          normalOctY: 0,
          surfaceType: 0
        }
      ]
    });
    beforeRenderHook?.(0.016, 1000);

    const overlays = Array.from(document.querySelectorAll('.explosion-overlay')) as HTMLDivElement[];
    const overlay = overlays.at(-1) ?? null;
    expect(overlay).toBeTruthy();
    expect(overlay?.dataset.visible).toBe('true');
  });

  it('shows explosion overlay for nearby grenade splash even without direct target id', async () => {
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    await import('../src/main');
    await flushPromises();

    const onGameEvent = connectMock.mock.calls[0]?.[0]?.onGameEvent as
      | ((event: { type: string; serverTick: number; events: unknown[] }) => void)
      | undefined;
    onGameEvent?.({
      type: 'GameEventBatch',
      serverTick: 0,
      events: [
        {
          type: 'ProjectileSpawnFx',
          shooterId: 'other',
          weaponSlot: 1,
          shotSeq: 3,
          projectileId: 9002,
          posXQ: 0,
          posYQ: 0,
          posZQ: 0,
          velXQ: 0,
          velYQ: 0,
          velZQ: 100,
          ttlQ: 60
        },
        {
          type: 'ProjectileImpactFx',
          projectileId: 9002,
          hitWorld: true,
          targetId: '',
          posXQ: 0,
          posYQ: 0,
          posZQ: 0,
          normalOctX: 0,
          normalOctY: 0,
          surfaceType: 0
        }
      ]
    });
    beforeRenderHook?.(0.016, 1000);

    const overlays = Array.from(document.querySelectorAll('.explosion-overlay')) as HTMLDivElement[];
    const overlay = overlays.at(-1) ?? null;
    expect(overlay).toBeTruthy();
    expect(overlay?.dataset.visible).toBe('true');
  });

  it('shows explosion overlay when local player is direct-hit and spawn fx is missing', async () => {
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    await import('../src/main');
    await flushPromises();

    const onGameEvent = connectMock.mock.calls[0]?.[0]?.onGameEvent as
      | ((event: { type: string; serverTick: number; events: unknown[] }) => void)
      | undefined;
    onGameEvent?.({
      type: 'GameEventBatch',
      serverTick: 0,
      events: [
        {
          type: 'ProjectileImpactFx',
          projectileId: 9010,
          hitWorld: false,
          targetId: 'conn',
          posXQ: 0,
          posYQ: 0,
          posZQ: 0,
          normalOctX: 0,
          normalOctY: 0,
          surfaceType: 0
        }
      ]
    });
    beforeRenderHook?.(0.016, 1000);

    const overlays = Array.from(document.querySelectorAll('.explosion-overlay')) as HTMLDivElement[];
    const overlay = overlays.at(-1) ?? null;
    expect(overlay).toBeTruthy();
    expect(overlay?.dataset.visible).toBe('true');
  });

  it('shows keyframe interval in metrics before snapshots arrive', async () => {
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20, snapshotKeyframeInterval: 7 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    await import('../src/main');
    await flushPromises();

    expect(statusMock.setMetrics).toHaveBeenCalledWith(expect.stringContaining('kf 7'));
    const lastMetrics = statusMock.setMetrics.mock.calls.at(-1)?.[0] as string;
    expect(lastMetrics).toEqual(expect.stringContaining('ping '));
    expect(lastMetrics).toEqual(expect.stringContaining('ev '));
    expect(lastMetrics).toEqual(expect.stringContaining('pool '));
  });

  it('updates sensitivity from settings overlay', async () => {
    envMock.getSignalingUrl.mockReturnValue(undefined);
    envMock.getSignalingAuthToken.mockReturnValue(undefined);

    await import('../src/main');

    expect(settingsOptions?.onSensitivityChange).toBeTypeOf('function');
    settingsOptions?.onSensitivityChange?.(0.005);
    expect(appInstance.setLookSensitivity).toHaveBeenCalledWith(0.005);
    expect(hudMock.setSensitivity).toHaveBeenCalledWith(0.005);
    expect(sensitivityMock.saveSensitivity).toHaveBeenCalledWith(0.005, window.localStorage);
  });

  it('updates metrics visibility from settings overlay', async () => {
    envMock.getSignalingUrl.mockReturnValue(undefined);
    envMock.getSignalingAuthToken.mockReturnValue(undefined);

    await import('../src/main');

    expect(settingsOptions?.onShowMetricsChange).toBeTypeOf('function');
    settingsOptions?.onShowMetricsChange?.(false);
    expect(statusMock.setMetricsVisible).toHaveBeenCalledWith(false);
    expect(metricsSettingsMock.saveMetricsVisibility).toHaveBeenCalledWith(false, window.localStorage);
  });

  it('updates audio settings from settings overlay', async () => {
    envMock.getSignalingUrl.mockReturnValue(undefined);
    envMock.getSignalingAuthToken.mockReturnValue(undefined);

    await import('../src/main');

    expect(settingsOptions?.onAudioSettingsChange).toBeTypeOf('function');
    settingsOptions?.onAudioSettingsChange?.({
      master: 0.4,
      sfx: 0.3,
      ui: 0.2,
      music: 0.1,
      muted: true
    });
    expect(audioManagerMock.setMuted).toHaveBeenCalledWith(true);
    expect(audioManagerMock.setVolume).toHaveBeenCalledWith('master', 0.4);
    expect(audioManagerMock.setVolume).toHaveBeenCalledWith('sfx', 0.3);
    expect(audioManagerMock.setVolume).toHaveBeenCalledWith('ui', 0.2);
    expect(audioManagerMock.setVolume).toHaveBeenCalledWith('music', 0.1);
    expect(audioSettingsMock.saveAudioSettings).toHaveBeenCalled();
  });

  it('persists FX settings from settings overlay', async () => {
    envMock.getSignalingUrl.mockReturnValue(undefined);
    envMock.getSignalingAuthToken.mockReturnValue(undefined);

    await import('../src/main');

    expect(settingsOptions?.onFxSettingsChange).toBeTypeOf('function');
    const next = { muzzleFlash: false, tracers: false, decals: true, aimDebug: true };
    settingsOptions?.onFxSettingsChange?.(next);
    expect(fxSettingsMock.saveFxSettings).toHaveBeenCalledWith(next, window.localStorage);
  });

  it('persists loadout changes from settings overlay', async () => {
    envMock.getSignalingUrl.mockReturnValue(undefined);
    envMock.getSignalingAuthToken.mockReturnValue(undefined);

    await import('../src/main');

    expect(settingsOptions?.onLoadoutBitsChange).toBeTypeOf('function');
    const nextBits = LOADOUT_BITS.optic | LOADOUT_BITS.suppressor;
    settingsOptions?.onLoadoutBitsChange?.(nextBits);
    expect(window.localStorage.getItem('afps.loadout.bits')).toBe(String(nextBits));
  });

  it('toggles debug overlays on tilde key', async () => {
    envMock.getSignalingUrl.mockReturnValue(undefined);
    envMock.getSignalingAuthToken.mockReturnValue(undefined);
    appInstance.getPlayerPose.mockReturnValueOnce({
      posX: 12.3456,
      posY: -7.8912,
      posZ: 0.1234,
      velX: 0,
      velY: 0,
      velZ: 0
    });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await import('../src/main');
    const projectionTelemetry = (window as unknown as {
      __afpsProjectionTelemetry?: { enabled: () => boolean };
    }).__afpsProjectionTelemetry;
    const initialTelemetryEnabled = projectionTelemetry?.enabled() ?? false;

    statusMock.setVisible.mockClear();
    settingsMock.setVisible.mockClear();
    hudMock.element.dataset.debug = '';

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Backquote' }));
    expect(statusMock.setVisible).toHaveBeenCalledWith(true);
    expect(statusMock.element.dataset.debug).toBe('true');
    expect(settingsMock.setVisible).not.toHaveBeenCalled();
    expect(hudMock.element.dataset.debug).toBe('true');
    expect(projectionTelemetry?.enabled()).toBe(true);
    expect(logSpy).toHaveBeenCalledWith('[afps] player coords', {
      x: 12.346,
      y: -7.891,
      z: 0.123
    });
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Backquote' }));
    expect(projectionTelemetry?.enabled()).toBe(initialTelemetryEnabled);
    logSpy.mockRestore();
  });

  it('forces status metrics visible while debug overlays are open', async () => {
    envMock.getSignalingUrl.mockReturnValue(undefined);
    envMock.getSignalingAuthToken.mockReturnValue(undefined);
    metricsSettingsMock.loadMetricsVisibility.mockReturnValue(false);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await import('../src/main');

    expect(statusMock.setMetricsVisible).toHaveBeenCalledWith(false);
    statusMock.setMetricsVisible.mockClear();

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Backquote' }));
    expect(statusMock.setMetricsVisible).toHaveBeenCalledWith(true);

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Backquote' }));
    expect(statusMock.setMetricsVisible.mock.calls.at(-1)?.[0]).toBe(false);
    logSpy.mockRestore();
  });

  it('renders and expires kill feed announcements for all players', async () => {
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    await import('../src/main');
    await flushPromises();

    const config = connectMock.mock.calls[0]?.[0] as {
      onPlayerProfile?: (profile: { type: string; clientId: string; nickname: string; characterId: string }) => void;
      onGameEvent?: (event: { type: string; serverTick: number; events: unknown[] }) => void;
    };
    config.onPlayerProfile?.({
      type: 'PlayerProfile',
      clientId: 'killer-id',
      nickname: 'Killer',
      characterId: 'casual-a'
    });
    config.onPlayerProfile?.({
      type: 'PlayerProfile',
      clientId: 'victim-id',
      nickname: 'Victim',
      characterId: 'casual-b'
    });
    vi.useFakeTimers();
    try {
      config.onGameEvent?.({
        type: 'GameEventBatch',
        serverTick: 0,
        events: [{ type: 'KillFeedFx', killerId: 'killer-id', victimId: 'victim-id' }]
      });
      beforeRenderHook?.(0.016, 1000);

      const feedEntry = document.querySelector('.kill-feed-entry');
      expect(feedEntry?.textContent).toContain('Killer eliminated Victim');

      vi.advanceTimersByTime(4500);
      expect(feedEntry?.classList.contains('is-fading')).toBe(true);

      vi.advanceTimersByTime(500);
      expect(document.querySelector('.kill-feed-entry')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not override crouch input while debug overlays are visible', async () => {
    connectMock.mockResolvedValue({
      connectionId: 'conn',
      serverHello: { serverTickRate: 60, snapshotRate: 20 },
      unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
      nextClientMessageSeq: () => 1,
      getServerSeqAck: () => 0
    });
    envMock.getSignalingUrl.mockReturnValue('https://example.test');
    envMock.getSignalingAuthToken.mockReturnValue('token');

    await import('../src/main');
    await flushPromises();

    const senderArgs = createInputSenderMock.mock.calls[0]?.[0] as {
      onSend?: (cmd: Record<string, unknown>) => void;
    };
    const resetCallsBeforeOpen = samplerInstance.reset.mock.calls.length;
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Backquote' }));
    expect(samplerInstance.reset.mock.calls.length).toBeGreaterThan(resetCallsBeforeOpen);

    const cmd: Record<string, unknown> = {
      type: 'InputCmd',
      inputSeq: 1,
      moveX: 0,
      moveY: 0,
      lookDeltaX: 0,
      lookDeltaY: 0,
      viewYaw: 0,
      viewPitch: 0,
      weaponSlot: 0,
      jump: false,
      fire: false,
      ads: false,
      sprint: false,
      crouch: false,
      dash: false,
      grapple: false,
      shield: false,
      shockwave: false
    };
    senderArgs.onSend?.(cmd);
    expect(cmd.crouch).toBe(false);

    const crouchPressedCmd: Record<string, unknown> = {
      ...cmd,
      inputSeq: 2,
      crouch: true
    };
    senderArgs.onSend?.(crouchPressedCmd);
    expect(crouchPressedCmd.crouch).toBe(true);

    const resetCallsBeforeClose = samplerInstance.reset.mock.calls.length;
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Backquote' }));
    expect(samplerInstance.reset.mock.calls.length).toBeGreaterThan(resetCallsBeforeClose);

    const afterCloseCmd: Record<string, unknown> = {
      ...cmd,
      inputSeq: 3,
      crouch: false
    };
    senderArgs.onSend?.(afterCloseCmd);
    expect(afterCloseCmd.crouch).toBe(false);
  });

  it('toggles the settings window on escape', async () => {
    envMock.getSignalingUrl.mockReturnValue(undefined);
    envMock.getSignalingAuthToken.mockReturnValue(undefined);

    await import('../src/main');

    settingsMock.setVisible.mockClear();

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }));
    expect(settingsMock.setVisible).toHaveBeenCalledWith(true);
  });

  it('loads wasm sim when url is configured', async () => {
    envMock.getSignalingUrl.mockReturnValue(undefined);
    envMock.getSignalingAuthToken.mockReturnValue(undefined);
    envMock.getWasmSimUrl.mockReturnValue('/wasm/afps_sim.js');

    const sim = { dispose: vi.fn() };
    const predictionSim = {
      step: vi.fn(),
      getState: vi.fn(() => ({
        x: 0,
        y: 0,
        z: 0,
        velX: 0,
        velY: 0,
        velZ: 0,
        dashCooldown: 0,
        shieldTimer: 0,
        shieldCooldown: 0,
        shieldActive: false,
        shockwaveCooldown: 0
      })),
      setState: vi.fn(),
      reset: vi.fn(),
      setConfig: vi.fn()
    };
    wasmLoaderMock.mockResolvedValue(sim);
    wasmAdapterMock.mockReturnValue(predictionSim);
    wasmParityMock.mockReturnValue({
      ok: true,
      deltaX: 0,
      deltaY: 0,
      deltaZ: 0,
      deltaVx: 0,
      deltaVy: 0,
      deltaVz: 0,
      deltaDashCooldown: 0,
      js: { x: 0, y: 0, z: 0, velX: 0, velY: 0, velZ: 0, dashCooldown: 0 },
      wasm: { x: 0, y: 0, z: 0, velX: 0, velY: 0, velZ: 0, dashCooldown: 0 }
    });

    await import('../src/main');
    await Promise.resolve();

    expect(wasmLoaderMock).toHaveBeenCalledWith('/wasm/afps_sim.js');
    expect(wasmAdapterMock).toHaveBeenCalledWith(sim);
    expect(appInstance.setPredictionSim).toHaveBeenCalledWith(predictionSim);
    expect(statusMock.setDetail).toHaveBeenCalledWith('WASM sim loaded');

    window.dispatchEvent(new Event('beforeunload'));
    expect(sim.dispose).toHaveBeenCalled();
  });

  it('warns when wasm sim fails to load', async () => {
    envMock.getSignalingUrl.mockReturnValue(undefined);
    envMock.getSignalingAuthToken.mockReturnValue(undefined);
    envMock.getWasmSimUrl.mockReturnValue('/wasm/afps_sim.js');

    wasmLoaderMock.mockRejectedValue(new Error('missing'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await import('../src/main');
    await Promise.resolve();

    expect(statusMock.setDetail).toHaveBeenCalledWith(expect.stringContaining('warn: wasm sim failed'));
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('runs wasm parity check when enabled', async () => {
    envMock.getSignalingUrl.mockReturnValue(undefined);
    envMock.getSignalingAuthToken.mockReturnValue(undefined);
    envMock.getWasmSimUrl.mockReturnValue('/wasm/afps_sim.js');
    envMock.getWasmSimParity.mockReturnValue(true);

    const sim = { dispose: vi.fn() };
    const predictionSim = {
      step: vi.fn(),
      getState: vi.fn(() => ({
        x: 0,
        y: 0,
        z: 0,
        velX: 0,
        velY: 0,
        velZ: 0,
        dashCooldown: 0,
        shieldTimer: 0,
        shieldCooldown: 0,
        shieldActive: false,
        shockwaveCooldown: 0
      })),
      setState: vi.fn(),
      reset: vi.fn(),
      setConfig: vi.fn()
    };
    wasmLoaderMock.mockResolvedValue(sim);
    wasmAdapterMock.mockReturnValue(predictionSim);
    wasmParityMock.mockReturnValue({
      ok: true,
      deltaX: 0,
      deltaY: 0,
      deltaZ: 0,
      deltaVx: 0,
      deltaVy: 0,
      deltaVz: 0,
      deltaDashCooldown: 0,
      js: { x: 0, y: 0, z: 0, velX: 0, velY: 0, velZ: 0, dashCooldown: 0 },
      wasm: { x: 0, y: 0, z: 0, velX: 0, velY: 0, velZ: 0, dashCooldown: 0 }
    });

    await import('../src/main');
    await Promise.resolve();

    expect(wasmParityMock).toHaveBeenCalledWith(sim);
  });

  it('warns when wasm parity check fails', async () => {
    envMock.getSignalingUrl.mockReturnValue(undefined);
    envMock.getSignalingAuthToken.mockReturnValue(undefined);
    envMock.getWasmSimUrl.mockReturnValue('/wasm/afps_sim.js');
    envMock.getWasmSimParity.mockReturnValue(true);

    const sim = { dispose: vi.fn() };
    const predictionSim = {
      step: vi.fn(),
      getState: vi.fn(() => ({
        x: 0,
        y: 0,
        z: 0,
        velX: 0,
        velY: 0,
        velZ: 0,
        dashCooldown: 0,
        shieldTimer: 0,
        shieldCooldown: 0,
        shieldActive: false,
        shockwaveCooldown: 0
      })),
      setState: vi.fn(),
      reset: vi.fn(),
      setConfig: vi.fn()
    };
    wasmLoaderMock.mockResolvedValue(sim);
    wasmAdapterMock.mockReturnValue(predictionSim);
    wasmParityMock.mockReturnValue({
      ok: false,
      deltaX: 0.1,
      deltaY: 0.2,
      deltaZ: 0.3,
      deltaVx: 0.05,
      deltaVy: 0.15,
      deltaVz: 0.25,
      deltaDashCooldown: 0.05,
      js: { x: 0, y: 0, z: 0, velX: 0, velY: 0, velZ: 0, dashCooldown: 0 },
      wasm: { x: 1, y: 1, z: 1, velX: 0.1, velY: 0.2, velZ: 0.3, dashCooldown: 0.1 }
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await import('../src/main');
    await Promise.resolve();

    expect(statusMock.setDetail).toHaveBeenCalledWith(expect.stringContaining('parity mismatch'));
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  describe('input, death and session state', () => {
    const connectSession = async () => {
      const send = vi.fn();
      const channel = { label: 'afps_unreliable', readyState: 'open' as 'open' | 'closed', send };
      connectMock.mockResolvedValue({
        connectionId: 'conn',
        serverHello: { serverTickRate: 60, snapshotRate: 20, connectionNonce: 'nonce-1' },
        unreliableChannel: channel,
        nextClientMessageSeq: () => 1,
        getServerSeqAck: () => 0,
        close: vi.fn()
      });
      envMock.getSignalingUrl.mockReturnValue('https://example.test');
      envMock.getSignalingAuthToken.mockReturnValue('token');
      await import('../src/main');
      await vi.waitFor(() => expect(createInputSenderMock).toHaveBeenCalled());
      const config = connectMock.mock.calls[0]?.[0] as {
        onSnapshot: (snapshot: Record<string, unknown>) => void;
        onGameEvent: (batch: Record<string, unknown>) => void;
        onPlayerProfile: (profile: Record<string, unknown>) => void;
        onMatchState: (state: Record<string, unknown>) => void;
        buildClientHello: (...args: unknown[]) => Uint8Array;
        onPlayerLeft: (clientId: string) => void;
      };
      const { onSend } = createInputSenderMock.mock.calls[0]?.[0] as {
        onSend: (cmd: Record<string, unknown>) => void;
      };
      const sendCmd = (overrides: Record<string, unknown> = {}) => {
        const cmd: Record<string, unknown> = { type: 'InputCmd', inputSeq: 1, moveX: 0, moveY: 0, weaponSlot: 0, ...overrides };
        onSend(cmd);
        return cmd;
      };
      const shotsSent = () =>
        send.mock.calls.filter(
          ([payload]) =>
            typeof payload !== 'string' && decodeEnvelope(payload)?.header.msgType === MessageType.FireWeaponRequest
        ).length;
      const snapshot = (clientId: string, health = 100) =>
        config.onSnapshot({ type: 'StateSnapshot', serverTick: 1, clientId, health, posX: 0, posY: 0, posZ: 0, kills: 0 });
      return { channel, config, send, sendCmd, shotsSent, snapshot };
    };

    const withCameraRotation = (rotation: { x: number; y: number; z: number }, run: () => void) => {
      const camera = appInstance.state.camera as { rotation?: typeof rotation };
      camera.rotation = rotation;
      try {
        run();
      } finally {
        delete camera.rotation;
      }
    };

    const scoreboardText = () => Array.from(document.querySelectorAll('.scoreboard-overlay')).at(-1)?.textContent ?? '';

    it('shows the magazine of the weapon in hand, and none while the server is on another one', async () => {
      const { config } = await connectSession();
      const own = (extra: Record<string, unknown>) =>
        config.onSnapshot({
          type: 'StateSnapshot', serverTick: 1, clientId: 'conn', health: 100, posX: 0, posY: 0, posZ: 0, kills: 0,
          weaponSlot: 0, playerFlags: 0, ...extra
        });
      own({ ammoInMag: 30 });
      expect(hudMock.setMagazine).toHaveBeenLastCalledWith({ ammo: 30, low: false, reloading: false });
      own({ ammoInMag: 5, playerFlags: 1 << 2 });
      expect(hudMock.setMagazine).toHaveBeenLastCalledWith({ ammo: 5, low: true, reloading: true });
      own({ ammoInMag: 8, weaponSlot: 3 });
      expect(hudMock.setMagazine).toHaveBeenLastCalledWith(undefined);
    });

    it('draws remote players between snapshots and fires at the tick they were drawn at', async () => {
      const { channel, config, sendCmd } = await connectSession();
      const beforeRender = appInstance.setBeforeRender.mock.calls.at(-1)?.[0] as (delta: number, now: number) => void;
      const start = performance.now();
      const nowSpy = vi.spyOn(window.performance, 'now');
      // Everyone else is drawn in one layer; the only avatar in it is the other player's.
      const avatarX = () =>
        appInstance.state.scene.add.mock.calls
          .map(([object]: [{ children?: { position: { x: number } }[] }]) => object)
          .find((object) => object.children?.length)?.children?.at(-1)?.position.x;
      try {
        const drawn: (number | undefined)[] = [];
        for (let frame = 0; frame < 30; frame += 1) {
          const now = start + frame * (1000 / 60);
          nowSpy.mockReturnValue(now);
          if (frame % 3 === 0) {
            config.onSnapshot({
              type: 'StateSnapshot', serverTick: 100 + frame, clientId: 'other', health: 100, kills: 0,
              posX: frame, posY: 0, posZ: 0, velX: 60, velY: 0, velZ: 0,
              viewYawQ: 0, viewPitchQ: 0, playerFlags: 0, weaponSlot: 0
            });
          }
          beforeRender(1 / 60, now);
          drawn.push(avatarX());
        }
        const steps = drawn.slice(15).map((x, i) => x! - drawn[14 + i]!);
        steps.forEach((step) => expect(step).toBeCloseTo(1, 1));

        sendCmd({ inputSeq: 42, fire: true });
        const envelope = channel.send.mock.calls
          .map(([payload]) => decodeEnvelope(payload))
          .find((entry) => entry?.header.msgType === MessageType.FireWeaponRequest);
        const fire = FireWeaponRequest.getRootAsFireWeaponRequest(new flatbuffers.ByteBuffer(envelope!.payload));
        expect(fire.renderTick() - 100).toBeCloseTo(drawn.at(-1)!, 1);
        expect(fire.renderTick()).toBeLessThan(127);
        expect(fire.inputSeq()).toBe(41);
      } finally {
        nowSpy.mockRestore();
      }
    });

    it('turns the camera on frames between inputs', async () => {
      const { sendCmd } = await connectSession();
      const beforePose = appInstance.setBeforePose.mock.calls.at(-1)?.[0] as () => void;
      samplerInstance.takeLook.mockReturnValueOnce({ x: 8, y: -3 });
      appInstance.applyLookDelta.mockClear();
      beforePose();
      expect(appInstance.applyLookDelta).toHaveBeenCalledWith(8, -3);
      // Already applied, but the input still reports it.
      expect(sendCmd({ inputSeq: 1, lookDeltaX: 1, lookDeltaY: 0 })).toMatchObject({ lookDeltaX: 9, lookDeltaY: -3 });
      expect(appInstance.applyLookDelta).toHaveBeenLastCalledWith(1, 0);
    });

    it('activates mouse actions only while locked with settings closed', async () => {
      pointerLockMock.supported = true;
      pointerLockMock.isLocked.mockReturnValue(true);
      await connectSession();
      const { isMouseActive } = createInputSamplerMock.mock.calls[0]?.[0] as { isMouseActive: () => boolean };

      expect(isMouseActive()).toBe(true);
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }));
      expect(isMouseActive()).toBe(false);
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }));
      expect(isMouseActive()).toBe(true);
      pointerLockMock.isLocked.mockReturnValue(false);
      expect(isMouseActive()).toBe(false);
    });

    it('ignores hotkeys typed into a text field', async () => {
      envMock.getSignalingUrl.mockReturnValue(undefined);
      await import('../src/main');
      const overlay = Array.from(document.querySelectorAll<HTMLElement>('.scoreboard-overlay')).at(-1)!;
      const input = document.createElement('input');
      input.type = 'text';
      document.body.append(input);
      settingsMock.setVisible.mockClear();

      input.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
      expect(overlay.dataset.visible).toBe('false');
      expect(settingsMock.setVisible).not.toHaveBeenCalled();

      // Focused settings sliders must not swallow Escape.
      input.type = 'range';
      input.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
      expect(settingsMock.setVisible).toHaveBeenCalledWith(true);
      input.remove();
    });

    it('kicks the view upward and stops short of flipping over', async () => {
      const { sendCmd } = await connectSession();
      sendCmd({ fire: true });
      withCameraRotation({ x: 0, y: 0, z: 0 }, () => {
        beforeRenderHook?.(0, 1000);
        expect(appInstance.state.camera).toMatchObject({ rotation: { x: expect.any(Number) } });
        expect((appInstance.state.camera as unknown as { rotation: { x: number } }).rotation.x).toBeGreaterThan(0);
      });

      const maxPitch = Math.PI / 2 - 0.01;
      appInstance.getLookAngles.mockReturnValue({ yaw: 0, pitch: -maxPitch });
      withCameraRotation({ x: maxPitch, y: 0, z: 0 }, () => {
        beforeRenderHook?.(0, 1000);
        expect((appInstance.state.camera as unknown as { rotation: { x: number } }).rotation.x).toBeCloseTo(maxPitch);
      });
    });

    it('keeps the death camera pose applied by the app', async () => {
      await connectSession();
      withCameraRotation({ x: -1.15, y: 0, z: -0.55 }, () => {
        beforeRenderHook?.(0.016, 1000);
        expect((appInstance.state.camera as unknown as { rotation: { x: number } }).rotation.x).toBeCloseTo(-1.15);
      });
    });

    it('suppresses actions but not look while dead, and needs a new press after respawn', async () => {
      const { sendCmd, shotsSent, snapshot } = await connectSession();
      const semiSlot = WEAPON_DEFS.findIndex((weapon) => weapon.fireMode === 'SEMI');
      const pressed = {
        weaponSlot: semiSlot,
        fire: true,
        ads: true,
        jump: true,
        dash: true,
        grapple: true,
        shield: true,
        shockwave: true,
        lookDeltaX: 3
      };

      snapshot('conn', 0);
      appInstance.applyLookDelta.mockClear();
      const cmd = sendCmd(pressed);
      expect(cmd).toMatchObject({
        fire: false,
        ads: false,
        jump: false,
        dash: false,
        grapple: false,
        shield: false,
        shockwave: false
      });
      expect(appInstance.applyLookDelta.mock.calls[0]?.[0]).toBeGreaterThan(0);
      expect(shotsSent()).toBe(0);

      snapshot('conn', 100);
      sendCmd(pressed);
      expect(shotsSent()).toBe(0);
      sendCmd({ weaponSlot: semiSlot, fire: false });
      sendCmd(pressed);
      expect(shotsSent()).toBe(1);
    });

    it('drops departed players from the scoreboard but keeps active ones', async () => {
      vi.useFakeTimers();
      try {
        const { config, snapshot } = await connectSession();
        for (const [clientId, nickname] of [
          ['gone', 'Departed'],
          ['here', 'Remaining']
        ]) {
          config.onPlayerProfile({ type: 'PlayerProfile', clientId, nickname, characterId: 'placeholder-a' });
        }
        snapshot('gone');
        for (let i = 0; i < 12; i += 1) {
          await vi.advanceTimersByTimeAsync(1000);
          snapshot('here');
          snapshot('conn');
          if (i === 5) {
            expect(scoreboardText()).toContain('Departed');
          }
        }
        expect(scoreboardText()).not.toContain('Departed');
        expect(scoreboardText()).toContain('Remaining');
        expect(scoreboardText()).toContain('TestPilot');
      } finally {
        vi.useRealTimers();
      }
    });

    it('clears pickups when the session ends', async () => {
      vi.useFakeTimers();
      try {
        const { channel, config } = await connectSession();
        sceneMock.add.mockClear();
        config.onGameEvent({
          type: 'GameEventBatch',
          serverTick: 0,
          events: [
            { type: 'PickupSpawnedFx', pickupId: 7, kind: 0, posXQ: 0, posYQ: 0, posZQ: 0, weaponSlot: 0, amount: 25 }
          ]
        });
        beforeRenderHook?.(0.016, 1000);
        const pickupRoot = sceneMock.add.mock.calls[0]?.[0];
        expect(pickupRoot).toBeTruthy();
        expect(sceneMock.remove).not.toHaveBeenCalledWith(pickupRoot);

        channel.readyState = 'closed';
        await vi.advanceTimersByTimeAsync(600);
        expect(sceneMock.remove).toHaveBeenCalledWith(pickupRoot);
      } finally {
        vi.useRealTimers();
      }
    });

    describe('kill cam', () => {
      const KILL_TICK = 300;
      let nowMs = 0;
      let clock: { mockRestore: () => void };
      beforeEach(() => {
        nowMs = 0;
        document.querySelectorAll('.killcam-overlay').forEach((node) => node.remove());
        window.localStorage?.removeItem?.('afps.killcam.enabled');
        audioManagerMock.play.mockClear();
        audioManagerMock.playPositional.mockClear();
        audioManagerMock.setListenerPosition.mockClear();
        // A session's connection check must not run in real time against this clock, or outlive its test.
        vi.useFakeTimers({ toFake: ['setInterval', 'setTimeout', 'clearInterval', 'clearTimeout'] });
        clock = vi.spyOn(window.performance, 'now').mockImplementation(() => nowMs);
      });
      afterEach(() => {
        clock.mockRestore();
        vi.clearAllTimers();
        vi.useRealTimers();
      });

      const overlay = () => document.querySelector<HTMLElement>('.killcam-overlay')!;

      const startDeath = async () => {
        const session = await connectSession();
        const { config } = session;
        config.onPlayerProfile({ type: 'PlayerProfile', clientId: 'eve', nickname: 'Eve', characterId: 'placeholder-a' });
        const send = (clientId: string, serverTick: number, overrides: Record<string, unknown> = {}) =>
          config.onSnapshot({
            type: 'StateSnapshot',
            clientId,
            serverTick,
            health: 100,
            posX: 0,
            posY: 0,
            posZ: 0,
            velX: 0,
            velY: 0,
            velZ: 0,
            weaponSlot: 0,
            viewYawQ: 0,
            viewPitchQ: 0,
            playerFlags: 0,
            loadoutBits: 0,
            kills: 0,
            deaths: 0,
            ...overrides
          });
        const run = (from: number, to: number, health: number) => {
          for (let tick = from; tick < to; tick += 1) {
            nowMs = (tick * 1000) / 60;
            if (tick % 3 === 0) {
              send('eve', tick, { posX: 12, posY: 8 });
              send('conn', tick, { health });
            }
            beforeRenderHook?.(1 / 60, nowMs);
          }
        };
        const kill = (tick: number) =>
          config.onGameEvent({
            type: 'GameEventBatch',
            serverTick: tick,
            events: [{ type: 'KillFeedFx', killerId: 'eve', victimId: 'conn', cause: 2, weaponSlot: 1 }]
          });
        return { ...session, send, run, kill };
      };

      const startReplay = async () => {
        const session = await startDeath();
        session.run(0, KILL_TICK, 100);
        session.kill(KILL_TICK);
        session.run(KILL_TICK, KILL_TICK + 40, 0);
        return session;
      };

      it('replays the kill from the killer and returns to the live view on respawn', async () => {
        const { send } = await startReplay();
        expect(appInstance.setViewOverride).toHaveBeenCalledTimes(1);
        const view = appInstance.setViewOverride.mock.calls[0]![0] as { position: { x: number; z: number } };
        expect(view.position).toMatchObject({ x: 12, z: 8 });
        expect(audioManagerMock.setListenerPosition.mock.calls.at(-1)![0]).toMatchObject({ x: 12, z: 8 });
        expect(overlay().dataset.visible).toBe('true');
        expect(overlay().textContent).toContain('Eve');
        expect(overlay().textContent).toContain(WEAPON_DEFS[1]!.displayName);

        send('conn', KILL_TICK + 180);
        expect(appInstance.setViewOverride).toHaveBeenLastCalledWith(null);
        expect(overlay().dataset.visible).toBe('false');
      });

      it('names the weapon in the kill feed', async () => {
        appInstance.getRenderTick.mockReturnValue(KILL_TICK);
        const { kill } = await startDeath();
        kill(KILL_TICK);
        beforeRenderHook?.(1 / 60, 1000);
        const entry = Array.from(document.querySelectorAll('.kill-feed-entry')).at(-1);
        expect(entry?.textContent).toBe(`Eve eliminated TestPilot (${WEAPON_DEFS[1]!.displayName})`);
      });

      it('is skipped with X, which sends no action', async () => {
        const { run, sendCmd } = await startReplay();
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyX' }));
        expect(appInstance.setViewOverride).toHaveBeenLastCalledWith(null);
        run(KILL_TICK + 40, KILL_TICK + 120, 0);
        expect(appInstance.setViewOverride).toHaveBeenCalledTimes(2);
        const { skipKillCam, ...others } = DEFAULT_BINDINGS;
        expect(skipKillCam).toEqual(['KeyX']);
        expect(Object.values(others).flat()).not.toContain('KeyX');
        expect(sendCmd()).toMatchObject({ moveX: 0, moveY: 0 });
      });

      it('is skipped with the chosen key, which the overlay names', async () => {
        const { run } = await startReplay();
        expect(overlay().textContent).toContain('X to skip');
        settingsOptions?.onBindingsChange?.({ ...DEFAULT_BINDINGS, skipKillCam: ['KeyG'] });
        expect(overlay().textContent).toContain('G to skip');
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyX' }));
        run(KILL_TICK + 40, KILL_TICK + 42, 0);
        expect(appInstance.setViewOverride).not.toHaveBeenCalledWith(null);
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyG' }));
        expect(appInstance.setViewOverride).toHaveBeenLastCalledWith(null);
      });

      it('keeps running with settings open and stops when turned off there', async () => {
        const { run } = await startReplay();
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }));
        run(KILL_TICK + 40, KILL_TICK + 50, 0);
        expect(overlay().dataset.visible).toBe('true');
        settingsOptions?.onKillCamEnabledChange?.(false);
        expect(appInstance.setViewOverride).toHaveBeenLastCalledWith(null);
        expect(window.localStorage.getItem('afps.killcam.enabled')).toBe('false');
      });

      it('keeps live state updating but holds back live sounds and hit effects', async () => {
        const { config } = await startReplay();
        audioManagerMock.play.mockClear();
        audioManagerMock.playPositional.mockClear();
        hudMock.triggerHitmarker.mockClear();
        appInstance.ingestSnapshot.mockClear();
        casingPoolMock.spawn.mockClear();
        config.onSnapshot({ type: 'StateSnapshot', clientId: 'conn', serverTick: KILL_TICK + 41, health: 0, kills: 3, deaths: 1 });
        config.onGameEvent({
          type: 'GameEventBatch',
          serverTick: KILL_TICK + 41,
          events: [
            { type: 'HitConfirmedFx', targetId: 'eve', damage: 1, killed: true },
            { type: 'ShotFiredFx', shooterId: 'eve', weaponSlot: 0, shotSeq: 5, dryFire: false },
            { type: 'KillFeedFx', killerId: 'conn', victimId: 'eve', cause: 2, weaponSlot: 1 },
            { type: 'DamageTakenFx', damage: 20, direction: 2, shielded: false },
            { type: 'AbilityUsedFx', playerId: 'eve', ability: 2, posXQ: 0, posYQ: 0, posZQ: 0, dirYawQ: 0 }
          ]
        });
        // Effects wait until the players they belong to are drawn at that tick.
        for (let tick = KILL_TICK + 41; tick < KILL_TICK + 60; tick += 1) {
          nowMs = (tick * 1000) / 60;
          beforeRenderHook?.(1 / 60, nowMs);
        }

        expect(appInstance.ingestSnapshot).toHaveBeenCalledTimes(1);
        expect(hudMock.setScore).toHaveBeenLastCalledWith({ kills: 3, deaths: 1 });
        expect(Array.from(document.querySelectorAll('.kill-feed-entry')).at(-1)?.textContent).toContain('eliminated Eve');
        expect(audioManagerMock.play).not.toHaveBeenCalled();
        expect(audioManagerMock.playPositional).not.toHaveBeenCalled();
        expect(hudMock.triggerHitmarker).not.toHaveBeenCalled();
        expect(casingPoolMock.spawn).not.toHaveBeenCalled();
        expect(document.querySelectorAll('.damage-indicator')).toHaveLength(0);
      });

      it('does not turn the player while they watch', async () => {
        const { sendCmd } = await startReplay();
        appInstance.applyLookDelta.mockClear();
        const beforePose = appInstance.setBeforePose.mock.calls.at(-1)?.[0] as () => void;
        samplerInstance.takeLook.mockReturnValueOnce({ x: 8, y: -3 });
        beforePose();
        expect(appInstance.applyLookDelta).not.toHaveBeenCalled();
        expect(sendCmd({ lookDeltaX: 50, lookDeltaY: 5 })).toMatchObject({ lookDeltaX: 0, lookDeltaY: 0 });
        expect(appInstance.applyLookDelta).toHaveBeenCalledWith(0, 0);
      });

      it('ends when the match results come up', async () => {
        const { config } = await startReplay();
        expect(overlay().dataset.visible).toBe('true');
        config.onMatchState({
          type: 'MatchState',
          phase: 4,
          serverTick: KILL_TICK + 40,
          phaseEndTick: KILL_TICK + 760,
          resetTick: KILL_TICK + 760,
          killLimit: 20,
          timeLimitSeconds: 300,
          shortHanded: false,
          endReason: 1,
          standings: []
        });
        expect(appInstance.setViewOverride).toHaveBeenLastCalledWith(null);
        expect(overlay().dataset.visible).toBe('false');
      });

      it('ends when the connection drops', async () => {
        const { channel } = await startReplay();
        channel.readyState = 'closed';
        await vi.advanceTimersByTimeAsync(600);
        expect(appInstance.setViewOverride).toHaveBeenLastCalledWith(null);
        expect(overlay().dataset.visible).toBe('false');
      });

      it('stays on the death view when turned off in a previous visit', async () => {
        const { saveKillCamEnabled } = await import('../src/killcam/settings');
        const store = new Map<string, string>();
        const storage = {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, value: string) => void store.set(key, value),
          removeItem: (key: string) => void store.delete(key)
        };
        vi.stubGlobal('localStorage', storage);
        try {
          saveKillCamEnabled(false, storage as unknown as Storage);
          await startReplay();
          expect(settingsOptions?.initialKillCamEnabled).toBe(false);
          expect(appInstance.setViewOverride).not.toHaveBeenCalled();
        } finally {
          vi.unstubAllGlobals();
        }
      });
    });

    it('blocks keys only while settings are open and releases held ones', async () => {
      pointerLockMock.supported = true;
      await connectSession();
      const { isKeyboardActive } = createInputSamplerMock.mock.calls[0]?.[0] as { isKeyboardActive: () => boolean };
      samplerInstance.reset.mockClear();

      expect(isKeyboardActive()).toBe(true);
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }));
      expect(isKeyboardActive()).toBe(false);
      expect(samplerInstance.reset).toHaveBeenCalledTimes(1);
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }));
      expect(isKeyboardActive()).toBe(true);
    });

    it('shows a failed first connection, retries with backoff and then offers a way out', async () => {
      vi.useFakeTimers();
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        envMock.getSignalingUrl.mockReturnValue('https://example.test');
        envMock.getSignalingAuthToken.mockReturnValue('token');
        connectMock.mockRejectedValue(new Error('Failed to fetch'));
        await import('../src/main');
        await vi.advanceTimersByTimeAsync(0);
        const buttons = () =>
          Array.from(statusMock.element.querySelectorAll('.status-actions'))
            .at(-1)!
            .querySelectorAll('button');

        expect(connectMock).toHaveBeenCalledTimes(1);
        expect(statusMock.setVisible).toHaveBeenLastCalledWith(true);
        expect(statusMock.setDetail).toHaveBeenLastCalledWith('Failed to fetch. Next try in 1 s (1 of 12)');
        expect(Array.from(buttons()).map((button) => button.hidden)).toEqual([true, false]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(connectMock).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1999);
        expect(connectMock).toHaveBeenCalledTimes(2);

        await vi.advanceTimersByTimeAsync(600_000);
        expect(connectMock).toHaveBeenCalledTimes(13);
        expect(statusMock.setState).toHaveBeenLastCalledWith('error', 'Could not reach the server: Failed to fetch');
        expect(statusMock.setVisible).toHaveBeenLastCalledWith(true);
        expect(Array.from(buttons()).map((button) => button.hidden)).toEqual([false, false]);

        connectMock.mockReset();
        connectMock.mockResolvedValue({
          connectionId: 'conn',
          serverHello: { serverTickRate: 60, snapshotRate: 20 },
          unreliableChannel: { label: 'afps_unreliable', readyState: 'open', send: vi.fn() },
          nextClientMessageSeq: () => 1,
          getServerSeqAck: () => 0,
          close: vi.fn()
        });
        buttons()[0]!.click();
        await vi.advanceTimersByTimeAsync(0);
        expect(connectMock).toHaveBeenCalledTimes(1);
        expect(statusMock.setVisible).toHaveBeenLastCalledWith(false);
        expect(statusMock.element.dataset.problem).toBe('false');
      } finally {
        errorSpy.mockRestore();
        vi.useRealTimers();
      }
    });

    it('resends the loadout until the local snapshot shows it', async () => {
      vi.useFakeTimers();
      try {
        const { config, send } = await connectSession();
        const loadoutsSent = () =>
          send.mock.calls.filter(([payload]) => decodeEnvelope(payload)?.header.msgType === MessageType.SetLoadoutRequest)
            .length;
        settingsOptions?.onLoadoutBitsChange?.(LOADOUT_BITS.optic);
        const before = loadoutsSent();
        const observe = (clientId: string, loadoutBits: number) =>
          config.onSnapshot({ type: 'StateSnapshot', serverTick: 1, clientId, health: 100, posX: 0, posY: 0, posZ: 0, kills: 0, loadoutBits });
        await vi.advanceTimersByTimeAsync(600);
        observe('other', 0);
        expect(loadoutsSent()).toBe(before);
        observe('conn', 0);
        expect(loadoutsSent()).toBe(before + 1);
        await vi.advanceTimersByTimeAsync(600);
        observe('conn', LOADOUT_BITS.optic);
        expect(loadoutsSent()).toBe(before + 1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps the selected weapon after a reconnect', async () => {
      vi.useFakeTimers();
      try {
        const { channel, sendCmd } = await connectSession();
        sendCmd({ weaponSlot: 5 });
        channel.readyState = 'closed';
        await vi.advanceTimersByTimeAsync(600);
        channel.readyState = 'open';
        await vi.advanceTimersByTimeAsync(1200);
        expect(createInputSamplerMock).toHaveBeenCalledTimes(2);
        expect(createInputSamplerMock.mock.calls[1]?.[0]).toMatchObject({ initialWeaponSlot: 5 });
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not kick the view when the magazine is empty', async () => {
      const { config, sendCmd, shotsSent } = await connectSession();
      const ammo = (weaponSlot: number, ammoInMag: number) =>
        config.onSnapshot({ type: 'StateSnapshot', serverTick: 1, clientId: 'conn', health: 100, posX: 0, posY: 0, posZ: 0, kills: 0, weaponSlot, ammoInMag });
      const pitchAfterShot = (slot: number) => {
        sendCmd({ weaponSlot: slot, fire: false });
        sendCmd({ weaponSlot: slot, fire: true });
        let pitch = 0;
        withCameraRotation({ x: 0, y: 0, z: 0 }, () => {
          beforeRenderHook?.(0, 1000);
          pitch = (appInstance.state.camera as unknown as { rotation: { x: number } }).rotation.x;
        });
        return pitch;
      };
      ammo(0, 0);
      expect(pitchAfterShot(0)).toBeCloseTo(0);
      // The request still goes out: it is what starts the reload.
      expect(shotsSent()).toBe(1);
      // Another slot's count says nothing about this one.
      expect(pitchAfterShot(1)).toBeGreaterThan(0);
    });

    it('starts the local flash and tracer at the gun and leaves remote ones at the shot', async () => {
      const { config } = await connectSession();
      const muzzle = { x: 0.4, y: 1.3, z: -1 };
      appInstance.getViewmodelMuzzle.mockReturnValue(muzzle);
      const fire = (shooterId: string, shotSeq: number) => {
        config.onGameEvent({
          type: 'GameEventBatch',
          serverTick: 0,
          events: [
            { type: 'ShotFiredFx', shooterId, weaponSlot: 0, shotSeq, dryFire: false },
            {
              type: 'ShotTraceFx',
              shooterId,
              weaponSlot: 0,
              shotSeq,
              // Sim direction (0, -1, 0): straight ahead at yaw 0.
              dirOctX: 0,
              dirOctY: -32767,
              hitDistQ: 1000,
              hitKind: 1,
              surfaceType: 0,
              normalOctX: 0,
              normalOctY: 32767,
              showTracer: true,
              hitPosXQ: 0,
              hitPosYQ: -1000,
              hitPosZQ: 160
            }
          ]
        });
        beforeRenderHook?.(0.016, 1000);
      };

      fire('conn', 1);
      expect(appInstance.spawnMuzzleFlashVfx).toHaveBeenLastCalledWith(
        expect.objectContaining({ position: muzzle, followViewmodel: true })
      );
      const tracer = appInstance.spawnTracerVfx.mock.calls.at(-1)?.[0] as {
        origin: typeof muzzle;
        dir: typeof muzzle;
        length: number;
      };
      expect(tracer.origin).toEqual(muzzle);
      expect(tracer.origin.x + tracer.dir.x * tracer.length).toBeCloseTo(0);
      expect(tracer.origin.y + tracer.dir.y * tracer.length).toBeCloseTo(1.6);
      expect(tracer.origin.z + tracer.dir.z * tracer.length).toBeCloseTo(-10);

      fire('other', 1);
      const remote = appInstance.spawnMuzzleFlashVfx.mock.calls.at(-1)?.[0] as { position: typeof muzzle };
      expect(remote).toMatchObject({ followViewmodel: false });
      expect(remote.position.z).toBeCloseTo(-0.2);
    });

    describe('combat feedback', () => {
      let nowMs = 0;
      let clock: { mockRestore: () => void };
      beforeEach(() => {
        nowMs = 1000;
        clock = vi.spyOn(window.performance, 'now').mockImplementation(() => nowMs);
        document.querySelectorAll('.damage-feedback').forEach((node) => node.remove());
      });
      afterEach(() => clock.mockRestore());

      const connected = async () => {
        const session = await connectSession();
        const own = (overrides: Record<string, unknown> = {}) =>
          session.config.onSnapshot({
            type: 'StateSnapshot',
            clientId: 'conn',
            serverTick: 1,
            lastProcessedInputSeq: 0,
            health: 100,
            ammoInMag: 30,
            weaponSlot: 0,
            weaponHeatQ: 0,
            playerFlags: 0,
            posX: 0,
            posY: 0,
            posZ: 0,
            kills: 0,
            ...overrides
          });
        own();
        const reset = () => {
          for (const mock of [
            appInstance.spawnMuzzleFlashVfx,
            appInstance.spawnTracerVfx,
            appInstance.spawnImpactVfx,
            appInstance.recordWeaponFired,
            casingPoolMock.spawn,
            audioManagerMock.play,
            audioManagerMock.playPositional
          ]) {
            mock.mockClear();
          }
        };
        reset();
        const events = (...list: Record<string, unknown>[]) => {
          session.config.onGameEvent({ type: 'GameEventBatch', serverTick: 0, events: list });
          beforeRenderHook?.(0.016, nowMs);
        };
        const shot = (clientShotSeq: number, shotSeq = clientShotSeq, dryFire = false) => [
          { type: 'ShotFiredFx', shooterId: 'conn', weaponSlot: 0, shotSeq, dryFire, clientShotSeq },
          {
            type: 'ShotTraceFx',
            shooterId: 'conn',
            weaponSlot: 0,
            shotSeq,
            dirOctX: 0,
            dirOctY: -32767,
            hitDistQ: 1000,
            hitKind: 1,
            surfaceType: 0,
            normalOctX: 0,
            normalOctY: 32767,
            showTracer: true,
            hitPosXQ: 0,
            hitPosYQ: -1000,
            hitPosZQ: 160
          }
        ];
        const fireSounds = () =>
          audioManagerMock.playPositional.mock.calls.filter(([key]) => String(key).includes(':fire')).length;
        let inputSeq = 10;
        const pull = (slot = 0) => {
          session.sendCmd({ inputSeq: (inputSeq += 30), fire: false, weaponSlot: slot });
          nowMs += 200;
          session.sendCmd({ inputSeq: (inputSeq += 30), fire: true, weaponSlot: slot });
        };
        return { ...session, own, reset, events, shot, fireSounds, pull };
      };

      it('shows our own shot at once and not again when the server reports it', async () => {
        const t = await connected();
        for (let i = 1; i <= 3; i += 1) {
          t.pull();
        }
        expect(t.shotsSent()).toBeGreaterThanOrEqual(3);
        expect(appInstance.spawnMuzzleFlashVfx).toHaveBeenCalledTimes(3);
        expect(casingPoolMock.spawn).toHaveBeenCalledTimes(3);
        expect(t.fireSounds()).toBe(3);
        expect(appInstance.recordWeaponFired).toHaveBeenCalledTimes(3);
        // The third shot of the automatic rifle carries the tracer, from the gun to straight ahead.
        expect(appInstance.spawnTracerVfx).toHaveBeenCalledTimes(1);
        expect(appInstance.spawnTracerVfx.mock.calls[0]![0]).toMatchObject({ origin: { x: 0.4, y: 1.3, z: -1 } });
        expect(appInstance.spawnImpactVfx).not.toHaveBeenCalled();

        t.reset();
        t.events(...t.shot(1), ...t.shot(2), ...t.shot(3));
        expect(appInstance.spawnMuzzleFlashVfx).not.toHaveBeenCalled();
        expect(appInstance.spawnTracerVfx).not.toHaveBeenCalled();
        expect(casingPoolMock.spawn).not.toHaveBeenCalled();
        expect(t.fireSounds()).toBe(0);
        // Where it hit is only known to the server.
        expect(appInstance.spawnImpactVfx).toHaveBeenCalledTimes(3);
      });

      it('waits for the server when a shot may be refused, then shows it once', async () => {
        const t = await connected();
        t.own({ serverTick: 2, ammoInMag: 0 });
        t.pull();
        expect(t.shotsSent()).toBeGreaterThan(0);
        expect(appInstance.spawnMuzzleFlashVfx).not.toHaveBeenCalled();
        expect(t.fireSounds()).toBe(0);
        t.events(...t.shot(1));
        expect(appInstance.spawnMuzzleFlashVfx).toHaveBeenCalledTimes(1);
        expect(t.fireSounds()).toBe(1);
      });

      it('still clicks when a shown shot turns out to be a dry fire', async () => {
        const t = await connected();
        t.pull();
        t.reset();
        t.events(t.shot(1, 1, true)[0]!);
        expect(audioManagerMock.playPositional.mock.calls.map(([key]) => key)).toEqual([expect.stringContaining('dry')]);
      });

      it('shows damage on arrival, with its direction, and hides it in time', async () => {
        const t = await connected();
        t.config.onGameEvent({
          type: 'GameEventBatch',
          serverTick: 500,
          events: [{ type: 'DamageTakenFx', damage: 20, direction: 2, shielded: false }]
        });
        expect(audioManagerMock.play).toHaveBeenCalledWith('fx:hurt', expect.anything());
        beforeRenderHook?.(0.016, nowMs);
        const mark = document.querySelector<HTMLElement>('.damage-indicator')!;
        expect(mark.style.transform).toContain('rotate(1.57');
        beforeRenderHook?.(0.016, nowMs + 2000);
        expect(document.querySelector('.damage-indicator')).toBeNull();
        t.own({ serverTick: 3, health: 20 });
        expect(audioManagerMock.play).toHaveBeenCalledWith('fx:low-health', expect.anything());
      });

      it('gives hits, shielded hits and kills their own sounds', async () => {
        const t = await connected();
        const soundOf = (event: Record<string, unknown>) => {
          t.reset();
          t.events({ type: 'HitConfirmedFx', targetId: 'eve', damage: 10, killed: false, shielded: false, ...event });
          return audioManagerMock.play.mock.calls.map(([key]) => key);
        };
        expect(soundOf({})).toEqual(['impact']);
        expect(soundOf({ shielded: true })).toEqual(['fx:shield-hit']);
        expect(hudMock.triggerHitmarker).toHaveBeenLastCalledWith(false, true);
        expect(soundOf({ killed: true })).toEqual(['fx:kill']);
      });

      it('plays a near miss from the side it passes on', async () => {
        const t = await connected();
        const [, trace] = t.shot(9);
        t.events(
          { ...trace, shooterId: 'eve', hitPosXQ: 100, hitPosYQ: 1000, hitDistQ: 2000, dirOctY: 32767 },
          { type: 'NearMissFx', shooterId: 'eve', shotSeq: 9, strength: 255 }
        );
        const [key, position] = audioManagerMock.playPositional.mock.calls.find(([name]) => String(name).includes('whiz'))!;
        expect(key).toBe('fx:whiz:2');
        expect((position as { x: number }).x).toBeGreaterThan(0.4);
        expect((position as { z: number }).z).toBeLessThan(-0.4);
      });

      it('shows our own abilities when we use them and ignores the echo', async () => {
        const t = await connected();
        const cooldowns = { dash: 0, shockwave: 0, shieldCooldown: 0, shieldTimer: 0, shieldActive: false };
        appInstance.getAbilityCooldowns.mockReturnValueOnce(cooldowns).mockReturnValueOnce({ ...cooldowns, dash: 1 });
        t.sendCmd({ inputSeq: 500, dash: true });
        const dashes = () => audioManagerMock.playPositional.mock.calls.filter(([key]) => key === 'fx:dash').length;
        expect(dashes()).toBe(1);
        const used = { type: 'AbilityUsedFx', ability: 1, posXQ: 0, posYQ: 0, posZQ: 0, dirYawQ: 0 };
        t.events({ ...used, playerId: 'conn' });
        expect(dashes()).toBe(1);
        t.events({ ...used, playerId: 'eve' });
        expect(dashes()).toBe(2);
      });

      it('closes the connection when the page goes away', async () => {
        // Pages of earlier tests still listen on this window, so call only the handler of this one.
        const listen = vi.spyOn(window, 'addEventListener');
        await connected();
        const session = (await connectMock.mock.results[0]!.value) as { close: ReturnType<typeof vi.fn> };
        expect(session.close).not.toHaveBeenCalled();
        const handlers = listen.mock.calls.filter(([type]) => type === 'pagehide');
        listen.mockRestore();
        expect(handlers).toHaveLength(1);
        (handlers[0]![1] as () => void)();
        expect(session.close).toHaveBeenCalledTimes(1);
      });

      it('forgets a player who left at once, even when an older snapshot arrives after', async () => {
        const t = await connected();
        const text = () => Array.from(document.querySelectorAll('.scoreboard-overlay')).at(-1)?.textContent ?? '';
        t.config.onPlayerProfile({ type: 'PlayerProfile', clientId: 'gone', nickname: 'Leaver', characterId: 'placeholder-a' });
        t.snapshot('gone');
        expect(text()).toContain('Leaver');
        t.config.onPlayerLeft('gone');
        expect(text()).not.toContain('Leaver');
        t.snapshot('gone');
        expect(text()).not.toContain('gone');
      });
    });

    it('plays footsteps on roofs but not in the air', async () => {
      await connectSession();
      const walk = (velZ: number) => {
        audioManagerMock.play.mockClear();
        for (let i = 0; i < 20; i += 1) {
          appInstance.getPlayerPose.mockReturnValue({ posX: i, posY: 0, posZ: 2.8, velX: 5, velY: 0, velZ });
          beforeRenderHook?.(0.016, 1000 + i * 200);
        }
        return audioManagerMock.play.mock.calls.filter(([key]) => key === 'footstep').length;
      };
      expect(walk(0)).toBeGreaterThan(0);
      expect(walk(-3)).toBe(0);
      appInstance.getPlayerPose.mockReturnValue({ posX: 0, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0 });
    });

    describe('match', () => {
      const matchState = (overrides: Record<string, unknown> = {}) => ({
        type: 'MatchState',
        phase: 3,
        serverTick: 100,
        phaseEndTick: 18100,
        resetTick: 100,
        killLimit: 20,
        timeLimitSeconds: 300,
        shortHanded: false,
        endReason: 0,
        standings: [],
        ...overrides
      });
      const last = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector)).at(-1)!;

      it('holds fire during the results and needs a new press afterwards', async () => {
        const { config, sendCmd, shotsSent, snapshot } = await connectSession();
        const weaponSlot = WEAPON_DEFS.findIndex((weapon) => weapon.fireMode === 'SEMI');
        snapshot('conn');
        config.onMatchState(matchState({ phase: 4, phaseEndTick: 800, resetTick: 800 }));
        expect(last('.match-results').dataset.visible).toBe('true');
        expect(sendCmd({ weaponSlot, fire: true, ads: true, moveX: 1, jump: true })).toMatchObject({
          fire: false,
          ads: false,
          jump: true
        });
        expect(shotsSent()).toBe(0);

        config.onMatchState(matchState({ phase: 2, serverTick: 800, phaseEndTick: 1400, resetTick: 1400 }));
        expect(last('.match-results').dataset.visible).toBe('false');
        sendCmd({ weaponSlot, fire: true });
        expect(shotsSent()).toBe(0);
        sendCmd({ weaponSlot, fire: false });
        sendCmd({ weaponSlot, fire: true });
        expect(shotsSent()).toBe(1);
      });

      it('passes the coming reset on and clears projectiles once it is drawn', async () => {
        appInstance.resetRound.mockClear();
        const { config } = await connectSession();
        config.onMatchState(matchState({ phase: 2, serverTick: 90, phaseEndTick: 100, resetTick: 100 }));
        expect(appInstance.setResetTick).toHaveBeenLastCalledWith(100);
        const at = (serverTick: number) =>
          config.onSnapshot({ type: 'StateSnapshot', serverTick, clientId: 'conn', health: 100, kills: 0 });
        const now = window.performance.now();
        at(90);
        beforeRenderHook?.(0.016, now);
        expect(appInstance.resetRound).not.toHaveBeenCalled();
        beforeRenderHook?.(0.016, now + 400);
        beforeRenderHook?.(0.016, now + 420);
        expect(appInstance.resetRound).toHaveBeenCalledTimes(1);
      });

      it('asks for the old score back only when it reconnects', async () => {
        const { ClientHello } = await import('../src/net/fbs/afps/protocol/client-hello');
        const resumeNonce = (payload: Uint8Array) =>
          ClientHello.getRootAsClientHello(new flatbuffers.ByteBuffer(decodeEnvelope(payload)!.payload)).resumeNonce();
        const hello = (config: { buildClientHello: (...args: unknown[]) => Uint8Array }) =>
          resumeNonce(config.buildClientHello('token', 'conn', 'dev', undefined, 1, 0));
        let first: string | null | undefined;
        const { config } = await connectSession();
        first = hello(config);
        // After the session is up, the next hello belongs to a reconnect.
        expect(first).toBe('nonce-1');
        vi.resetModules();
        connectMock.mockReset();
        createInputSenderMock.mockClear();
        connectMock.mockImplementation((next: { buildClientHello: (...args: unknown[]) => Uint8Array }) => {
          first = hello(next);
          return Promise.resolve(null);
        });
        await import('../src/main');
        await vi.waitFor(() => expect(connectMock).toHaveBeenCalled());
        expect(first).toBeNull();
      });
    });

    it('does not rebuild the scoreboard for snapshots that change nothing on it', async () => {
      const { config, snapshot } = await connectSession();
      snapshot('here');
      const body = Array.from(document.querySelectorAll('.scoreboard-overlay tbody')).at(-1)!;
      const row = body.firstChild;
      snapshot('here');
      snapshot('conn');
      snapshot('conn');
      const settled = body.firstChild;
      snapshot('here');
      snapshot('conn');
      expect(body.firstChild).toBe(settled);
      expect(row).toBeTruthy();
      config.onSnapshot({ type: 'StateSnapshot', serverTick: 2, clientId: 'here', health: 100, posX: 0, posY: 0, posZ: 0, kills: 3 });
      expect(body.textContent).toContain('3');
    });

    it('applies and saves control settings while playing', async () => {
      const { sendCmd } = await connectSession();
      const args = createInputSamplerMock.mock.calls[0]![0] as Record<string, unknown>;
      expect(args).toMatchObject({ toggles: { ads: false, crouch: false }, bindings: DEFAULT_BINDINGS });
      expect(sendCmd({ lookDeltaX: 10, lookDeltaY: 10 })).toMatchObject({ lookDeltaX: 10, lookDeltaY: 10 });

      const next = { ...DEFAULT_CONTROL_SETTINGS, adsSensitivity: 0.25, invertY: true, adsToggle: true };
      settingsOptions?.onControlsChange?.(next);
      expect(samplerInstance.setToggles).toHaveBeenLastCalledWith({ ads: true, crouch: false });
      expect(JSON.parse(window.localStorage.getItem('afps.controls.settings')!)).toEqual(next);
      expect(sendCmd({ lookDeltaX: 10, lookDeltaY: 10 })).toMatchObject({ lookDeltaX: 10, lookDeltaY: -10 });

      sendCmd({ ads: true });
      beforeRenderHook?.(100, 1000);
      const aimed = sendCmd({ ads: true, lookDeltaX: 10, lookDeltaY: 10 });
      expect(aimed.lookDeltaX).toBeCloseTo(2.5);
      expect(aimed.lookDeltaY).toBeCloseTo(-2.5);
    });

    it('applies and saves graphics settings, and zooms from the chosen field of view', async () => {
      const { sendCmd } = await connectSession();
      expect(appInstance.setBaseFov).toHaveBeenLastCalledWith(70);
      const next = { ...DEFAULT_GRAPHICS_SETTINGS, fov: 90, outlines: false };
      settingsOptions?.onGraphicsChange?.(next);
      expect(appInstance.setBaseFov).toHaveBeenLastCalledWith(90);
      expect(appInstance.setOutlinesEnabled).toHaveBeenLastCalledWith(false);
      expect(refreshViewportMock).not.toHaveBeenCalled();
      expect(JSON.parse(window.localStorage.getItem('afps.graphics.settings')!)).toEqual(next);

      const { resolvePixelRatio } = startAppMock.mock.calls[0]![0] as { resolvePixelRatio: (ratio: number) => number };
      expect(resolvePixelRatio(3)).toBe(2);
      settingsOptions?.onGraphicsChange?.({ ...next, resolutionScale: 0.5 });
      expect(refreshViewportMock).toHaveBeenCalledTimes(1);
      expect(resolvePixelRatio(3)).toBe(1);

      const camera = appInstance.state.camera as { fov?: number; updateProjectionMatrix?: () => void };
      camera.fov = 90;
      camera.updateProjectionMatrix = vi.fn();
      try {
        sendCmd({ ads: true });
        beforeRenderHook?.(100, 1000);
        expect(camera.fov).toBeCloseTo(90 * 0.78);
      } finally {
        delete camera.fov;
        delete camera.updateProjectionMatrix;
      }
    });

    it('lowers the resolution by itself only when asked to', async () => {
      await connectSession();
      const drawSlowly = (from: number) => {
        for (let i = 0; i < 60; i += 1) {
          beforeRenderHook?.(0.04, from + i * 40);
        }
      };
      drawSlowly(1000);
      expect(refreshViewportMock).not.toHaveBeenCalled();
      settingsOptions?.onGraphicsChange?.({ ...DEFAULT_GRAPHICS_SETTINGS, autoResolution: true });
      refreshViewportMock.mockClear();
      drawSlowly(5000);
      expect(refreshViewportMock).toHaveBeenCalled();
      const { resolvePixelRatio } = startAppMock.mock.calls[0]![0] as { resolvePixelRatio: (ratio: number) => number };
      expect(resolvePixelRatio(1)).toBeLessThan(1);
    });

    it('uses the saved keys, and rebinds without rejoining', async () => {
      const saved = { ...DEFAULT_BINDINGS, scoreboard: ['Tab'] };
      window.localStorage.setItem('afps.input.bindings', JSON.stringify(saved));
      await connectSession();
      expect(createInputSamplerMock.mock.calls[0]![0]).toMatchObject({ bindings: saved });
      const board = Array.from(document.querySelectorAll<HTMLElement>('.scoreboard-overlay')).at(-1)!;
      const press = (type: string, code: string) => window.dispatchEvent(new KeyboardEvent(type, { code }));
      press('keydown', 'KeyP');
      expect(board.dataset.visible).toBe('false');
      press('keydown', 'Tab');
      expect(board.dataset.visible).toBe('true');
      press('keyup', 'Tab');
      expect(board.dataset.visible).toBe('false');

      const next = { ...saved, scoreboard: ['Mouse3'] };
      settingsOptions?.onBindingsChange?.(next);
      expect(samplerInstance.setBindings).toHaveBeenLastCalledWith(next);
      expect(JSON.parse(window.localStorage.getItem('afps.input.bindings')!)).toEqual(next);
      window.dispatchEvent(new MouseEvent('mousedown', { button: 3 }));
      expect(board.dataset.visible).toBe('false');
      pointerLockMock.isLocked.mockReturnValue(true);
      window.dispatchEvent(new MouseEvent('mousedown', { button: 3 }));
      expect(board.dataset.visible).toBe('true');
      window.dispatchEvent(new MouseEvent('mouseup', { button: 3 }));
      expect(board.dataset.visible).toBe('false');
    });

    it('sends a reload only while alive, and ends toggled stances on death', async () => {
      const { sendCmd, snapshot } = await connectSession();
      snapshot('conn');
      samplerInstance.releaseToggles.mockClear();
      expect(sendCmd({ reload: true }).reload).toBe(true);
      expect(samplerInstance.releaseToggles).not.toHaveBeenCalled();
      snapshot('conn', 0);
      expect(sendCmd({ reload: true }).reload).toBe(false);
      expect(samplerInstance.releaseToggles).toHaveBeenCalled();
    });

    it('does not kick the camera for shots pulled during a reload', async () => {
      const { config, sendCmd } = await connectSession();
      const own = (playerFlags: number) =>
        config.onSnapshot({
          type: 'StateSnapshot',
          serverTick: 1,
          clientId: 'conn',
          health: 100,
          posX: 0,
          posY: 0,
          posZ: 0,
          kills: 0,
          weaponSlot: 0,
          ammoInMag: 12,
          playerFlags
        });
      const kick = () => {
        let pitch = 0;
        withCameraRotation({ x: 0, y: 0, z: 0 }, () => {
          sendCmd({ fire: false });
          sendCmd({ fire: true });
          beforeRenderHook?.(0, 1000);
          pitch = (appInstance.state.camera as unknown as { rotation: { x: number } }).rotation.x;
        });
        return pitch;
      };
      own(1 << 2);
      expect(kick()).toBeCloseTo(0);
      own(0);
      const clock = vi.spyOn(window.performance, 'now').mockReturnValue(window.performance.now() + 5000);
      expect(kick()).toBeGreaterThan(0);
      clock.mockRestore();
    });

    it('starts without access to browser storage', async () => {
      const descriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get: () => {
          throw new DOMException('denied', 'SecurityError');
        }
      });
      try {
        await connectSession();
        expect(startAppMock).toHaveBeenCalled();
        settingsOptions?.onLoadoutBitsChange?.(LOADOUT_BITS.grip);
      } finally {
        if (descriptor) {
          Object.defineProperty(window, 'localStorage', descriptor);
        }
      }
    });
  });
});
