import type { PredictionSim } from './net/prediction';

export interface Vector3Like {
  x: number;
  y: number;
  z: number;
  set: (x: number, y: number, z: number) => void;
}

export interface EulerLike {
  x: number;
  y: number;
  z: number;
  order?: string;
}

export interface Vector2Like {
  x: number;
  y: number;
  set: (x: number, y: number) => void;
}

export interface Object3DLike {
  position: Vector3Like;
  rotation: EulerLike;
  scale?: Vector3Like;
  visible?: boolean;
  name?: string;
  children?: Object3DLike[];
  traverse?: (callback: (child: Object3DLike) => void) => void;
  add?: (child: Object3DLike) => void;
  remove?: (child: Object3DLike) => void;
}

export interface ColorLike {
  value?: number;
}

export interface SceneLike extends Object3DLike {
  add: (child: Object3DLike) => void;
  remove?: (child: Object3DLike) => void;
  background?: ColorLike | null;
}

export interface CameraLike extends Object3DLike {
  aspect: number;
  fov?: number;
  updateProjectionMatrix: () => void;
}

export interface RendererLike {
  setSize: (width: number, height: number) => void;
  setPixelRatio: (ratio: number) => void;
  render: (scene: SceneLike, camera: CameraLike) => void;
  dispose?: () => void;
  outputColorSpace?: unknown;
  toneMapping?: unknown;
}

export interface GeometryLike {
  readonly type?: string;
}

export interface MaterialLike {
  readonly type?: string;
}

export interface DataTextureLike {
  minFilter?: unknown;
  magFilter?: unknown;
  generateMipmaps?: boolean;
  colorSpace?: unknown;
  needsUpdate?: boolean;
}

export interface EffectComposerLike {
  addPass: (pass: unknown) => void;
  render: () => void;
  setSize?: (width: number, height: number) => void;
  setPixelRatio?: (ratio: number) => void;
}

export interface OutlinePassLike {
  selectedObjects: Object3DLike[];
  edgeStrength?: number;
  edgeThickness?: number;
  edgeGlow?: number;
  pulsePeriod?: number;
  downSampleRatio?: number;
  visibleEdgeColor?: ColorLike;
  hiddenEdgeColor?: ColorLike;
  setSize?: (width: number, height: number) => void;
}

export interface MeshLike extends Object3DLike {
  geometry?: GeometryLike;
  material?: MaterialLike;
}

export interface LightLike extends Object3DLike {
  intensity?: number;
}

export interface ThreeLike {
  Scene: new () => SceneLike;
  PerspectiveCamera: new (fov: number, aspect: number, near: number, far: number) => CameraLike;
  WebGLRenderer: new (options: { canvas: HTMLCanvasElement; antialias: boolean }) => RendererLike;
  Object3D?: new () => Object3DLike;
  Vector3?: new (x?: number, y?: number, z?: number) => Vector3Like;
  Box3?: new () => {
    min: Vector3Like;
    max: Vector3Like;
    setFromObject: (object: Object3DLike) => unknown;
    getSize: (target: Vector3Like) => void;
    getCenter: (target: Vector3Like) => void;
  };
  BoxGeometry: new (width: number, height: number, depth: number) => GeometryLike;
  PlaneGeometry: new (width: number, height: number) => GeometryLike;
  MeshStandardMaterial: new (params: { color: number }) => MaterialLike;
  MeshToonMaterial: new (params: { color: number; gradientMap?: DataTextureLike }) => MaterialLike;
  Mesh: new (geometry: GeometryLike, material: MaterialLike) => MeshLike;
  TextureLoader?: new () => { load: (url: string, onLoad: (texture: DataTextureLike) => void, onProgress?: unknown, onError?: (error: unknown) => void) => void };
  AnimationMixer?: new (root: Object3DLike) => unknown;
  CanvasTexture?: new (canvas: HTMLCanvasElement) => DataTextureLike;
  SpriteMaterial?: new (params: {
    map?: DataTextureLike;
    transparent?: boolean;
    depthTest?: boolean;
    depthWrite?: boolean;
  }) => MaterialLike;
  Sprite?: new (material: MaterialLike) => Object3DLike;
  Color: new (hex: number) => ColorLike;
  DirectionalLight: new (color: number, intensity: number) => LightLike;
  AmbientLight: new (color: number, intensity: number) => LightLike;
  DataTexture: new (data: Uint8Array, width: number, height: number) => DataTextureLike;
  NearestFilter: unknown;
  SRGBColorSpace: unknown;
  NoToneMapping: unknown;
  Vector2?: new (x: number, y: number) => Vector2Like;
  EffectComposer?: new (renderer: RendererLike) => EffectComposerLike;
  RenderPass?: new (scene: SceneLike, camera: CameraLike) => unknown;
  OutputPass?: new () => unknown;
  OutlinePass?: new (resolution: Vector2Like, scene: SceneLike, camera: CameraLike) => OutlinePassLike;
}

export interface AppDimensions {
  width: number;
  height: number;
  dpr: number;
}

export interface AppState {
  dimensions: AppDimensions;
  rotationSpeed: number;
  cubeRotation: number;
  scene: SceneLike;
  camera: CameraLike;
  renderer: RendererLike;
  cube: MeshLike;
}

