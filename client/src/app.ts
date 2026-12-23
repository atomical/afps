import type { App, AppDimensions, AppState, NetworkSnapshot, Object3DLike, ThreeLike, ViewOverride } from './types';
import type { InputCmd } from './net/input_cmd';
import { ClientPrediction, type PredictionSim } from './net/prediction';
import { ViewSmoother } from './net/view_smoother';
import { SnapshotBuffer } from './net/snapshot_buffer';
import { createProceduralCloudLayer, type ProceduralCloudLayer } from './environment/procedural_clouds';
import { loadRetroUrbanMap, type LoadedRetroUrbanMap } from './environment/retro_urban_map';
import { resolveViewmodelScale } from './environment/viewmodel_fov';
import { attachWeaponViewmodel, loadWeaponViewmodel } from './environment/weapon_viewmodel';
import { findMuzzleLocal, viewmodelPointToWorld } from './environment/viewmodel_muzzle';
import { SIM_CONFIG, resolveEyeHeight } from './sim/config';
import { WEAPON_DEFS } from './weapons/config';
import { generateDecalTexture, generateImpactTexture, generateMuzzleFlashTexture, hashString } from './rendering/procedural_textures';
import { resolveSurfaceHeight, type AabbCollider } from './world/collision';

export interface CreateAppOptions {
  three: ThreeLike;
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  devicePixelRatio: number;
  lookSensitivity?: number;
  loadEnvironment?: boolean;
}

const PLAYER_FLAG_CROUCHED = 1 << 5;
const CAMERA_HEIGHT = resolveEyeHeight(SIM_CONFIG);
const CROUCH_CAMERA_HEIGHT = resolveEyeHeight(SIM_CONFIG, CAMERA_HEIGHT, true);
const CROUCH_CAMERA_BLEND_SPEED = 14;
const DEAD_HEALTH_EPSILON = 0.01;
const DEAD_CAMERA_FALL_PITCH = 1.15;
const DEAD_CAMERA_FALL_ROLL = 0.55;
const DEAD_CAMERA_DROP_METERS = 0.8;
const MAP_SEED_FLAG = 'VITE_MAP_SEED';
const PROCEDURAL_MAP_FLAG = 'VITE_PROCEDURAL_MAP';
const PROCEDURAL_CLOUDS_FLAG = 'VITE_PROCEDURAL_CLOUDS';

const parseMapSeed = (value: unknown) => {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) {
    return 0;
  }
  return Math.floor(parsed) >>> 0;
};

const parseBooleanFlag = (value: unknown, defaultValue: boolean) => {
  if (value === undefined || value === null || value === '') {
    return defaultValue;
  }
  const normalized = String(value).trim().toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') {
    return true;
  }
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') {
    return false;
  }
  return defaultValue;
};

const DEFAULTS = {
  fov: 70,
  near: 0.1,
  far: 100,
  cubeSize: 0.72,
  rotationSpeed: 1.25,
  lookSensitivity: 0.002,
  maxPitch: Math.PI / 2 - 0.01,
  cameraHeight: CAMERA_HEIGHT,
  background: 0x86bff0,
  groundColor: 0xe2c38a,
  groundSize: 220,
  groundOffsetY: -0.02,
  cubeColor: 0x4cc3ff,
  projectileColor: 0xf2d9a1,
  projectileSize: 0.12,
  projectileTtl: 1.2,
  tracerColor: 0xffd27d,
  tracerThickness: 0.03,
  tracerTtl: 0.08,
  tracerLength: 24,
  muzzleFlashSize: 0.34,
  muzzleFlashTtl: 0.06,
  impactSize: 0.32,
  impactTtl: 0.12,
  decalSize: 0.26,
  decalTtlMin: 6,
  decalTtlMax: 12,
  maxTracers: 36,
  maxMuzzleFlashes: 28,
  maxImpacts: 30,
  maxDecals: 90,
  ambientColor: 0xfff2d8,
  ambientIntensity: 0.55,
  keyLightColor: 0xfff7df,
  keyLightIntensity: 1.15,
  toonBands: 4,
  outlinesEnabled: true,
  outlineStrength: 1.2,
  outlineThickness: 0.6,
  outlineGlow: 0,
  outlineDownSampleRatio: 2,
  outlineTeamColors: [0x4cc3ff, 0xff6b6b],
  outlineTeamHiddenColors: [0x0f1624, 0x1a0b0b],
  outlineFlashColor: 0xfff1b8,
  outlineFlashHiddenColor: 0x2a1a0d,
  outlineFlashStrength: 2.0,
  outlineFlashThickness: 1.0,
  outlineFlashDurationMs: 140,
  viewmodelOutlineStrength: 2.6,
  viewmodelOutlineThickness: 1.4,
  viewmodelOutlineColor: 0x0f0f0f,
  snapshotRate: 20,
  tickRate: 60
};

type Disposable = { dispose?: () => void };

type ProjectileVfx = {
  id?: number;
  mesh: AppState['cube'];
  velocity: { x: number; y: number; z: number };
  ttl: number;
};

type TracerVfx = {
  mesh: AppState['cube'];
  ttl: number;
};

type TimedMeshVfx = {
  mesh: AppState['cube'];
  ttl: number;
  seed: number;
  /** Placed while another view was showing, so it is left out of that view. */
  hiddenFromOverride?: boolean;
  followOffset?: { x: number; y: number; z: number } | null;
};