export interface NetworkSnapshot {
  type: 'StateSnapshot';
  serverTick: number;
  lastProcessedInputSeq: number;
  posX: number;
  posY: number;
  posZ: number;
  velX: number;
  velY: number;
  velZ: number;
  weaponSlot: number;
  ammoInMag: number;
  dashCooldown: number;
  health: number;
  kills: number;
  deaths: number;
  viewYawQ: number;
  viewPitchQ: number;
  playerFlags: number;
  weaponHeatQ: number;
  loadoutBits: number;
  grappleXQ?: number;
  grappleYQ?: number;
  grappleZQ?: number;
  clientId?: string;
}

export interface AbilityCooldowns {
  dash: number;
  shockwave: number;
  shieldCooldown: number;
  shieldTimer: number;
  shieldActive: boolean;
}

/** Draws the scene from somewhere other than the local player. Three axes; pitch is positive looking down. */
export interface ViewOverride {
  position: { x: number; y: number; z: number };
  yaw: number;
  pitch: number;
  fov: number;
  /** Shown in place of the local weapon. Already attached to the camera by the owner. */
  viewmodel: Object3DLike | null;
  /** Live objects left out of this view. */
  hidden: Object3DLike[];
}

export interface App {
  state: AppState;
  /**
   * While set, frames are drawn from this view without the local weapon or live effects. It is applied
   * around the draw call only, so the camera and everything else keep their live state in between.
   */
  setViewOverride: (view: ViewOverride | null) => void;
  renderFrame: (deltaSeconds: number, nowMs?: number) => void;
  resize: (width: number, height: number, dpr: number) => void;
  /** Runs first in every frame, before the camera is posed. */
  setBeforePose: (hook: (() => void) | null) => void;
  setBeforeRender: (hook: ((deltaSeconds: number, nowMs: number) => void) | null) => void;
  getPlayerPose: () => {
    posX: number;
    posY: number;
    posZ: number;
    velX: number;
    velY: number;
    velZ: number;
    crouched?: boolean;
    eyeHeight?: number;
  };
  /** Height of the roof or ground under a three-space position. */
  getSurfaceHeight: (position: { x: number; y: number; z: number }) => number;
  /** World position of the first-person gun's muzzle, or null while no gun model is shown. */
  getViewmodelMuzzle: () => { x: number; y: number; z: number } | null;
  ingestSnapshot: (snapshot: NetworkSnapshot, nowMs: number) => number;
  setSnapshotRate: (snapshotRate: number) => void;
  recordInput: (cmd: {
    inputSeq: number;
    moveX: number;
    moveY: number;
    lookDeltaX: number;
    lookDeltaY: number;
    viewYaw: number;
    viewPitch: number;
    weaponSlot: number;
    jump: boolean;
    fire: boolean;
    sprint: boolean;
    crouch: boolean;
    dash: boolean;
    grapple: boolean;
    shield: boolean;
    shockwave: boolean;
  }) => void;
  recordWeaponFired: (slot: number, cooldownSeconds: number) => void;
  spawnProjectileVfx: (payload: {
    origin: { x: number; y: number; z: number };
    velocity: { x: number; y: number; z: number };
    ttl?: number;
    projectileId?: number;
  }) => void;
  removeProjectileVfx: (projectileId: number) => void;
  setResetTick: (tick: number) => void;
  /** Drops what is left of the last match: projectiles in the air and weapon cooldowns. */
  resetRound: () => void;
  spawnTracerVfx: (payload: {
    origin: { x: number; y: number; z: number };
    dir: { x: number; y: number; z: number };
    length?: number;
  }) => void;
  spawnMuzzleFlashVfx: (payload: {
    position: { x: number; y: number; z: number };
    dir: { x: number; y: number; z: number };
    seed: number;
    size?: number;
    ttl?: number;
    followViewmodel?: boolean;
  }) => void;
  spawnImpactVfx: (payload: {
    position: { x: number; y: number; z: number };
    normal: { x: number; y: number; z: number };
    surfaceType: number;
    seed: number;
    size?: number;
    ttl?: number;
  }) => void;
  spawnDecalVfx: (payload: {
    position: { x: number; y: number; z: number };
    normal: { x: number; y: number; z: number };
    surfaceType: number;
    seed: number;
    size?: number;
    ttl?: number;
  }) => void;
  getFxPoolStats: () => {
    tracers: { active: number; free: number; max: number };
    muzzleFlashes: { active: number; free: number; max: number };
    impacts: { active: number; free: number; max: number };
    decals: { active: number; free: number; max: number };
  };
  getWeaponCooldown: (slot: number) => number;
  getAbilityCooldowns: () => AbilityCooldowns;
  /** Where the player's own rope is attached in sim axes; undefined when the simulation cannot tell. */
  getGrappleAnchor?: () => { x: number; y: number; z: number } | null | undefined;
  getRenderTick: () => number | null;
  setWeaponViewmodel: (weaponId?: string) => void;
  setMapSeed: (seed: number) => void;
  /** Clears prediction, snapshot and render-tick state for a new server connection. */
  startSession: () => void;
  setTickRate: (tickRate: number) => void;
  setPredictionSim: (sim: PredictionSim) => void;
  applyLookDelta: (deltaX: number, deltaY: number) => void;
  getLookAngles: () => { yaw: number; pitch: number };
  setLookSensitivity: (value: number) => void;
  setBaseFov: (fov: number) => void;
  setOutlinesEnabled: (enabled: boolean) => void;
  setLocalProxyVisible: (visible: boolean) => void;
  setOutlineTeam: (team: number) => void;
  triggerOutlineFlash: (options?: {
    killed?: boolean;
    team?: number;
    nowMs?: number;
    durationMs?: number;
  }) => void;
  dispose: () => void;
}