export const createApp = ({
  three,
  canvas,
  width,
  height,
  devicePixelRatio,
  lookSensitivity: initialLookSensitivity,
  loadEnvironment = false
}: CreateAppOptions): App => {
  const dimensions: AppDimensions = { width, height, dpr: devicePixelRatio };

  const scene = new three.Scene();
  scene.background = new three.Color(DEFAULTS.background);

  const camera = new three.PerspectiveCamera(DEFAULTS.fov, width / height, DEFAULTS.near, DEFAULTS.far);
  camera.position.set(0, DEFAULTS.cameraHeight, 0);
  camera.rotation.order = 'YXZ';

  const renderer = new three.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(devicePixelRatio);
  renderer.setSize(width, height);
  renderer.outputColorSpace = three.SRGBColorSpace;
  renderer.toneMapping = three.NoToneMapping;

  const rampBands = Math.max(2, Math.round(DEFAULTS.toonBands));
  const rampData = new Uint8Array(rampBands * 4);
  for (let i = 0; i < rampBands; i += 1) {
    const shade = Math.round((i / (rampBands - 1)) * 255);
    const offset = i * 4;
    rampData[offset] = shade;
    rampData[offset + 1] = shade;
    rampData[offset + 2] = shade;
    rampData[offset + 3] = 255;
  }
  const toonRamp = new three.DataTexture(rampData, rampBands, 1);
  toonRamp.minFilter = three.NearestFilter;
  toonRamp.magFilter = three.NearestFilter;
  toonRamp.generateMipmaps = false;
  toonRamp.needsUpdate = true;

  const groundGeometry = new three.PlaneGeometry(DEFAULTS.groundSize, DEFAULTS.groundSize);
  const groundMaterial = new three.MeshToonMaterial({ color: DEFAULTS.groundColor, gradientMap: toonRamp });
  const ground = new three.Mesh(groundGeometry, groundMaterial);
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, DEFAULTS.groundOffsetY, 0);
  scene.add(ground);

  const supportsOutlines = Boolean(
    DEFAULTS.outlinesEnabled && three.EffectComposer && three.RenderPass && three.OutlinePass && three.Vector2
  );
  let composer: ReturnType<NonNullable<typeof three.EffectComposer>> | null = null;
  const outlinePasses: Array<ReturnType<NonNullable<typeof three.OutlinePass>>> = [];
  const outlineTeamVisibleColors = DEFAULTS.outlineTeamColors.map((color) => new three.Color(color));
  const outlineTeamHiddenColors = DEFAULTS.outlineTeamHiddenColors.map((color) => new three.Color(color));
  const outlineFlashVisibleColor = new three.Color(DEFAULTS.outlineFlashColor);
  const outlineFlashHiddenColor = new three.Color(DEFAULTS.outlineFlashHiddenColor);
  const viewmodelOutlineColor = new three.Color(DEFAULTS.viewmodelOutlineColor);
  const outlineTeamCount = Math.max(1, outlineTeamVisibleColors.length);
  let outlineTeamIndex = 0;
  let outlineFlashUntil = 0;
  let outlineFlashTeamIndex = 0;
  let outlineFlashActive = false;
  let viewmodelOutlinePass: ReturnType<NonNullable<typeof three.OutlinePass>> | null = null;

  const geometry = new three.BoxGeometry(DEFAULTS.cubeSize, DEFAULTS.cubeSize, DEFAULTS.cubeSize);
  const material = new three.MeshToonMaterial({ color: DEFAULTS.cubeColor, gradientMap: toonRamp });
  const cube = new three.Mesh(geometry, material);
  cube.position.set(0, 0.5, 0);
  scene.add(cube);

  const ambient = new three.AmbientLight(DEFAULTS.ambientColor, DEFAULTS.ambientIntensity);
  scene.add(ambient);

  const keyLight = new three.DirectionalLight(DEFAULTS.keyLightColor, DEFAULTS.keyLightIntensity);
  keyLight.position.set(4, 6, 2);
  scene.add(keyLight);

  const clampOutlineTeam = (team: number) => {
    if (!Number.isFinite(team)) {
      return 0;
    }
    return Math.max(0, Math.min(outlineTeamCount - 1, Math.floor(team)));
  };

  const getOutlineTeamColor = (colors: typeof outlineTeamVisibleColors, index: number) => colors[index];

  const applyOutlineBase = (pass: ReturnType<NonNullable<typeof three.OutlinePass>>, team: number) => {
    pass.edgeStrength = DEFAULTS.outlineStrength;
    pass.edgeThickness = DEFAULTS.outlineThickness;
    pass.edgeGlow = DEFAULTS.outlineGlow;
    pass.visibleEdgeColor = getOutlineTeamColor(outlineTeamVisibleColors, team);
    pass.hiddenEdgeColor = getOutlineTeamColor(outlineTeamHiddenColors, team);
  };

  const applyOutlineFlash = (
    pass: ReturnType<NonNullable<typeof three.OutlinePass>>,
    flashStrength: number,
    flashThickness: number
  ) => {
    pass.edgeStrength = flashStrength;
    pass.edgeThickness = flashThickness;
    pass.edgeGlow = DEFAULTS.outlineGlow;
    pass.visibleEdgeColor = outlineFlashVisibleColor;
    pass.hiddenEdgeColor = outlineFlashHiddenColor;
  };

  const applyViewmodelOutline = (pass: ReturnType<NonNullable<typeof three.OutlinePass>>) => {
    pass.edgeStrength = DEFAULTS.viewmodelOutlineStrength;
    pass.edgeThickness = DEFAULTS.viewmodelOutlineThickness;
    pass.edgeGlow = DEFAULTS.outlineGlow;
    pass.visibleEdgeColor = viewmodelOutlineColor;
    pass.hiddenEdgeColor = viewmodelOutlineColor;
  };

  const refreshOutlineSelection = () => {
    const cubeSelection = cube.visible === false ? [] : [cube];
    outlinePasses.forEach((pass, index) => {
      pass.selectedObjects = index === outlineTeamIndex ? cubeSelection : [];
    });
  };

  const refreshViewmodelOutline = () => {
    if (!viewmodelOutlinePass) {
      return;
    }
    viewmodelOutlinePass.selectedObjects = weaponViewmodelRoot ? [weaponViewmodelRoot] : [];
  };

  const refreshOutlineFlash = (nowMs: number) => {
    if (!outlineFlashActive) {
      return;
    }
    if (nowMs <= outlineFlashUntil) {
      return;
    }
    outlineFlashActive = false;
    const pass = outlinePasses[outlineFlashTeamIndex];
    applyOutlineBase(pass, outlineFlashTeamIndex);
  };

  const setOutlineTeam = (team: number) => {
    if (outlinePasses.length === 0) {
      outlineTeamIndex = clampOutlineTeam(team);
      return;
    }
    const next = clampOutlineTeam(team);
    if (next === outlineTeamIndex) {
      return;
    }
    if (outlineFlashActive && outlineFlashTeamIndex === outlineTeamIndex) {
      const pass = outlinePasses[outlineFlashTeamIndex];
      applyOutlineBase(pass, outlineFlashTeamIndex);
      outlineFlashActive = false;
    }
    outlineTeamIndex = next;
    refreshOutlineSelection();
  };

  const setLocalProxyVisible = (visible: boolean) => {
    const next = visible !== false;
    cube.visible = next;
    refreshOutlineSelection();
  };

  const triggerOutlineFlash = (options?: {
    killed?: boolean;
    team?: number;
    nowMs?: number;
    durationMs?: number;
  }) => {
    if (outlinePasses.length === 0) {
      return;
    }
    const now = options?.nowMs ?? performance.now();
    const rawDuration = options?.durationMs;
    const durationMs =
      Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : DEFAULTS.outlineFlashDurationMs;
    const team = clampOutlineTeam(options?.team ?? outlineTeamIndex);
    const flashStrength = options?.killed ? DEFAULTS.outlineFlashStrength * 1.2 : DEFAULTS.outlineFlashStrength;
    const flashThickness = options?.killed ? DEFAULTS.outlineFlashThickness * 1.1 : DEFAULTS.outlineFlashThickness;

    outlineFlashTeamIndex = team;
    outlineFlashUntil = now + durationMs;
    outlineFlashActive = true;
    const pass = outlinePasses[team];
    applyOutlineFlash(pass, flashStrength, flashThickness);
  };

  if (supportsOutlines && three.EffectComposer && three.RenderPass && three.OutlinePass && three.Vector2) {
    composer = new three.EffectComposer(renderer);
    const renderPass = new three.RenderPass(scene, camera);
    composer.addPass(renderPass);
    for (let i = 0; i < outlineTeamCount; i += 1) {
      const pass = new three.OutlinePass(new three.Vector2(width, height), scene, camera);
      pass.selectedObjects = [];
      pass.edgeStrength = DEFAULTS.outlineStrength;
      pass.edgeThickness = DEFAULTS.outlineThickness;
      pass.edgeGlow = DEFAULTS.outlineGlow;
      pass.downSampleRatio = DEFAULTS.outlineDownSampleRatio;
      pass.pulsePeriod = 0;
      applyOutlineBase(pass, i);
      outlinePasses.push(pass);
      composer.addPass(pass);
    }
    const viewPass = new three.OutlinePass(new three.Vector2(width, height), scene, camera);
    viewPass.selectedObjects = [];
    viewPass.edgeGlow = DEFAULTS.outlineGlow;
    viewPass.downSampleRatio = DEFAULTS.outlineDownSampleRatio;
    viewPass.pulsePeriod = 0;
    applyViewmodelOutline(viewPass);
    viewmodelOutlinePass = viewPass;
    composer.addPass(viewPass);
    refreshOutlineSelection();
  }

  const projectileGeometry = new three.BoxGeometry(
    DEFAULTS.projectileSize,
    DEFAULTS.projectileSize,
    DEFAULTS.projectileSize
  );
  const projectileMaterial = new three.MeshToonMaterial({
    color: DEFAULTS.projectileColor,
    gradientMap: toonRamp
  });
  const tracerMaterial = new three.MeshToonMaterial({ color: DEFAULTS.tracerColor, gradientMap: toonRamp });
  const tracerGeometry = new three.BoxGeometry(DEFAULTS.tracerThickness, DEFAULTS.tracerThickness, 1);
  const projectiles: ProjectileVfx[] = [];
  const projectileIndex = new Map<number, ProjectileVfx>();
  const tracers: TracerVfx[] = [];
  const freeTracers: TracerVfx[] = [];
  const muzzleFlashes: TimedMeshVfx[] = [];
  const freeMuzzleFlashes: TimedMeshVfx[] = [];
  const impacts: TimedMeshVfx[] = [];
  const freeImpacts: TimedMeshVfx[] = [];
  const decals: TimedMeshVfx[] = [];
  const freeDecals: TimedMeshVfx[] = [];
  const fireCooldowns = new Map<number, number>();

  const createRandom = (seed: number) => {
    let state = seed >>> 0;
    return () => {
      state |= 0;
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  const lerp = (min: number, max: number, t: number) => min + (max - min) * t;

  const makeDataTexture = (pixels: { data: Uint8Array; width: number; height: number }) => {
    const texture = new three.DataTexture(pixels.data, pixels.width, pixels.height);
    texture.minFilter = three.NearestFilter;
    texture.magFilter = three.NearestFilter;
    texture.generateMipmaps = false;
    (texture as unknown as { colorSpace?: unknown }).colorSpace = three.SRGBColorSpace;
    texture.needsUpdate = true;
    return texture;
  };

  const makeDecalMaterial = (color: number, map?: unknown) => {
    const BasicCtor = (three as unknown as { MeshBasicMaterial?: new (params: { color: number }) => unknown })
      .MeshBasicMaterial;
    const material = BasicCtor ? new BasicCtor({ color }) : new three.MeshToonMaterial({ color, gradientMap: toonRamp });
    (material as unknown as { map?: unknown }).map = map;
    (material as unknown as { transparent?: boolean }).transparent = true;
    (material as unknown as { depthWrite?: boolean }).depthWrite = false;
    (material as unknown as { depthTest?: boolean }).depthTest = true;
    (material as unknown as { opacity?: number }).opacity = 0.95;
    (material as unknown as { polygonOffset?: boolean }).polygonOffset = true;
    (material as unknown as { polygonOffsetFactor?: number }).polygonOffsetFactor = -1;
    (material as unknown as { polygonOffsetUnits?: number }).polygonOffsetUnits = -1;
    const DoubleSide = (three as unknown as { DoubleSide?: unknown }).DoubleSide;
    if (DoubleSide !== undefined) {
      (material as unknown as { side?: unknown }).side = DoubleSide;
    }
    return material;
  };

  const muzzleFlashTextures = [
    makeDataTexture(generateMuzzleFlashTexture({ seed: 0xabc001 })),
    makeDataTexture(generateMuzzleFlashTexture({ seed: 0xabc002 })),
    makeDataTexture(generateMuzzleFlashTexture({ seed: 0xabc003 })),
    makeDataTexture(generateMuzzleFlashTexture({ seed: 0xabc004 }))
  ];
  const impactTextures = [
    makeDataTexture(generateImpactTexture({ seed: 0x110001 })),
    makeDataTexture(generateImpactTexture({ seed: 0x110002 }))
  ];
  const decalTextures = {
    bullet: [
      makeDataTexture(generateDecalTexture('bullet', { seed: 0x220001 })),
      makeDataTexture(generateDecalTexture('bullet', { seed: 0x220002 }))
    ],
    scorch: [
      makeDataTexture(generateDecalTexture('scorch', { seed: 0x230001 })),
      makeDataTexture(generateDecalTexture('scorch', { seed: 0x230002 }))
    ],
    dust: [
      makeDataTexture(generateDecalTexture('dust', { seed: 0x240001 })),
      makeDataTexture(generateDecalTexture('dust', { seed: 0x240002 }))
    ],
    energy: [
      makeDataTexture(generateDecalTexture('energy', { seed: 0x250001 })),
      makeDataTexture(generateDecalTexture('energy', { seed: 0x250002 }))
    ]
  };

  const makeVfxMaterial = (color: number, map?: unknown) => {
    const BasicCtor = (three as unknown as { MeshBasicMaterial?: new (params: { color: number }) => unknown })
      .MeshBasicMaterial;
    const material = BasicCtor ? new BasicCtor({ color }) : new three.MeshToonMaterial({ color, gradientMap: toonRamp });
    (material as unknown as { map?: unknown }).map = map;
    (material as unknown as { transparent?: boolean }).transparent = true;
    (material as unknown as { depthWrite?: boolean }).depthWrite = false;
    (material as unknown as { depthTest?: boolean }).depthTest = true;
    (material as unknown as { opacity?: number }).opacity = 1;
    const blending = (three as unknown as { AdditiveBlending?: unknown }).AdditiveBlending;
    if (blending !== undefined) {
      (material as unknown as { blending?: unknown }).blending = blending;
    }
    const DoubleSide = (three as unknown as { DoubleSide?: unknown }).DoubleSide;
    if (DoubleSide !== undefined) {
      (material as unknown as { side?: unknown }).side = DoubleSide;
    }
    return material;
  };

  const muzzleFlashMaterials = muzzleFlashTextures.map((texture) => makeVfxMaterial(0xffffff, texture));
  const impactMaterialsBySurface = {
    stone: impactTextures.map((texture) => makeVfxMaterial(0xffffff, texture)),
    metal: impactTextures.map((texture) => makeVfxMaterial(0xffd27d, texture)),
    dirt: impactTextures.map((texture) => makeVfxMaterial(0xd2a776, texture)),
    energy: impactTextures.map((texture) => makeVfxMaterial(0x6bd6ff, texture))
  };
  const decalMaterialsByKind = {
    bullet: decalTextures.bullet.map((texture) => makeDecalMaterial(0xffffff, texture)),
    scorch: decalTextures.scorch.map((texture) => makeDecalMaterial(0xffffff, texture)),
    dust: decalTextures.dust.map((texture) => makeDecalMaterial(0xffffff, texture)),
    energy: decalTextures.energy.map((texture) => makeDecalMaterial(0xffffff, texture))
  };

  const muzzleFlashGeometry = new three.PlaneGeometry(1, 1);
  const impactGeometry = new three.PlaneGeometry(1, 1);
  const decalGeometry = new three.PlaneGeometry(1, 1);

  let weaponViewmodelRoot: Object3DLike | null = null;
  let weaponViewmodelParent: Object3DLike | null = null;
  let weaponViewmodelToken = 0;
  const viewmodelMount = three.Object3D ? new three.Object3D() : null;
  let baseFov: number = DEFAULTS.fov;
  let weaponMuzzleLocal: { x: number; y: number; z: number } | null = null;
  const muzzleScratch = three.Vector3 ? new three.Vector3() : null;
  const getViewmodelMuzzle = () =>
    weaponViewmodelRoot && weaponMuzzleLocal && muzzleScratch
      ? viewmodelPointToWorld(camera, weaponViewmodelRoot, weaponMuzzleLocal, muzzleScratch)
      : null;
  const createFallbackViewmodel = () => {
    const geometry = new three.BoxGeometry(0.32, 0.18, 0.8);
    const material = new three.MeshToonMaterial({ color: 0x2f2f2f, gradientMap: toonRamp });
    const mesh = new three.Mesh(geometry, material);
    mesh.visible = false;
    mesh.position.set(0.4, -0.34, -0.85);
    mesh.rotation.y = Math.PI;
    return mesh as unknown as Object3DLike;
  };
  // Every viewmodel load creates its own geometry, materials and textures; only the toon ramp is shared.
  const disposeViewmodel = (root: Object3DLike | null) => {
    root?.traverse?.((node) => {
      const { geometry, material } = node as { geometry?: Disposable; material?: Disposable | Disposable[] };
      geometry?.dispose?.();
      for (const entry of [material ?? []].flat()) {
        for (const value of Object.values(entry)) {
          if ((value as { isTexture?: boolean } | null)?.isTexture && value !== toonRamp) {
            (value as Disposable).dispose?.();
          }
        }
        entry.dispose?.();
      }
    });
  };
  const setWeaponViewmodel = (weaponId?: string) => {
    if (!loadEnvironment) {
      return;
    }
    const token = weaponViewmodelToken + 1;
    weaponViewmodelToken = token;
    void Promise.resolve(loadWeaponViewmodel({ scene, camera, weaponId, attach: false })).then((root) => {
      if (token !== weaponViewmodelToken) {
        disposeViewmodel(root);
        return;
      }
      const nextRoot = root ?? createFallbackViewmodel();
      if (weaponViewmodelRoot && weaponViewmodelParent?.remove) {
        weaponViewmodelParent.remove(weaponViewmodelRoot);
      }
      disposeViewmodel(weaponViewmodelRoot);
      weaponViewmodelParent = attachWeaponViewmodel(scene, camera, nextRoot, viewmodelMount);
      weaponViewmodelRoot = nextRoot;
      weaponMuzzleLocal = root && muzzleScratch ? findMuzzleLocal(root, muzzleScratch) : null;
      refreshViewmodelOutline();
    });
  };

  refreshViewmodelOutline();

  if (loadEnvironment) {
    setWeaponViewmodel(WEAPON_DEFS[0]?.id);
  }

  const state: AppState = {
    dimensions,
    rotationSpeed: DEFAULTS.rotationSpeed,
    cubeRotation: 0,
    scene,
    camera,
    renderer,
    cube
  };

  let beforeRenderHook: ((deltaSeconds: number, nowMs: number) => void) | null = null;
  let beforePoseHook: (() => void) | null = null;
  const setBeforePose = (hook: (() => void) | null) => {
    beforePoseHook = hook;
  };
  const setBeforeRender = (hook: ((deltaSeconds: number, nowMs: number) => void) | null) => {
    beforeRenderHook = hook;
  };

  let viewOverride: ViewOverride | null = null;
  const setViewOverride = (view: ViewOverride | null) => {
    viewOverride = view;
    if (!view) {
      for (const decal of decals) {
        decal.hiddenFromOverride = false;
      }
    }
  };

  const setLiveFxVisible = (visible: boolean) => {
    for (const pool of [projectiles, tracers, muzzleFlashes, impacts]) {
      for (const vfx of pool) {
        vfx.mesh.visible = visible;
      }
    }
    for (const decal of decals) {
      if (decal.hiddenFromOverride) {
        decal.mesh.visible = visible;
      }
    }
  };

  let outlinesEnabled = true;
  const setOutlinesEnabled = (enabled: boolean) => {
    outlinesEnabled = enabled;
  };

  const drawScene = () => {
    if (composer && outlinesEnabled) {
      composer.render();
    } else if (composer && three.LinearSRGBColorSpace) {
      // The composer shows linear colours as they are. Match it, so that only the outlines go.
      renderer.outputColorSpace = three.LinearSRGBColorSpace;
      renderer.render(scene, camera);
      renderer.outputColorSpace = three.SRGBColorSpace;
    } else {
      renderer.render(scene, camera);
    }
  };

  const drawOverrideView = (view: ViewOverride) => {
    const { x, y, z } = camera.position;
    const { x: rotX, y: rotY, z: rotZ } = camera.rotation;
    const fov = camera.fov;
    const viewmodelVisible = weaponViewmodelRoot?.visible;
    const hiddenVisible = view.hidden.map((object) => object.visible);
    camera.position.set(view.position.x, view.position.y, view.position.z);
    camera.rotation.x = -view.pitch;
    camera.rotation.y = -view.yaw;
    camera.rotation.z = 0;
    camera.fov = view.fov;
    camera.updateProjectionMatrix();
    if (weaponViewmodelRoot) {
      weaponViewmodelRoot.visible = false;
    }
    for (const object of view.hidden) {
      object.visible = false;
    }
    setLiveFxVisible(false);
    if (viewmodelOutlinePass) {
      viewmodelOutlinePass.selectedObjects = view.viewmodel ? [view.viewmodel] : [];
    }
    try {
      drawScene();
    } finally {
      camera.position.set(x, y, z);
      camera.rotation.x = rotX;
      camera.rotation.y = rotY;
      camera.rotation.z = rotZ;
      camera.fov = fov;
      camera.updateProjectionMatrix();
      if (weaponViewmodelRoot) {
        weaponViewmodelRoot.visible = viewmodelVisible;
      }
      view.hidden.forEach((object, index) => {
        object.visible = hiddenVisible[index];
      });
      setLiveFxVisible(true);
      refreshViewmodelOutline();
    }
  };

  const snapshotBuffer = new SnapshotBuffer(DEFAULTS.snapshotRate);
  const prediction = new ClientPrediction();
  prediction.setTickRate(DEFAULTS.tickRate);
  const viewSmoother = new ViewSmoother();
  let worldColliders: AabbCollider[] = [];
  let mapHandle: LoadedRetroUrbanMap | null = null;
  let cloudLayer: ProceduralCloudLayer | null = null;
  let mapLoadToken = 0;
  let activeMapSeed = parseMapSeed(import.meta.env?.[MAP_SEED_FLAG]);
  const proceduralFlag = import.meta.env?.[PROCEDURAL_MAP_FLAG];
  const proceduralEnabled = parseBooleanFlag(proceduralFlag, true);
  const proceduralCloudsEnabled = parseBooleanFlag(import.meta.env?.[PROCEDURAL_CLOUDS_FLAG], true);

  const setWorldColliders = (colliders: readonly AabbCollider[]) => {
    worldColliders = Array.isArray(colliders) ? [...colliders] : [];
    prediction.setColliders(worldColliders);
  };

  const resetCloudLayer = (seed: number, procedural: boolean) => {
    cloudLayer?.dispose();
    cloudLayer = null;
    if (!loadEnvironment || !procedural || !proceduralCloudsEnabled) {
      return;
    }
    cloudLayer =
      createProceduralCloudLayer({
        three,
        scene,
        seed,
        arenaHalfSize: SIM_CONFIG.arenaHalfSize
      }) ?? null;
  };

  const loadMap = async (seed: number, procedural: boolean) => {
    if (!loadEnvironment) {
      return;
    }
    const token = ++mapLoadToken;
    const next = await loadRetroUrbanMap(scene, {
      seed,
      procedural,
      arenaHalfSize: SIM_CONFIG.arenaHalfSize,
      tickRate: DEFAULTS.tickRate,
      onColliders: (colliders) => {
        if (token === mapLoadToken) {
          setWorldColliders(colliders);
        }
      }
    });
    if (token !== mapLoadToken) {
      next?.dispose();
      return;
    }
    if (!next) {
      setWorldColliders([]);
      return;
    }
    mapHandle?.dispose();
    mapHandle = next;
    setWorldColliders(next.colliders);
    resetCloudLayer(seed, procedural);
  };

  const setMapSeed = (seed: number) => {
    const safeSeed = Number.isFinite(seed) ? Math.floor(seed) >>> 0 : 0;
    // A map with missing models is loaded again when the next session starts.
    if (mapHandle && safeSeed === activeMapSeed && !(mapHandle.failed > 0)) {
      return;
    }
    activeMapSeed = safeSeed;
    void loadMap(safeSeed, proceduralEnabled);
  };

  if (loadEnvironment) {
    void loadMap(activeMapSeed, proceduralEnabled);
  }

  let lastRenderTick: number | null = null;
  let lastPlayerPose = {
    posX: cube.position.x,
    posY: cube.position.z,
    posZ: cube.position.y - 0.5,
    velX: 0,
    velY: 0,
    velZ: 0,
    crouched: false,
    eyeHeight: DEFAULTS.cameraHeight
  };
  let cameraEyeHeight = DEFAULTS.cameraHeight;
  let lastSnapshotHealth = 100;
  const resolvePoseEyeHeight = (crouched: boolean) => (crouched ? CROUCH_CAMERA_HEIGHT : DEFAULTS.cameraHeight);
  const resolvePlayerPose = (nowMs: number) => {
    const timeline = snapshotBuffer.sampleWithRenderTick(nowMs);
    if (timeline) {
      lastRenderTick = timeline.renderTick;
    }
    if (prediction.isActive()) {
      const predicted = prediction.getState();
      const crouched = Boolean(predicted.crouched);
      const eyeHeight = Number.isFinite(predicted.eyeHeight) ? predicted.eyeHeight : resolvePoseEyeHeight(crouched);
      const view = viewSmoother.sample(nowMs) ?? predicted;
      return {
        posX: view.x,
        posY: view.y,
        posZ: view.z,
        velX: predicted.velX,
        velY: predicted.velY,
        velZ: predicted.velZ,
        crouched,
        eyeHeight
      };
    }
    const snapshot = timeline?.snapshot ?? null;
    if (snapshot) {
      const crouched = (snapshot.playerFlags & PLAYER_FLAG_CROUCHED) !== 0;
      return {
        posX: snapshot.posX,
        posY: snapshot.posY,
        posZ: snapshot.posZ,
        velX: snapshot.velX,
        velY: snapshot.velY,
        velZ: snapshot.velZ,
        crouched,
        eyeHeight: resolvePoseEyeHeight(crouched)
      };
    }
    const fallbackX = Number.isFinite(cube.position.x) ? cube.position.x : 0;
    const fallbackY = Number.isFinite(cube.position.z) ? cube.position.z : 0;
    const fallbackZ = Number.isFinite(cube.position.y) ? cube.position.y - 0.5 : 0;
    return {
      posX: fallbackX,
      posY: fallbackY,
      posZ: fallbackZ,
      velX: 0,
      velY: 0,
      velZ: 0,
      crouched: false,
      eyeHeight: DEFAULTS.cameraHeight
    };
  };
  let lookYaw = 0;
  let lookPitch = 0;
  let lookSensitivity = DEFAULTS.lookSensitivity;
  if (Number.isFinite(initialLookSensitivity) && initialLookSensitivity > 0) {
    lookSensitivity = initialLookSensitivity;
  }

  const clampWeaponSlot = (slot: number) => {
    const maxSlot = Math.max(0, WEAPON_DEFS.length - 1);
    if (!Number.isFinite(slot)) {
      return 0;
    }
    return Math.min(maxSlot, Math.max(0, Math.floor(slot)));
  };

  const normalizeDirection = (dir: { x: number; y: number; z: number }) => {
    const x = Number.isFinite(dir.x) ? dir.x : 0;
    const y = Number.isFinite(dir.y) ? dir.y : 0;
    const z = Number.isFinite(dir.z) ? dir.z : -1;
    const len = Math.hypot(x, y, z);
    if (!Number.isFinite(len) || len <= 1e-6) {
      return { x: 0, y: 0, z: -1 };
    }
    return { x: x / len, y: y / len, z: z / len };
  };

  const directionToAngles = (dir: { x: number; y: number; z: number }) => {
    const safe = normalizeDirection(dir);
    const yaw = Math.atan2(safe.x, -safe.z);
    const pitch = Math.asin(Math.max(-1, Math.min(1, safe.y)));
    return { yaw, pitch };
  };

  /** Points the object's -Z axis along dir, then rolls it about that axis. */
  const orientAlong = (object: Object3DLike, dir: { x: number; y: number; z: number }, roll = 0) => {
    const angles = directionToAngles(dir);
    object.rotation.order = 'YXZ';
    object.rotation.y = -angles.yaw;
    object.rotation.x = angles.pitch;
    object.rotation.z = roll;
  };

  const removeProjectile = (projectile: ProjectileVfx) => {
    scene.remove?.(projectile.mesh);
    if (projectile.id !== undefined) {
      projectileIndex.delete(projectile.id);
    }
  };

  const spawnProjectileWithVelocity = (
    origin: { x: number; y: number; z: number },
    velocity: { x: number; y: number; z: number },
    ttl: number,
    projectileId?: number
  ) => {
    if (
      !Number.isFinite(origin.x) ||
      !Number.isFinite(origin.y) ||
      !Number.isFinite(origin.z) ||
      !Number.isFinite(velocity.x) ||
      !Number.isFinite(velocity.y) ||
      !Number.isFinite(velocity.z)
    ) {
      return;
    }
    if (projectileId !== undefined && (!Number.isFinite(projectileId) || projectileId < 0)) {
      return;
    }
    const safeTtl = Number.isFinite(ttl) && ttl > 0 ? ttl : DEFAULTS.projectileTtl;
    if (projectileId !== undefined) {
      const existing = projectileIndex.get(projectileId);
      if (existing) {
        removeProjectile(existing);
      }
    }
    const mesh = new three.Mesh(projectileGeometry, projectileMaterial);
    mesh.position.set(origin.x, origin.y, origin.z);
    scene.add(mesh);
    const projectile: ProjectileVfx = {
      id: projectileId,
      mesh,
      velocity: { x: velocity.x, y: velocity.y, z: velocity.z },
      ttl: safeTtl
    };
    projectiles.push(projectile);
    if (projectileId !== undefined) {
      projectileIndex.set(projectileId, projectile);
    }
  };

  const spawnTracer = (
    origin: { x: number; y: number; z: number },
    dir: { x: number; y: number; z: number },
    length: number
  ) => {
    const safeLength = Number.isFinite(length) && length > 0 ? length : DEFAULTS.tracerLength;
    const needsAdd = freeTracers.length > 0 || tracers.length < DEFAULTS.maxTracers;
    const tracer =
      freeTracers.pop() ??
      (tracers.length < DEFAULTS.maxTracers
        ? { mesh: new three.Mesh(tracerGeometry, tracerMaterial), ttl: 0 }
        : tracers.shift()!);
    const mesh = tracer.mesh;
    if (needsAdd) {
      scene.add(mesh);
    }
    orientAlong(mesh, dir);
    mesh.scale.set(1, 1, safeLength);
    mesh.position.set(
      origin.x + dir.x * safeLength * 0.5,
      origin.y + dir.y * safeLength * 0.5,
      origin.z + dir.z * safeLength * 0.5
    );
    tracer.ttl = DEFAULTS.tracerTtl;
    tracers.push(tracer);
  };

  const resolveSurfaceKey = (surfaceType: number): keyof typeof impactMaterialsBySurface => {
    switch (surfaceType) {
      case 1:
        return 'metal';
      case 2:
        return 'dirt';
      case 3:
        return 'energy';
      case 0:
      default:
        return 'stone';
    }
  };

  const resolveDecalKind = (surfaceType: number): keyof typeof decalMaterialsByKind => {
    switch (surfaceType) {
      case 2:
        return 'dust';
      case 3:
        return 'energy';
      case 0:
      case 1:
      default:
        return 'bullet';
    }
  };

  const spawnMuzzleFlashVfx = (payload: {
    position: { x: number; y: number; z: number };
    dir: { x: number; y: number; z: number };
    seed: number;
    size?: number;
    ttl?: number;
    /** Keeps the flash on the first-person gun while the player moves and turns. */
    followViewmodel?: boolean;
  }) => {
    const position = payload.position;
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) {
      return;
    }
    const safeDir = normalizeDirection(payload.dir);
    const seed = Number.isFinite(payload.seed) ? (payload.seed >>> 0) : 0;
    const rand = createRandom(seed);
    const size = Number.isFinite(payload.size) && payload.size > 0 ? (payload.size as number) : DEFAULTS.muzzleFlashSize;
    const ttl = Number.isFinite(payload.ttl) && payload.ttl > 0 ? (payload.ttl as number) : DEFAULTS.muzzleFlashTtl;
    const materialIndex = Math.floor(rand() * muzzleFlashMaterials.length) % muzzleFlashMaterials.length;
    const needsAdd = freeMuzzleFlashes.length > 0 || muzzleFlashes.length < DEFAULTS.maxMuzzleFlashes;
    const vfx =
      freeMuzzleFlashes.pop() ??
      (muzzleFlashes.length < DEFAULTS.maxMuzzleFlashes
        ? { mesh: new three.Mesh(muzzleFlashGeometry, muzzleFlashMaterials[materialIndex] as unknown as never), ttl: 0, seed }
        : muzzleFlashes.shift()!);
    const mesh = vfx.mesh;
    (mesh as unknown as { material?: unknown }).material = muzzleFlashMaterials[materialIndex] as unknown;
    if (mesh.scale) {
      const jitter = 0.85 + rand() * 0.3;
      mesh.scale.set(size * jitter, size * jitter, 1);
    }
    orientAlong(mesh, { x: -safeDir.x, y: -safeDir.y, z: -safeDir.z }, rand() * Math.PI * 2);
    const forwardOffset = 0.05 + 0.05 * rand();
    mesh.position.set(position.x + safeDir.x * forwardOffset, position.y + safeDir.y * forwardOffset, position.z + safeDir.z * forwardOffset);
    if (needsAdd) {
      scene.add(mesh);
    }
    vfx.ttl = ttl;
    vfx.seed = seed;
    vfx.followOffset = payload.followViewmodel
      ? { x: safeDir.x * forwardOffset, y: safeDir.y * forwardOffset, z: safeDir.z * forwardOffset }
      : null;
    muzzleFlashes.push(vfx);
  };

  const spawnImpactVfx = (payload: {
    position: { x: number; y: number; z: number };
    normal: { x: number; y: number; z: number };
    surfaceType: number;
    seed: number;
    size?: number;
    ttl?: number;
  }) => {
    const position = payload.position;
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) {
      return;
    }
    const safeNormal = normalizeDirection(payload.normal);
    const surfaceKey = resolveSurfaceKey(payload.surfaceType);
    const materials = impactMaterialsBySurface[surfaceKey];
    const seed = Number.isFinite(payload.seed) ? (payload.seed >>> 0) : 0;
    const rand = createRandom(seed);
    const size = Number.isFinite(payload.size) && payload.size > 0 ? (payload.size as number) : DEFAULTS.impactSize;
    const ttl = Number.isFinite(payload.ttl) && payload.ttl > 0 ? (payload.ttl as number) : DEFAULTS.impactTtl;
    const materialIndex = Math.floor(rand() * materials.length) % materials.length;
    const needsAdd = freeImpacts.length > 0 || impacts.length < DEFAULTS.maxImpacts;
    const vfx =
      freeImpacts.pop() ??
      (impacts.length < DEFAULTS.maxImpacts
        ? { mesh: new three.Mesh(impactGeometry, materials[materialIndex] as unknown as never), ttl: 0, seed }
        : impacts.shift()!);
    const mesh = vfx.mesh;
    (mesh as unknown as { material?: unknown }).material = materials[materialIndex] as unknown;
    if (mesh.scale) {
      const jitter = 0.8 + rand() * 0.4;
      mesh.scale.set(size * jitter, size * jitter, 1);
    }
    orientAlong(mesh, { x: -safeNormal.x, y: -safeNormal.y, z: -safeNormal.z }, rand() * Math.PI * 2);
    const offset = 0.006;
    mesh.position.set(
      position.x + safeNormal.x * offset,
      position.y + safeNormal.y * offset,
      position.z + safeNormal.z * offset
    );
    if (needsAdd) {
      scene.add(mesh);
    }
    vfx.ttl = ttl;
    vfx.seed = seed;
    impacts.push(vfx);
  };

  const spawnDecalVfx = (payload: {
    position: { x: number; y: number; z: number };
    normal: { x: number; y: number; z: number };
    surfaceType: number;
    seed: number;
    size?: number;
    ttl?: number;
  }) => {
    const position = payload.position;
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) {
      return;
    }
    const safeNormal = normalizeDirection(payload.normal);
    const kind = resolveDecalKind(payload.surfaceType);
    const materials = decalMaterialsByKind[kind];
    const seed = Number.isFinite(payload.seed) ? (payload.seed >>> 0) : 0;
    const rand = createRandom(seed ^ hashString(kind));
    const size = Number.isFinite(payload.size) && payload.size > 0 ? (payload.size as number) : DEFAULTS.decalSize;
    const ttl =
      Number.isFinite(payload.ttl) && payload.ttl > 0
        ? (payload.ttl as number)
        : lerp(DEFAULTS.decalTtlMin, DEFAULTS.decalTtlMax, rand());
    const materialIndex = Math.floor(rand() * materials.length) % materials.length;
    const needsAdd = freeDecals.length > 0 || decals.length < DEFAULTS.maxDecals;
    const vfx =
      freeDecals.pop() ??
      (decals.length < DEFAULTS.maxDecals
        ? { mesh: new three.Mesh(decalGeometry, materials[materialIndex] as unknown as never), ttl: 0, seed }
        : decals.shift()!);
    const mesh = vfx.mesh;
    (mesh as unknown as { material?: unknown }).material = materials[materialIndex] as unknown;
    if (mesh.scale) {
      const jitter = 0.9 + rand() * 0.25;
      mesh.scale.set(size * jitter, size * jitter, 1);
    }
    orientAlong(mesh, { x: -safeNormal.x, y: -safeNormal.y, z: -safeNormal.z }, rand() * Math.PI * 2);
    const offset = 0.004;
    mesh.position.set(
      position.x + safeNormal.x * offset,
      position.y + safeNormal.y * offset,
      position.z + safeNormal.z * offset
    );
    if (needsAdd) {
      scene.add(mesh);
    }
    vfx.ttl = ttl;
    vfx.seed = seed;
    vfx.hiddenFromOverride = viewOverride !== null;
    decals.push(vfx);
  };

  const getFxPoolStats = () => ({
    tracers: { active: tracers.length, free: freeTracers.length, max: DEFAULTS.maxTracers },
    muzzleFlashes: { active: muzzleFlashes.length, free: freeMuzzleFlashes.length, max: DEFAULTS.maxMuzzleFlashes },
    impacts: { active: impacts.length, free: freeImpacts.length, max: DEFAULTS.maxImpacts },
    decals: { active: decals.length, free: freeDecals.length, max: DEFAULTS.maxDecals }
  });

  const ingestSnapshot = (snapshot: NetworkSnapshot, nowMs: number) => {
    snapshotBuffer.push(snapshot, nowMs);
    if (Number.isFinite(snapshot.health)) {
      lastSnapshotHealth = snapshot.health;
    }
    const error = prediction.reconcile(snapshot);
    viewSmoother.correct(prediction.getState());
    return error;
  };

  const setSnapshotRate = (snapshotRate: number) => {
    snapshotBuffer.setSnapshotRate(snapshotRate);
  };

  const recordInput = (cmd: InputCmd, nowMs = performance.now()) => {
    prediction.recordInput(cmd);
    if (prediction.isActive()) {
      viewSmoother.step(prediction.getState(), nowMs);
    }
  };

  const recordWeaponFired = (slot: number, cooldownSeconds: number) => {
    if (!Number.isFinite(cooldownSeconds) || cooldownSeconds <= 0) {
      return;
    }
    const safeSlot = clampWeaponSlot(slot);
    const current = fireCooldowns.get(safeSlot) ?? 0;
    fireCooldowns.set(safeSlot, Math.max(current, cooldownSeconds));
  };

  const getWeaponCooldown = (slot: number) => fireCooldowns.get(clampWeaponSlot(slot)) ?? 0;
  const getAbilityCooldowns = () => prediction.getAbilityCooldowns();
  const getGrappleAnchor = () => prediction.getGrappleAnchor();

  const spawnProjectileVfx = (payload: {
    origin: { x: number; y: number; z: number };
    velocity: { x: number; y: number; z: number };
    ttl?: number;
    projectileId?: number;
  }) => {
    spawnProjectileWithVelocity(
      payload.origin,
      payload.velocity,
      payload.ttl ?? DEFAULTS.projectileTtl,
      payload.projectileId
    );
  };

  const removeProjectileVfx = (projectileId: number) => {
    if (!Number.isFinite(projectileId) || projectileId < 0) {
      return;
    }
    const projectile = projectileIndex.get(projectileId);
    if (!projectile) {
      return;
    }
    removeProjectile(projectile);
    projectiles.splice(projectiles.indexOf(projectile), 1);
  };

  const setResetTick = (tick: number) => prediction.setResetTick(tick);
  const resetRound = () => {
    for (const projectile of projectiles.splice(0)) {
      removeProjectile(projectile);
    }
    fireCooldowns.clear();
  };

  const spawnTracerVfx = (payload: {
    origin: { x: number; y: number; z: number };
    dir: { x: number; y: number; z: number };
    length?: number;
  }) => {
    if (
      !Number.isFinite(payload.origin.x) ||
      !Number.isFinite(payload.origin.y) ||
      !Number.isFinite(payload.origin.z)
    ) {
      return;
    }
    const safeDir = {
      x: Number.isFinite(payload.dir.x) ? payload.dir.x : 0,
      y: Number.isFinite(payload.dir.y) ? payload.dir.y : 0,
      z: Number.isFinite(payload.dir.z) ? payload.dir.z : -1
    };
    spawnTracer(payload.origin, safeDir, payload.length ?? DEFAULTS.tracerLength);
  };


  const startSession = () => {
    prediction.startSession();
    viewSmoother.reset();
    // A restarted server counts ticks from zero, which the old buffer would reject as stale.
    snapshotBuffer.clear();
    lastRenderTick = null;
    lastSnapshotHealth = 100;
  };

  const setTickRate = (tickRate: number) => {
    prediction.setTickRate(tickRate);
    viewSmoother.setTickRate(tickRate);
  };

  const setPredictionSim = (sim: PredictionSim) => {
    prediction.setSim(sim);
    if (worldColliders.length > 0) {
      prediction.setColliders(worldColliders);
    }
  };

  const wrapAngle = (value: number) => {
    if (!Number.isFinite(value)) {
      return 0;
    }
    const twoPi = Math.PI * 2;
    let wrapped = (value + Math.PI) % twoPi;
    if (wrapped < 0) {
      wrapped += twoPi;
    }
    return wrapped - Math.PI;
  };

  const applyLookDelta = (deltaX: number, deltaY: number) => {
    const safeX = Number.isFinite(deltaX) ? deltaX : 0;
    const safeY = Number.isFinite(deltaY) ? deltaY : 0;
    lookYaw = wrapAngle(lookYaw + safeX * lookSensitivity);
    lookPitch += safeY * lookSensitivity;
    lookPitch = Math.max(-DEFAULTS.maxPitch, Math.min(DEFAULTS.maxPitch, lookPitch));
    camera.rotation.y = -lookYaw;
    camera.rotation.x = -lookPitch;
  };

  const getLookAngles = () => ({
    yaw: lookYaw,
    pitch: lookPitch
  });

  const getPlayerPose = () => ({ ...lastPlayerPose });

  const getSurfaceHeight = (position: { x: number; y: number; z: number }) =>
    resolveSurfaceHeight(worldColliders, position.x, position.z, position.y);

  const updateFollowingMuzzleFlashes = () => {
    if (!muzzleFlashes.some((vfx) => vfx.followOffset)) {
      return;
    }
    const muzzle = getViewmodelMuzzle();
    for (const { mesh, followOffset } of muzzle ? muzzleFlashes : []) {
      if (followOffset) {
        mesh.position.set(muzzle!.x + followOffset.x, muzzle!.y + followOffset.y, muzzle!.z + followOffset.z);
      }
    }
  };
  const getRenderTick = () => lastRenderTick;

  const setLookSensitivity = (value: number) => {
    if (Number.isFinite(value) && value > 0) {
      lookSensitivity = value;
    }
  };

  /** Field of view before aiming zooms in. */
  const setBaseFov = (fov: number) => {
    baseFov = fov;
    camera.fov = fov;
    camera.updateProjectionMatrix();
  };

  const renderFrame = (deltaSeconds: number, nowMs?: number) => {
    const now = nowMs ?? performance.now();
    const safeDelta = Math.max(0, deltaSeconds);
    beforePoseHook?.();
    if (safeDelta > 0) {
      for (const [slot, cooldown] of fireCooldowns.entries()) {
        if (cooldown <= 0) {
          continue;
        }
        const next = Math.max(0, cooldown - safeDelta);
        fireCooldowns.set(slot, next);
      }
    }
    if (projectiles.length > 0 && safeDelta > 0) {
      for (let i = projectiles.length - 1; i >= 0; i -= 1) {
        const projectile = projectiles[i];
        projectile.ttl -= safeDelta;
        if (projectile.ttl <= 0) {
          removeProjectile(projectile);
          projectiles.splice(i, 1);
          continue;
        }
        projectile.mesh.position.set(
          projectile.mesh.position.x + projectile.velocity.x * safeDelta,
          projectile.mesh.position.y + projectile.velocity.y * safeDelta,
          projectile.mesh.position.z + projectile.velocity.z * safeDelta
        );
      }
    }
    if (tracers.length > 0 && safeDelta > 0) {
      for (let i = tracers.length - 1; i >= 0; i -= 1) {
        const tracer = tracers[i];
        tracer.ttl -= safeDelta;
        if (tracer.ttl <= 0) {
          scene.remove?.(tracer.mesh);
          freeTracers.push(tracer);
          tracers.splice(i, 1);
        }
      }
    }
    if (muzzleFlashes.length > 0 && safeDelta > 0) {
      for (let i = muzzleFlashes.length - 1; i >= 0; i -= 1) {
        const vfx = muzzleFlashes[i];
        vfx.ttl -= safeDelta;
        if (vfx.ttl <= 0) {
          scene.remove?.(vfx.mesh);
          freeMuzzleFlashes.push(vfx);
          muzzleFlashes.splice(i, 1);
        }
      }
    }
    if (impacts.length > 0 && safeDelta > 0) {
      for (let i = impacts.length - 1; i >= 0; i -= 1) {
        const vfx = impacts[i];
        vfx.ttl -= safeDelta;
        if (vfx.ttl <= 0) {
          scene.remove?.(vfx.mesh);
          freeImpacts.push(vfx);
          impacts.splice(i, 1);
        }
      }
    }
    if (decals.length > 0 && safeDelta > 0) {
      for (let i = decals.length - 1; i >= 0; i -= 1) {
        const vfx = decals[i];
        vfx.ttl -= safeDelta;
        if (vfx.ttl <= 0) {
          scene.remove?.(vfx.mesh);
          freeDecals.push(vfx);
          decals.splice(i, 1);
        }
      }
    }
    state.cubeRotation += safeDelta * state.rotationSpeed;
    cube.rotation.x = state.cubeRotation;
    cube.rotation.y = state.cubeRotation * 0.8;
    const pose = resolvePlayerPose(now);
    lastPlayerPose = pose;
    const height = pose.posZ ?? 0;
    cube.position.set(pose.posX, 0.5 + height, pose.posY);
    const targetEyeHeight =
      Number.isFinite(pose.eyeHeight) ? pose.eyeHeight : resolvePoseEyeHeight(Boolean(pose.crouched));
    if (safeDelta > 0) {
      const blend = 1 - Math.exp(-CROUCH_CAMERA_BLEND_SPEED * safeDelta);
      cameraEyeHeight += (targetEyeHeight - cameraEyeHeight) * blend;
    } else {
      cameraEyeHeight = targetEyeHeight;
    }
    const isDead = Number.isFinite(lastSnapshotHealth) && lastSnapshotHealth <= DEAD_HEALTH_EPSILON;
    const deadBlend = isDead ? 1 : 0;
    camera.position.set(pose.posX, cameraEyeHeight + height - DEAD_CAMERA_DROP_METERS * deadBlend, pose.posY);
    camera.rotation.y = -lookYaw;
    camera.rotation.x = Math.max(-DEFAULTS.maxPitch, -lookPitch - DEAD_CAMERA_FALL_PITCH * deadBlend);
    camera.rotation.z = -DEAD_CAMERA_FALL_ROLL * deadBlend;
    beforeRenderHook?.(safeDelta, now);
    const viewmodelScale = resolveViewmodelScale(camera.fov ?? baseFov, baseFov);
    viewmodelMount?.scale?.set(viewmodelScale, viewmodelScale, 1);
    updateFollowingMuzzleFlashes();
    cloudLayer?.update(safeDelta, {
      x: camera.position.x,
      y: camera.position.y,
      z: camera.position.z
    });
    refreshOutlineFlash(now);
    if (viewOverride) {
      drawOverrideView(viewOverride);
    } else {
      drawScene();
    }
  };

  const resize = (nextWidth: number, nextHeight: number, nextDpr: number) => {
    state.dimensions = { width: nextWidth, height: nextHeight, dpr: nextDpr };
    camera.aspect = nextWidth / nextHeight;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(nextDpr);
    renderer.setSize(nextWidth, nextHeight);
    // The composer resizes its passes itself, in device pixels.
    composer?.setPixelRatio?.(nextDpr);
    composer?.setSize?.(nextWidth, nextHeight);
  };

  const dispose = () => {
    mapLoadToken += 1;
    cloudLayer?.dispose();
    cloudLayer = null;
    mapHandle?.dispose();
    mapHandle = null;
    if (weaponViewmodelRoot && weaponViewmodelParent?.remove) {
      weaponViewmodelParent.remove(weaponViewmodelRoot);
    }
    weaponViewmodelToken += 1;
    disposeViewmodel(weaponViewmodelRoot);
    renderer.dispose?.();
  };

  return {
    state,
    renderFrame,
    resize,
    setBeforePose,
    setBeforeRender,
    setViewOverride,
    getPlayerPose,
    getSurfaceHeight,
    getViewmodelMuzzle,
    ingestSnapshot,
    setSnapshotRate,
    recordInput,
    recordWeaponFired,
    spawnProjectileVfx,
    removeProjectileVfx,
    setResetTick,
    resetRound,
    spawnTracerVfx,
    spawnMuzzleFlashVfx,
    spawnImpactVfx,
    spawnDecalVfx,
    getFxPoolStats,
    getWeaponCooldown,
    getAbilityCooldowns,
    getGrappleAnchor,
    getRenderTick,
    setWeaponViewmodel,
    setMapSeed,
    startSession,
    setTickRate,
    setPredictionSim,
    applyLookDelta,
    getLookAngles,
    setLookSensitivity,
    setBaseFov,
    setOutlinesEnabled,
    setLocalProxyVisible,
    setOutlineTeam,
    triggerOutlineFlash,
    dispose
  };
};
