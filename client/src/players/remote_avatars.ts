import type {
  DataTextureLike,
  NetworkSnapshot,
  Object3DLike,
  SceneLike,
  ThreeLike,
  Vector3Like
} from '../types';
import type { CharacterCatalog, WeaponOffset } from '../characters/catalog';
import { resolveCharacterEntry } from '../characters/catalog';
import { WEAPON_DEFS } from '../weapons/config';
import { LOADOUT_BITS, hasLoadoutBit } from '../weapons/loadout';
import type { PlayerProfile } from '../net/protocol';
import { decodePitchQ, decodeYawQ } from '../net/quantization';
import { SIM_CONFIG, resolveCrouchHeight, resolvePlayerHeight } from '../sim/config';
import { resolveWeaponModelSpec as resolveWeaponVisualSpec } from '../weapons/model_catalog';
import { resolveGripPose } from './hand_grip';

type AnimationActionLike = {
  play: () => void;
  reset?: () => void;
  fadeIn?: (duration: number) => AnimationActionLike;
  fadeOut?: (duration: number) => AnimationActionLike;
  setEffectiveWeight?: (weight: number) => AnimationActionLike;
  setLoop?: (mode: unknown, reps: number) => AnimationActionLike;
  clampWhenFinished?: boolean;
};

type AnimationMixerLike = {
  update: (deltaSeconds: number) => void;
  clipAction: (clip: unknown) => AnimationActionLike;
};

type RemoteAvatar = {
  id: string;
  root: Object3DLike;
  weapon: Object3DLike;
  weaponParent: Object3DLike;
  weaponOffset?: WeaponOffset;
  weaponOffsetsById?: Record<string, WeaponOffset>;
  characterId?: string;
  handBone?: string;
  weaponModelKey?: string;
  weaponLoadToken?: number;
  weaponLoadFailures?: number;
  // Tracks the currently applied GLB model URL (not just the desired one).
  modelUrl?: string;
  // Tracks which characterId/skin the currently loaded model represents.
  modelCharacterId?: string;
  modelLoading?: boolean;
  velocity?: { x: number; y: number; z: number };
  height?: number;
  viewYaw?: number;
  viewPitch?: number;
  playerFlags?: number;
  crouchBlend?: number;
  simPosX?: number;
  simPosY?: number;
  simPosZ?: number;
  health?: number;
  deadBlend?: number;
  crouchBones?: CrouchBoneBinding[];
  crouchFeet?: CrouchFootBinding[];
  // Foot lift sampled at even steps of the crouch blend, from 0 to 1.
  crouchDropCurve?: number[];
  handGripBones?: HandGripBoneBinding[];
  loadoutBits?: number;
  adsBlend?: number;
  sprintBlend?: number;
  reloadBlend?: number;
  overheatBlend?: number;
  handGripBlend?: number;
  triggerPull?: number;
  aimPitch?: number;
  recoilPitch?: number;
  recoilYaw?: number;
  aimDebug?: Object3DLike;
  mixer?: AnimationMixerLike;
  idleAction?: AnimationActionLike;
  runAction?: AnimationActionLike;
  jumpAction?: AnimationActionLike;
  activeAction?: AnimationActionLike;
  activeState?: 'idle' | 'run' | 'jump';
  nameplate?: {
    sprite: Object3DLike;
    texture: DataTextureLike;
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
  };
  groundOffsetY?: number;
  weaponSlot: number;
  lastSeenMs: number;
};

type QuaternionTuple = [number, number, number, number];

type CrouchBoneBinding = {
  bone: Object3DLike;
  baseQuat: QuaternionTuple;
  targetQuat?: QuaternionTuple;
  // Animated pose underneath the crouch blend, and what we last wrote over it. The
  // mixer skips bones whose animated value did not change, so the bone may still
  // hold our own output on the next frame.
  sourceQuat?: QuaternionTuple;
  writtenQuat?: QuaternionTuple;
};

type Vec3Tuple = [number, number, number];

// Foot bones in these rigs hang off the root rather than the lower leg, so they have
// to be carried along with the leg when it folds.
type CrouchFootBinding = {
  foot: Object3DLike;
  lowerLeg: Object3DLike;
  ankleOffset: Vec3Tuple;
  sourcePos?: Vec3Tuple;
  writtenPos?: Vec3Tuple;
};

type HandGripBoneBinding = {
  bone: Object3DLike;
  baseQuat: QuaternionTuple;
  gripDelta: QuaternionTuple;
  triggerDelta?: QuaternionTuple;
};

export interface RemoteAvatarManager {
  upsertSnapshot: (snapshot: NetworkSnapshot, nowMs?: number) => void;
  setLocalClientId: (clientId: string | null) => void;
  setProfile: (profile: PlayerProfile) => void;
  setCatalog: (catalog: CharacterCatalog) => void;
  setNameplatesVisible: (visible: boolean) => void;
  pulseWeaponRecoil: (clientId: string, shotSeq: number, loadoutBits?: number) => void;
  setAimDebugEnabled: (enabled: boolean) => void;
  update: (deltaSeconds: number) => void;
  prune: (nowMs?: number) => void;
  listAvatars: () => Array<{
    id: string;
    position?: { x: number; y: number; z: number };
    lastSeenMs: number;
    modelUrl?: string;
    characterId?: string;
  }>;
  getDebugInfo: (clientId: string) => {
    root?: { x: number; y: number; z: number };
    boundsCenter?: { x: number; y: number; z: number };
    boundsSize?: { x: number; y: number; z: number };
    centerDelta?: { x: number; y: number; z: number };
    groundOffsetY?: number;
  } | null;
  dispose: () => void;
}

// Keep third-person avatar height aligned with gameplay collision height so
// local (first-person) and remote player proportions match.
const BODY_HEIGHT = resolvePlayerHeight(SIM_CONFIG);
const BODY_HALF = BODY_HEIGHT / 2;
const CROUCH_HEIGHT = resolveCrouchHeight(SIM_CONFIG);
const CROUCH_SCALE_REDUCTION = Math.max(0, Math.min(0.7, 1 - CROUCH_HEIGHT / Math.max(0.01, BODY_HEIGHT)));
const CROUCH_DROP_SAMPLES = 8;
const CROUCH_KNEEL_DROP_METERS = Math.max(0.45, BODY_HEIGHT - CROUCH_HEIGHT);
const STALE_MS = 8000;
const NAMEPLATE_WIDTH = 192;
const NAMEPLATE_HEIGHT = 48;
const NAMEPLATE_SCALE = { x: 0.9, y: 0.24 };
const NAMEPLATE_OFFSET_Y = BODY_HEIGHT + 0.45;
const PLAYER_FLAG_ADS = 1 << 0;
const PLAYER_FLAG_SPRINT = 1 << 1;
const PLAYER_FLAG_RELOAD = 1 << 2;
const PLAYER_FLAG_OVERHEAT = 1 << 4;
const PLAYER_FLAG_CROUCHED = 1 << 5;
const ADS_BLEND_SPEED = 12;
const SPRINT_BLEND_SPEED = 10;
const RELOAD_BLEND_SPEED = 8;
const OVERHEAT_BLEND_SPEED = 7;
const CROUCH_BLEND_SPEED = 14;
const HAND_GRIP_BLEND_SPEED = 12;
const AIM_PITCH_BLEND_SPEED = 16;
const RECOIL_DECAY_SPEED = 18;
const TRIGGER_PULL_DECAY_SPEED = 28;
const THIRD_PERSON_RECOIL_SCALE = 0.6;
const RECOIL_POSITION_BACK = 0.06;
const RECOIL_POSITION_UP = 0.02;
const ADS_POSE = {
  position: { x: 0.0, y: 0.03, z: -0.05 },
  rotation: { x: -0.08, y: 0.0, z: 0.0 }
};
const SPRINT_POSE = {
  position: { x: 0.06, y: -0.08, z: 0.1 },
  rotation: { x: 0.55, y: 0.15, z: 0.15 }
};
const RELOAD_POSE = {
  position: { x: -0.05, y: -0.02, z: 0.08 },
  rotation: { x: 0.25, y: -0.45, z: 0.25 }
};
const OVERHEAT_POSE = {
  position: { x: -0.04, y: -0.04, z: 0.06 },
  rotation: { x: 0.4, y: -0.25, z: 0.2 }
};
const DEAD_HEALTH_EPSILON = 0.01;
const DEAD_FALL_PITCH_RADIANS = 1.3;
const DEAD_DROP_CENTER_Y = 0.16;
const HAND_DEFAULT_OFFSET: WeaponOffset = {
  position: [0.08, 0.02, 0],
  rotation: [0, 0, 0],
  scale: 1
};
// Character GLBs are authored facing +Z, while gameplay yaw 0 faces -Y (client -Z).
// Keep an offset of PI so remote body facing matches authoritative view yaw.
const MODEL_YAW_OFFSET = Math.PI;
const KNEEL_POSE_QUATS: Readonly<Record<string, QuaternionTuple>> = Object.freeze({
  Body: [-0.132576868, 0.123875953, 0.001070219, 0.983400762],
  Abdomen: [0.142660126, 0.033740167, -0.04820184, 0.988021493],
  Torso: [0.163900867, -0.097130023, 0.019018965, 0.981499135],
  'UpperLeg.L': [0.486219853, -0.605932593, -0.419758677, 0.469296038],
  'LowerLeg.L': [0.608122408, 0.36081472, -0.608122289, 0.360814512],
  'Foot.L': [0.705213606, 0.000019745, 0.000019787, 0.708994925],
  'UpperLeg.R': [0.398578197, 0.496639222, 0.513448, 0.575201035],
  'LowerLeg.R': [0.618648708, -0.342452705, 0.618648708, 0.342452466],
  'Foot.R': [0.677819908, 0.038980834, -0.042749692, 0.732948244]
});
// GLTFLoader strips dots from node names ("UpperLeg.L" loads as "UpperLegL").
const normalizeName = (value?: string) => (value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const KNEEL_POSE_BY_BONE: ReadonlyMap<string, QuaternionTuple> = new Map(
  Object.entries(KNEEL_POSE_QUATS).map(([name, quat]) => [normalizeName(name), quat])
);
const BASE_URL = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
const NORMALIZED_BASE = BASE_URL.endsWith('/') ? BASE_URL : `${BASE_URL}/`;

const resolveWeaponSlot = (slot: number) => {
  const maxSlot = Math.max(0, WEAPON_DEFS.length - 1);
  if (!Number.isFinite(slot)) {
    return 0;
  }
  return Math.min(maxSlot, Math.max(0, Math.floor(slot)));
};

const resolveWeaponIdForSlot = (slot: number) => WEAPON_DEFS[resolveWeaponSlot(slot)]?.id;

const resolveWeaponOffsetForSlot = (
  slot: number,
  defaultOffset?: WeaponOffset,
  weaponOffsetsById?: Record<string, WeaponOffset>
) => {
  const weaponId = resolveWeaponIdForSlot(slot);
  if (weaponId && weaponOffsetsById?.[weaponId]) {
    return weaponOffsetsById[weaponId];
  }
  return defaultOffset;
};

const weaponScaleForSlot = (slot: number) => {
  if (resolveWeaponSlot(slot) === 1) {
    return { length: 0.9, thickness: 0.12 };
  }
  return { length: 0.7, thickness: 0.1 };
};

export const createRemoteAvatarManager = ({
  three,
  scene
}: {
  three: ThreeLike;
  scene: SceneLike;
}): RemoteAvatarManager => {
  const avatars = new Map<string, RemoteAvatar>();
  const profiles = new Map<string, PlayerProfile>();
  let catalog: CharacterCatalog | null = null;
  let localClientId: string | null = null;
  const bodyGeometry = new three.BoxGeometry(0.45, BODY_HEIGHT, 0.3);
  const bodyMaterial = new three.MeshToonMaterial({ color: 0x6d6d6d });
  const weaponMaterial = new three.MeshToonMaterial({ color: 0x2b2b2b });
  const aimDebugGeometry = new three.BoxGeometry(1, 1, 1);
  const aimDebugMaterial = new three.MeshStandardMaterial({ color: 0xff5d6c });
  const canRenderNameplate = Boolean(three.Sprite && three.SpriteMaterial && three.CanvasTexture);
  const modelCache = new Map<string, Promise<{ root: Object3DLike; animations: unknown[] } | null>>();
  const animationCache = new Map<string, Promise<unknown[]>>();
  const weaponModelCache = new Map<string, Promise<Object3DLike | null>>();
  const weaponModelFailures = new Set<string>();
  let gltfLoaderPromise: Promise<{ load: Function } | null> | null = null;
  let skeletonClonePromise: Promise<((root: Object3DLike) => Object3DLike) | null> | null = null;
  let aimDebugEnabled = false;
  let nameplatesVisible = true;

  const getGltfLoader = async () => {
    if (!gltfLoaderPromise) {
      gltfLoaderPromise = import('three/examples/jsm/loaders/GLTFLoader.js')
        .then(({ GLTFLoader }) => new GLTFLoader() as unknown as { load: Function })
        .catch(() => null);
    }
    return gltfLoaderPromise;
  };

  const getSkeletonClone = async () => {
    if (!skeletonClonePromise) {
      skeletonClonePromise = import('three/examples/jsm/utils/SkeletonUtils.js')
        .then((mod: unknown) => {
          const fn = (mod as { clone?: (root: Object3DLike) => Object3DLike }).clone;
          return typeof fn === 'function' ? fn : null;
        })
        .catch(() => null);
    }
    return skeletonClonePromise;
  };

  const loadGltf = async (url: string): Promise<{ root: Object3DLike; animations: unknown[] } | null> => {
    const loader = await getGltfLoader();
    if (!loader) {
      return null;
    }
    return new Promise((resolve) => {
      loader.load(
        url,
        (gltf: { scene?: unknown; animations?: unknown[] }) => {
          resolve({
            root: (gltf.scene ?? {}) as Object3DLike,
            animations: Array.isArray(gltf.animations) ? gltf.animations : []
          });
        },
        undefined,
        () => resolve(null)
      );
    });
  };

  const resolveModelUrlCandidates = (url: string) => {
    const candidates = new Set<string>();
    const add = (value: string | null | undefined) => {
      if (value && value.length > 0) {
        candidates.add(value);
      }
    };

    add(url);
    if (url.startsWith('./')) {
      add(url.slice(1));
    }
    if (url.startsWith('/')) {
      add(`.${url}`);
    }

    if (NORMALIZED_BASE.startsWith('/') && NORMALIZED_BASE !== '/' && url.startsWith(NORMALIZED_BASE)) {
      add(`/${url.slice(NORMALIZED_BASE.length)}`);
    }

    return Array.from(candidates);
  };

  const resolveFallbackModelUrl = (url: string) => {
    if (url.includes('/Models/')) {
      return null;
    }
    // Support both Vite `public/assets/...` layouts and the raw Kenney archive layout checked into `assets/`.
    return url.replace(
      '/kenney_blaster_kit/',
      '/kenney_blaster_kit/Models/GLB%20format/'
    );
  };

  const loadModelRoot = async (url: string) => {
    const candidates = resolveModelUrlCandidates(url);
    for (const candidate of candidates) {
      const primary = await loadGltf(candidate);
      if (primary?.root) {
        return primary.root;
      }
      const fallback = resolveFallbackModelUrl(candidate);
      if (!fallback || fallback === candidate) {
        continue;
      }
      const secondary = await loadGltf(fallback);
      if (secondary?.root) {
        return secondary.root;
      }
    }
    return null;
  };

  const resolveWeaponModelForSlot = (slot: number) => {
    const weaponId = resolveWeaponIdForSlot(slot);
    return resolveWeaponVisualSpec(weaponId);
  };

  const cloneObject = (base: Object3DLike) => {
    if ('clone' in (base as { clone?: (deep?: boolean) => Object3DLike })) {
      const cloneFn = (base as { clone?: (deep?: boolean) => Object3DLike }).clone;
      if (cloneFn) {
        return cloneFn.call(base, true);
      }
    }
    return base;
  };

  const loadWeaponModel = async (slot: number) => {
    const spec = resolveWeaponModelForSlot(resolveWeaponSlot(slot));
    let promise = weaponModelCache.get(spec.file);
    if (!promise) {
      promise = loadModelRoot(spec.file)
        .then((root) => {
          if (!root) {
            weaponModelCache.delete(spec.file);
          }
          return root;
        });
      weaponModelCache.set(spec.file, promise);
    }
    const base = await promise;
    if (!base) {
      if (!weaponModelFailures.has(spec.file)) {
        weaponModelFailures.add(spec.file);
        console.warn(`weapon model failed: ${spec.file}`);
      }
      return null;
    }
    let instance = cloneObject(base);
    let root: Object3DLike = instance;
    const containerCtor =
      three.Object3D ??
      (three as unknown as { Group?: new () => Object3DLike }).Group;
    if (containerCtor) {
      const container = new containerCtor() as unknown as Object3DLike;
      container.add?.(instance);
      root = container;
    }
    if (root.scale?.set) {
      root.scale.set(spec.worldScale, spec.worldScale, spec.worldScale);
      (root as unknown as { __afpsBaseScale?: { x: number; y: number; z: number } }).__afpsBaseScale = {
        x: spec.worldScale,
        y: spec.worldScale,
        z: spec.worldScale
      };
    }
    return { root, key: spec.file };
  };

  const buildAnimationUrls = (modelUrl: string) => {
    const normalized = modelUrl.replace(/\\/g, '/');
    const marker = '/models/';
    let base = normalized;
    const idx = normalized.lastIndexOf(marker);
    if (idx >= 0) {
      base = normalized.slice(0, idx) + '/animations/';
    } else {
      const slash = normalized.lastIndexOf('/');
      base = slash >= 0 ? normalized.slice(0, slash + 1) : '';
    }
    if (!base.endsWith('/')) {
      base += '/';
    }
    return [`${base}idle.glb`, `${base}run.glb`, `${base}jump.glb`];
  };

  const mergeClips = (base: unknown[], extra: unknown[]) => {
    if (extra.length === 0) {
      return base;
    }
    const seen = new Set(
      base
        .map((clip) => (clip as { name?: string }).name?.toLowerCase())
        .filter((name): name is string => Boolean(name))
    );
    const merged = [...base];
    for (const clip of extra) {
      const name = (clip as { name?: string }).name?.toLowerCase();
      if (name && seen.has(name)) {
        continue;
      }
      merged.push(clip);
      if (name) {
        seen.add(name);
      }
    }
    return merged;
  };

  const loadAnimationClips = async (urls: string[]) => {
    const clips: unknown[] = [];
    for (const url of urls) {
      let promise = animationCache.get(url);
      if (!promise) {
        promise = loadGltf(url).then((gltf) => (gltf ? gltf.animations : []));
        animationCache.set(url, promise);
      }
      const next = await promise;
      if (next.length) {
        clips.push(...next);
      }
    }
    return clips;
  };

  const drawNameplate = (ctx: CanvasRenderingContext2D, label: string) => {
    ctx.clearRect(0, 0, NAMEPLATE_WIDTH, NAMEPLATE_HEIGHT);
    ctx.fillStyle = 'rgba(8, 12, 18, 0.72)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
    ctx.lineWidth = 3;
    const radius = 14;
    ctx.beginPath();
    ctx.moveTo(radius, 2);
    ctx.lineTo(NAMEPLATE_WIDTH - radius, 2);
    ctx.quadraticCurveTo(NAMEPLATE_WIDTH - 2, 2, NAMEPLATE_WIDTH - 2, radius);
    ctx.lineTo(NAMEPLATE_WIDTH - 2, NAMEPLATE_HEIGHT - radius);
    ctx.quadraticCurveTo(NAMEPLATE_WIDTH - 2, NAMEPLATE_HEIGHT - 2, NAMEPLATE_WIDTH - radius, NAMEPLATE_HEIGHT - 2);
    ctx.lineTo(radius, NAMEPLATE_HEIGHT - 2);
    ctx.quadraticCurveTo(2, NAMEPLATE_HEIGHT - 2, 2, NAMEPLATE_HEIGHT - radius);
    ctx.lineTo(2, radius);
    ctx.quadraticCurveTo(2, 2, radius, 2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgba(245, 245, 245, 0.95)';
    ctx.font = 'bold 24px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, NAMEPLATE_WIDTH / 2, NAMEPLATE_HEIGHT / 2);
  };

  const createNameplate = (label: string) => {
    if (!canRenderNameplate || !three.Sprite || !three.SpriteMaterial || !three.CanvasTexture) {
      return null;
    }
    const canvas = document.createElement('canvas');
    canvas.width = NAMEPLATE_WIDTH;
    canvas.height = NAMEPLATE_HEIGHT;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return null;
    }
    drawNameplate(ctx, label);
    const texture = new three.CanvasTexture(canvas);
    texture.needsUpdate = true;
    const material = new three.SpriteMaterial({
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false
    });
    const sprite = new three.Sprite(material) as unknown as Object3DLike;
    sprite.position.set(0, NAMEPLATE_OFFSET_Y, 0);
    if (sprite.scale) {
      sprite.scale.set(NAMEPLATE_SCALE.x, NAMEPLATE_SCALE.y, 1);
    }
    sprite.visible = nameplatesVisible;
    return { sprite, texture, canvas, ctx };
  };

  const updateNameplateLabel = (avatar: RemoteAvatar, label: string) => {
    if (!avatar.nameplate) {
      return;
    }
    drawNameplate(avatar.nameplate.ctx, label);
    avatar.nameplate.texture.needsUpdate = true;
  };

  const applyWeaponOffset = (weapon: Object3DLike, offset?: WeaponOffset) => {
    if (offset?.position) {
      weapon.position.set(
        (weapon.position.x ?? 0) + offset.position[0],
        (weapon.position.y ?? 0) + offset.position[1],
        (weapon.position.z ?? 0) + offset.position[2]
      );
    }
    if (offset?.rotation) {
      weapon.rotation.x += offset.rotation[0];
      weapon.rotation.y += offset.rotation[1];
      weapon.rotation.z += offset.rotation[2];
    }
    if (weapon.scale && offset?.scale && offset.scale > 0) {
      const tagged = weapon as unknown as { __afpsBaseScale?: { x: number; y: number; z: number } };
      if (!tagged.__afpsBaseScale) {
        tagged.__afpsBaseScale = {
          x: weapon.scale.x ?? 1,
          y: weapon.scale.y ?? 1,
          z: weapon.scale.z ?? 1
        };
      }
      weapon.scale.set(
        tagged.__afpsBaseScale.x * offset.scale,
        tagged.__afpsBaseScale.y * offset.scale,
        tagged.__afpsBaseScale.z * offset.scale
      );
    }
  };

  const applyDefaultWeaponTransform = (weapon: Object3DLike) => {
    weapon.position.set(0.35, 0.4, 0.15);
    weapon.rotation.x = 0;
    weapon.rotation.y = 0;
    weapon.rotation.z = 0;
  };

  const applyHandWeaponTransform = (weapon: Object3DLike) => {
    weapon.position.set(HAND_DEFAULT_OFFSET.position?.[0] ?? 0, HAND_DEFAULT_OFFSET.position?.[1] ?? 0, HAND_DEFAULT_OFFSET.position?.[2] ?? 0);
    if (HAND_DEFAULT_OFFSET.rotation) {
      weapon.rotation.x = HAND_DEFAULT_OFFSET.rotation[0];
      weapon.rotation.y = HAND_DEFAULT_OFFSET.rotation[1];
      weapon.rotation.z = HAND_DEFAULT_OFFSET.rotation[2];
    }
  };

  const createWeaponMesh = (slot: number, offset?: WeaponOffset) => {
    const containerCtor =
      three.Object3D ??
      (three as unknown as { Group?: new () => Object3DLike }).Group;
    if (containerCtor) {
      const placeholder = new containerCtor() as unknown as Object3DLike;
      applyDefaultWeaponTransform(placeholder);
      applyWeaponOffset(placeholder, offset);
      return placeholder;
    }
    const { length, thickness } = weaponScaleForSlot(resolveWeaponSlot(slot));
    const geometry = new three.BoxGeometry(thickness, thickness, length);
    const mesh = new three.Mesh(geometry, weaponMaterial);
    // Prefer an invisible placeholder over a visible box so missing models are obvious.
    mesh.visible = false;
    applyDefaultWeaponTransform(mesh);
    applyWeaponOffset(mesh, offset);
    return mesh as unknown as Object3DLike;
  };

  const findHandBone = (root: Object3DLike, hint?: string) => {
    const desired = normalizeName(hint);
    const candidates: Object3DLike[] = [];
    const visit = (node: Object3DLike) => {
      const name = normalizeName(node.name);
      if (!name) {
        return;
      }
      if (desired && name === desired) {
        candidates.unshift(node);
        return;
      }
      const isRightSide = name.includes('right') || name.endsWith('r');
      if (!isRightSide) {
        return;
      }
      if (name.includes('hand')) {
        candidates.push(node);
        return;
      }
      if (name.includes('wrist')) {
        candidates.push(node);
      }
    };
    if (root.traverse) {
      root.traverse((child) => visit(child));
    } else if (root.children) {
      const stack = [...root.children];
      while (stack.length > 0) {
        const node = stack.shift();
        if (!node) {
          continue;
        }
        visit(node);
        if (node.children) {
          stack.push(...node.children);
        }
      }
    }
    return candidates[0] ?? null;
  };

  const attachWeapon = (root: Object3DLike, weapon: Object3DLike, offset?: WeaponOffset, handHint?: string) => {
    const hand = findHandBone(root, handHint);
    const parent = hand ?? root;
    parent.add?.(weapon);
    if (hand) {
      applyHandWeaponTransform(weapon);
    } else {
      applyDefaultWeaponTransform(weapon);
    }
    if (weapon.scale?.set) {
      const base = (weapon as unknown as { __afpsBaseScale?: { x: number; y: number; z: number } }).__afpsBaseScale;
      if (base) {
        weapon.scale.set(base.x, base.y, base.z);
      }
    }
    applyWeaponOffset(weapon, offset);
    (weapon as unknown as { __afpsBaseRotation?: { x: number; y: number; z: number } }).__afpsBaseRotation = {
      x: weapon.rotation.x ?? 0,
      y: weapon.rotation.y ?? 0,
      z: weapon.rotation.z ?? 0
    };
    (weapon as unknown as { __afpsBasePosition?: { x: number; y: number; z: number } }).__afpsBasePosition = {
      x: weapon.position.x ?? 0,
      y: weapon.position.y ?? 0,
      z: weapon.position.z ?? 0
    };
    return parent;
  };

  const resolveAvatarWeaponOffset = (avatar: RemoteAvatar, slot = avatar.weaponSlot) =>
    resolveWeaponOffsetForSlot(slot, avatar.weaponOffset, avatar.weaponOffsetsById);

  const computeGroundOffset = (root: Object3DLike) => {
    if (three.Box3 && three.Vector3) {
      const box = new three.Box3().setFromObject(root);
      const minY = box.min?.y ?? 0;
      if (Number.isFinite(minY)) {
        // Box3 bounds are in world space; subtract the root's current world Y so the
        // computed offset is stable even if the root is already positioned.
        const rootY = root.position?.y ?? 0;
        return Number.isFinite(rootY) ? rootY - minY : -minY;
      }
    }
    return BODY_HALF;
  };

  const applyVisibility = (avatar: RemoteAvatar) => {
    if (avatar.root?.visible === undefined) {
      return;
    }
    // Hide the local client's third-person avatar so it doesn't clip the first-person camera.
    avatar.root.visible = !(localClientId && avatar.id === localClientId);
  };

  const applyNameplateVisibility = (avatar: RemoteAvatar) => {
    if (!avatar.nameplate?.sprite) {
      return;
    }
    avatar.nameplate.sprite.visible = nameplatesVisible;
  };

  const detachWeapon = (avatar: RemoteAvatar) => {
    avatar.weaponParent?.remove?.(avatar.weapon);
  };

  const ensureRootBaseScale = (avatar: RemoteAvatar) => {
    const tag = avatar.root as unknown as { __afpsBaseScale?: { x: number; y: number; z: number } };
    if (!tag.__afpsBaseScale) {
      tag.__afpsBaseScale = {
        x: avatar.root.scale?.x ?? 1,
        y: avatar.root.scale?.y ?? 1,
        z: avatar.root.scale?.z ?? 1
      };
    }
    return tag.__afpsBaseScale;
  };

  const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

  const normalizeQuat = (quat: QuaternionTuple): QuaternionTuple => {
    const [x, y, z, w] = quat;
    const length = Math.hypot(x, y, z, w);
    if (!Number.isFinite(length) || length <= 1e-8) {
      return [0, 0, 0, 1];
    }
    return [x / length, y / length, z / length, w / length];
  };

  const eulerToQuat = (x: number, y: number, z: number): QuaternionTuple => {
    const halfX = x * 0.5;
    const halfY = y * 0.5;
    const halfZ = z * 0.5;
    const sx = Math.sin(halfX);
    const cx = Math.cos(halfX);
    const sy = Math.sin(halfY);
    const cy = Math.cos(halfY);
    const sz = Math.sin(halfZ);
    const cz = Math.cos(halfZ);
    return normalizeQuat([
      sx * cy * cz + cx * sy * sz,
      cx * sy * cz - sx * cy * sz,
      cx * cy * sz + sx * sy * cz,
      cx * cy * cz - sx * sy * sz
    ]);
  };

  const multiplyQuat = (a: QuaternionTuple, b: QuaternionTuple): QuaternionTuple => {
    const [ax, ay, az, aw] = a;
    const [bx, by, bz, bw] = b;
    return normalizeQuat([
      aw * bx + ax * bw + ay * bz - az * by,
      aw * by - ax * bz + ay * bw + az * bx,
      aw * bz + ax * by - ay * bx + az * bw,
      aw * bw - ax * bx - ay * by - az * bz
    ]);
  };

  const getBoneQuat = (bone: Object3DLike): QuaternionTuple => {
    const maybeQuat = (bone as unknown as { quaternion?: { x: number; y: number; z: number; w: number } }).quaternion;
    if (
      maybeQuat &&
      Number.isFinite(maybeQuat.x) &&
      Number.isFinite(maybeQuat.y) &&
      Number.isFinite(maybeQuat.z) &&
      Number.isFinite(maybeQuat.w)
    ) {
      return normalizeQuat([maybeQuat.x, maybeQuat.y, maybeQuat.z, maybeQuat.w]);
    }
    return eulerToQuat(bone.rotation?.x ?? 0, bone.rotation?.y ?? 0, bone.rotation?.z ?? 0);
  };

  const setBoneQuat = (bone: Object3DLike, quat: QuaternionTuple) => {
    const normalized = normalizeQuat(quat);
    const maybeQuat = (bone as unknown as {
      quaternion?: { x: number; y: number; z: number; w: number; set?: (x: number, y: number, z: number, w: number) => void };
    }).quaternion;
    if (!maybeQuat) {
      return;
    }
    if (typeof maybeQuat.set === 'function') {
      maybeQuat.set(normalized[0], normalized[1], normalized[2], normalized[3]);
      return;
    }
    maybeQuat.x = normalized[0];
    maybeQuat.y = normalized[1];
    maybeQuat.z = normalized[2];
    maybeQuat.w = normalized[3];
  };

  const slerpQuat = (from: QuaternionTuple, to: QuaternionTuple, t: number): QuaternionTuple => {
    const blend = clamp01(t);
    if (blend <= 0) {
      return from;
    }
    if (blend >= 1) {
      return to;
    }
    let [x0, y0, z0, w0] = normalizeQuat(from);
    let [x1, y1, z1, w1] = normalizeQuat(to);
    let dot = x0 * x1 + y0 * y1 + z0 * z1 + w0 * w1;
    if (dot < 0) {
      dot = -dot;
      x1 = -x1;
      y1 = -y1;
      z1 = -z1;
      w1 = -w1;
    }
    if (dot > 0.9995) {
      return normalizeQuat([
        x0 + (x1 - x0) * blend,
        y0 + (y1 - y0) * blend,
        z0 + (z1 - z0) * blend,
        w0 + (w1 - w0) * blend
      ]);
    }
    const theta0 = Math.acos(Math.max(-1, Math.min(1, dot)));
    const theta = theta0 * blend;
    const sinTheta = Math.sin(theta);
    const sinTheta0 = Math.sin(theta0);
    if (Math.abs(sinTheta0) < 1e-6) {
      return normalizeQuat([x0, y0, z0, w0]);
    }
    const s0 = Math.cos(theta) - (dot * sinTheta) / sinTheta0;
    const s1 = sinTheta / sinTheta0;
    return normalizeQuat([
      x0 * s0 + x1 * s1,
      y0 * s0 + y1 * s1,
      z0 * s0 + z1 * s1,
      w0 * s0 + w1 * s1
    ]);
  };

  // Bind pose per bone, captured before any grip is applied. Bindings are rebuilt on
  // every weapon change, when the bones already hold the previous grip.
  const gripBindQuats = new WeakMap<object, QuaternionTuple>();
  const getGripBindQuat = (bone: Object3DLike) => {
    let quat = gripBindQuats.get(bone);
    if (!quat) {
      quat = getBoneQuat(bone);
      gripBindQuats.set(bone, quat);
    }
    return quat;
  };

  const updateHandGripBindings = (avatar: RemoteAvatar) => {
    if (typeof avatar.root.traverse !== 'function') {
      avatar.handGripBones = [];
      avatar.handGripBlend = 0;
      avatar.triggerPull = 0;
      return;
    }
    const weaponId = resolveWeaponIdForSlot(avatar.weaponSlot);
    const pose = resolveGripPose(weaponId);
    const byName = new Map<string, Object3DLike>();
    avatar.root.traverse((child) => {
      if (!child?.name) {
        return;
      }
      byName.set(normalizeName(child.name), child);
    });
    const bindings: HandGripBoneBinding[] = [];
    pose.forEach((entry) => {
      const bone = byName.get(normalizeName(entry.bone));
      if (!bone) {
        return;
      }
      const gripDelta = eulerToQuat(entry.rotation[0], entry.rotation[1], entry.rotation[2]);
      const triggerDelta = entry.triggerPullRotation
        ? eulerToQuat(
            entry.triggerPullRotation[0],
            entry.triggerPullRotation[1],
            entry.triggerPullRotation[2]
          )
        : undefined;
      bindings.push({
        bone,
        baseQuat: getGripBindQuat(bone),
        gripDelta,
        triggerDelta
      });
    });
    avatar.handGripBones = bindings;
    if (!Number.isFinite(avatar.handGripBlend)) {
      avatar.handGripBlend = 0;
    }
    avatar.triggerPull = 0;
  };

  const applyHandGripPose = (avatar: RemoteAvatar) => {
    const bindings = avatar.handGripBones ?? [];
    if (bindings.length === 0) {
      return;
    }
    const gripBlend = clamp01(Number.isFinite(avatar.handGripBlend) ? (avatar.handGripBlend as number) : 0);
    if (gripBlend <= 0.0001) {
      return;
    }
    const triggerBlend = clamp01(Number.isFinite(avatar.triggerPull) ? (avatar.triggerPull as number) : 0);
    for (const binding of bindings) {
      const sourceQuat = getBoneQuat(binding.bone);
      const gripTarget = multiplyQuat(binding.baseQuat, binding.gripDelta);
      let target = gripTarget;
      if (triggerBlend > 0 && binding.triggerDelta) {
        const triggerTarget = multiplyQuat(gripTarget, binding.triggerDelta);
        target = slerpQuat(gripTarget, triggerTarget, triggerBlend);
      }
      setBoneQuat(binding.bone, slerpQuat(sourceQuat, target, gripBlend));
    }
  };

  const hasKneelPoseTargets = (avatar: RemoteAvatar) =>
    (avatar.crouchBones ?? []).some((binding) => Boolean(binding.targetQuat));

  const resolveCrouchDrop = (avatar: RemoteAvatar, crouchBlend: number) => {
    const groundOffset = avatar.groundOffsetY ?? BODY_HALF;
    const blend = clamp01(crouchBlend);
    if (hasKneelPoseTargets(avatar)) {
      // Drop by however far the kneel pose lifts the feet, so they stay on the ground.
      // Rigged models often use feet-at-origin roots (groundOffset ~= 0), so without a
      // measurement fall back to the configured body/crouch heights.
      const curve = avatar.crouchDropCurve;
      if (!curve) {
        return CROUCH_KNEEL_DROP_METERS * blend;
      }
      const position = blend * (curve.length - 1);
      const index = Math.min(curve.length - 2, Math.floor(position));
      const from = curve[index] ?? 0;
      return from + ((curve[index + 1] ?? from) - from) * (position - index);
    }
    return groundOffset * CROUCH_SCALE_REDUCTION * blend;
  };

  const resolveDeathDrop = (avatar: RemoteAvatar, deadBlend: number) => {
    const blend = clamp01(deadBlend);
    if (blend <= 0) {
      return 0;
    }
    const groundOffset = avatar.groundOffsetY ?? BODY_HALF;
    if (groundOffset <= 0.12 || hasKneelPoseTargets(avatar)) {
      return 0.08 * blend;
    }
    const drop = Math.max(0, groundOffset - DEAD_DROP_CENTER_Y);
    return drop * blend;
  };

  const applyAvatarRootPosition = (avatar: RemoteAvatar) => {
    if (
      !Number.isFinite(avatar.simPosX) ||
      !Number.isFinite(avatar.simPosY) ||
      !Number.isFinite(avatar.simPosZ)
    ) {
      return;
    }
    const blend = Number.isFinite(avatar.crouchBlend) ? (avatar.crouchBlend as number) : 0;
    const deadBlend = Number.isFinite(avatar.deadBlend) ? (avatar.deadBlend as number) : 0;
    const groundOffset = avatar.groundOffsetY ?? BODY_HALF;
    const crouchDrop = resolveCrouchDrop(avatar, blend);
    const deathDrop = resolveDeathDrop(avatar, deadBlend);
    avatar.root.position.set(
      avatar.simPosX as number,
      groundOffset + (avatar.simPosZ as number) - crouchDrop - deathDrop,
      avatar.simPosY as number
    );
  };

  const applyDeathPose = (avatar: RemoteAvatar) => {
    if (!avatar.root?.rotation) {
      return;
    }
    const deadBlend = clamp01(Number.isFinite(avatar.deadBlend) ? (avatar.deadBlend as number) : 0);
    const yaw = avatar.viewYaw ?? 0;
    avatar.root.rotation.y = MODEL_YAW_OFFSET - yaw;
    avatar.root.rotation.x = -DEAD_FALL_PITCH_RADIANS * deadBlend;
    avatar.root.rotation.z = 0;
  };

  type SpatialNode = Object3DLike & {
    parent?: SpatialNode | null;
    updateWorldMatrix?: (updateParents: boolean, updateChildren: boolean) => void;
    localToWorld?: (vector: Vector3Like) => Vector3Like;
    worldToLocal?: (vector: Vector3Like) => Vector3Like;
  };

  const convertPoint = (
    node: Object3DLike | null | undefined,
    method: 'localToWorld' | 'worldToLocal',
    point: Vec3Tuple
  ): Vec3Tuple | null => {
    const spatial = node as SpatialNode | null | undefined;
    if (!three.Vector3 || !spatial?.[method] || !spatial.updateWorldMatrix) {
      return null;
    }
    spatial.updateWorldMatrix(true, false);
    const vector = new three.Vector3() as unknown as Vector3Like;
    vector.set(point[0], point[1], point[2]);
    const converted = spatial[method]!(vector);
    return [converted.x, converted.y, converted.z];
  };

  const parentOf = (node: Object3DLike) => (node as SpatialNode).parent ?? null;
  const readPosition = (node: Object3DLike): Vec3Tuple => [
    node.position.x,
    node.position.y,
    node.position.z
  ];

  const resolveAnklePosition = (binding: CrouchFootBinding): Vec3Tuple | null => {
    const world = convertPoint(binding.lowerLeg, 'localToWorld', binding.ankleOffset);
    return world ? convertPoint(parentOf(binding.foot), 'worldToLocal', world) : null;
  };

  const measureCrouchDropCurve = (bindings: CrouchBoneBinding[], feet: CrouchFootBinding[]) => {
    const ankleHeights = () =>
      feet.map((entry) => convertPoint(entry.lowerLeg, 'localToWorld', entry.ankleOffset)?.[1]);
    const standing = ankleHeights();
    const curve: number[] = [];
    for (let step = 0; step <= CROUCH_DROP_SAMPLES; step += 1) {
      const blend = step / CROUCH_DROP_SAMPLES;
      bindings.forEach(({ bone, baseQuat, targetQuat }) =>
        setBoneQuat(bone, slerpQuat(baseQuat, targetQuat ?? baseQuat, blend))
      );
      const lifts = ankleHeights().map(
        (height, index) => (height ?? NaN) - (standing[index] ?? NaN)
      );
      // The feet themselves follow the ankles in proportion to the blend.
      curve.push(Math.max(0, Math.min(...lifts)) * blend);
    }
    bindings.forEach(({ bone, baseQuat }) => setBoneQuat(bone, baseQuat));
    return curve.every((value) => Number.isFinite(value)) ? curve : undefined;
  };

  const updateCrouchBindings = (avatar: RemoteAvatar) => {
    const bindings: CrouchBoneBinding[] = [];
    const feet: CrouchFootBinding[] = [];
    avatar.crouchBones = bindings;
    avatar.crouchFeet = feet;
    avatar.crouchDropCurve = undefined;
    if (typeof avatar.root.traverse !== 'function') {
      return;
    }
    const bones = new Map<string, Object3DLike>();
    avatar.root.traverse((node) => {
      const candidate = node as unknown as { isBone?: boolean; name?: string };
      if (candidate.isBone !== true || typeof candidate.name !== 'string') {
        return;
      }
      const name = normalizeName(candidate.name);
      const targetQuat = KNEEL_POSE_BY_BONE.get(name);
      if (!targetQuat) {
        return;
      }
      const bone = node as Object3DLike;
      bones.set(name, bone);
      bindings.push({
        bone,
        baseQuat: getBoneQuat(bone),
        targetQuat
      });
    });
    for (const side of ['l', 'r']) {
      const foot = bones.get(`foot${side}`);
      const lowerLeg = bones.get(`lowerleg${side}`);
      if (!foot || !lowerLeg || parentOf(foot) === lowerLeg) {
        continue;
      }
      const world = convertPoint(foot, 'localToWorld', [0, 0, 0]);
      const ankleOffset = world ? convertPoint(lowerLeg, 'worldToLocal', world) : null;
      if (ankleOffset) {
        feet.push({ foot, lowerLeg, ankleOffset });
      }
    }
    if (feet.length > 0) {
      avatar.crouchDropCurve = measureCrouchDropCurve(bindings, feet);
    }
  };

  const tuplesMatch = (a: readonly number[], b?: readonly number[]) =>
    b !== undefined && a.every((value, index) => Math.abs(value - b[index]!) < 1e-9);

  const applyCrouchPose = (avatar: RemoteAvatar) => {
    const deadBlend = clamp01(Number.isFinite(avatar.deadBlend) ? (avatar.deadBlend as number) : 0);
    const blend = deadBlend > 0 ? 0 : clamp01(Number.isFinite(avatar.crouchBlend) ? (avatar.crouchBlend as number) : 0);
    const bindings = avatar.crouchBones ?? [];
    const rootBaseScale = ensureRootBaseScale(avatar);
    if (bindings.length === 0) {
      const targetScaleY = rootBaseScale.y * (1 - CROUCH_SCALE_REDUCTION * blend);
      avatar.root.scale?.set?.(rootBaseScale.x, targetScaleY, rootBaseScale.z);
      return;
    }
    avatar.root.scale?.set?.(rootBaseScale.x, rootBaseScale.y, rootBaseScale.z);
    for (const binding of bindings) {
      const current = getBoneQuat(binding.bone);
      if (!binding.sourceQuat || !tuplesMatch(current, binding.writtenQuat)) {
        binding.sourceQuat = current;
      }
      setBoneQuat(
        binding.bone,
        slerpQuat(binding.sourceQuat, binding.targetQuat ?? binding.sourceQuat, blend)
      );
      binding.writtenQuat = getBoneQuat(binding.bone);
    }
    for (const binding of avatar.crouchFeet ?? []) {
      const current = readPosition(binding.foot);
      if (!binding.sourcePos || !tuplesMatch(current, binding.writtenPos)) {
        binding.sourcePos = current;
      }
      const source = binding.sourcePos;
      const ankle = blend > 0 ? resolveAnklePosition(binding) : null;
      const next = ankle ?? source;
      binding.foot.position.set(
        source[0] + (next[0] - source[0]) * blend,
        source[1] + (next[1] - source[1]) * blend,
        source[2] + (next[2] - source[2]) * blend
      );
      binding.writtenPos = readPosition(binding.foot);
    }
  };

  const loadRiggedModel = async (url: string, skinUrl?: string) => {
    if (!modelCache.has(url)) {
      const loaderPromise = loadGltf(url);
      modelCache.set(url, loaderPromise);
    }
    const base = await modelCache.get(url)!;
    if (!base) {
      return null;
    }
    let instance: Object3DLike | null = null;
    const skeletonClone = await getSkeletonClone();
    if (skeletonClone) {
      try {
        instance = skeletonClone(base.root);
      } catch {
        instance = null;
      }
    }
    if (!instance && 'clone' in (base.root as unknown as { clone?: (deep?: boolean) => Object3DLike })) {
      const cloneFn = (base.root as unknown as { clone?: (deep?: boolean) => Object3DLike }).clone;
      if (cloneFn) {
        instance = cloneFn.call(base.root, true);
      }
    }
    if (!instance) {
      // As a last resort, fall back to a shallow clone to avoid mutating the cached root.
      instance = (base.root as unknown as { clone?: (deep?: boolean) => Object3DLike }).clone?.call(base.root, false) ?? base.root;
    }
    let root: Object3DLike = instance;
    if (three.Object3D) {
      const container = new three.Object3D() as unknown as Object3DLike;
      container.add?.(instance);
      root = container;
    }
    if (skinUrl && three.TextureLoader) {
      const loader = new three.TextureLoader();
      loader.load(
        skinUrl,
        (texture) => {
            const applyTexture = (node: Object3DLike) => {
              const anyNode = node as unknown as { material?: { map?: DataTextureLike; needsUpdate?: boolean } };
              if (anyNode.material) {
                anyNode.material.map = texture;
                anyNode.material.needsUpdate = true;
              }
            };
          if (instance.traverse) {
            instance.traverse((child) => applyTexture(child));
          } else if (instance.children) {
            const stack = [...instance.children];
            while (stack.length > 0) {
              const node = stack.shift();
              if (!node) {
                continue;
              }
              applyTexture(node);
              if (node.children) {
                stack.push(...node.children);
              }
            }
          } else {
            applyTexture(instance);
          }
        },
        undefined,
        () => {
          // ignore texture load failures
        }
      );
    }

    if (three.Box3 && three.Vector3) {
      const box = new three.Box3().setFromObject(instance);
      const size = new three.Vector3();
      box.getSize(size);
      const height = Number.isFinite(size.y) && size.y > 0 ? size.y : 0;
      if (height > 0 && instance.scale?.set) {
        const scale = BODY_HEIGHT / height;
        instance.scale.set(scale, scale, scale);
      }
      const scaledBox = new three.Box3().setFromObject(instance);
      const center = new three.Vector3();
      scaledBox.getCenter(center);
      instance.position.x -= center.x;
      instance.position.z -= center.z;
      instance.position.y -= scaledBox.min.y;
    }
    let animations = base.animations;
    if (animations.length < 3) {
      const extra = await loadAnimationClips(buildAnimationUrls(url));
      animations = mergeClips(animations, extra);
    }
    return { root, animations };
  };

  const findClip = (animations: unknown[], keywords: string[]) =>
    animations.find((clip) => {
      const name = (clip as { name?: string }).name?.toLowerCase() ?? '';
      return keywords.some((keyword) => name.includes(keyword));
    });

  const setupAnimations = (avatar: RemoteAvatar, model: { root: Object3DLike; animations: unknown[] }) => {
    avatar.mixer = undefined;
    avatar.idleAction = undefined;
    avatar.runAction = undefined;
    avatar.jumpAction = undefined;
    avatar.activeAction = undefined;
    avatar.activeState = undefined;

    if (!three.AnimationMixer || model.animations.length === 0) {
      return;
    }
    const mixer = new three.AnimationMixer(model.root) as unknown as AnimationMixerLike;
    const idleClip = findClip(model.animations, ['idle', 'stand']) ?? model.animations[0];
    const runClip = findClip(model.animations, ['run', 'walk']) ?? model.animations[0];
    // Many rigs ship without a jump clip; keep idle/run rather than playing an unrelated one.
    const jumpClip = findClip(model.animations, ['jump']);
    const idleAction = idleClip ? mixer.clipAction(idleClip) : undefined;
    const runAction = runClip ? mixer.clipAction(runClip) : undefined;
    const jumpAction = jumpClip ? mixer.clipAction(jumpClip) : undefined;
    if (idleAction) {
      idleAction.play();
    }
    avatar.mixer = mixer;
    avatar.idleAction = idleAction;
    avatar.runAction = runAction;
    avatar.jumpAction = jumpAction;
    avatar.activeAction = idleAction;
    avatar.activeState = idleAction ? 'idle' : undefined;
  };

  const setAnimationState = (avatar: RemoteAvatar, state: 'idle' | 'run' | 'jump') => {
    if (avatar.activeState === state) {
      return;
    }
    const nextAction =
      state === 'run' ? avatar.runAction : state === 'jump' ? avatar.jumpAction : avatar.idleAction;
    if (!nextAction) {
      return;
    }
    avatar.activeAction?.fadeOut?.(0.2);
    nextAction.reset?.();
    nextAction.fadeIn?.(0.2);
    nextAction.play();
    avatar.activeAction = nextAction;
    avatar.activeState = state;
  };

  const updateAimDebug = (avatar: RemoteAvatar) => {
    if (!aimDebugEnabled) {
      if (avatar.aimDebug && avatar.weapon?.remove) {
        avatar.weapon.remove(avatar.aimDebug);
      }
      avatar.aimDebug = undefined;
      return;
    }
    const weapon = avatar.weapon;
    if (!weapon) {
      return;
    }
    let debug = avatar.aimDebug;
    if (!debug) {
      debug = new three.Mesh(aimDebugGeometry, aimDebugMaterial) as unknown as Object3DLike;
      avatar.aimDebug = debug;
    }
    weapon.add?.(debug);
    const scale = weaponScaleForSlot(avatar.weaponSlot);
    const debugLength = Math.max(0.6, scale.length * 2.6);
    const debugThickness = Math.max(0.01, scale.thickness * 0.2);
    debug.scale?.set?.(debugThickness, debugThickness, debugLength);
    if (debug.position?.set) {
      debug.position.set(0, 0, -debugLength * 0.5);
    } else {
      debug.position.x = 0;
      debug.position.y = 0;
      debug.position.z = -debugLength * 0.5;
    }
  };

  const requestWeaponModel = async (avatar: RemoteAvatar, slot: number) => {
    const safeSlot = resolveWeaponSlot(slot);
    const token = (avatar.weaponLoadToken ?? 0) + 1;
    avatar.weaponLoadToken = token;
    const loaded = await loadWeaponModel(safeSlot);
    const current = avatars.get(avatar.id);
    if (!loaded || !current || current.weaponLoadToken !== token) {
      if (current && current.weaponLoadToken === token && !loaded) {
        const failures = (current.weaponLoadFailures ?? 0) + 1;
        current.weaponLoadFailures = failures;
        if (failures < 3) {
          window.setTimeout(() => {
            const retry = avatars.get(current.id);
            if (!retry || retry.weaponSlot !== safeSlot) {
              return;
            }
            void requestWeaponModel(retry, safeSlot);
          }, 1500);
        }
      }
      return;
    }
    current.weaponLoadFailures = 0;
    if (current.weaponModelKey === loaded.key) {
      return;
    }
    current.weaponModelKey = loaded.key;
    detachWeapon(current);
    if (current.aimDebug && current.weapon?.remove) {
      current.weapon.remove(current.aimDebug);
    }
    current.aimDebug = undefined;
    const offset = resolveAvatarWeaponOffset(current, safeSlot);
    const parent = attachWeapon(current.root, loaded.root, offset, current.handBone);
    current.weapon = loaded.root;
    current.weaponParent = parent;
    updateHandGripBindings(current);
    updateAimDebug(current);
  };

  const createAvatar = (
    id: string,
    slot: number,
    nowMs: number,
    offset?: WeaponOffset,
    weaponOffsetsById?: Record<string, WeaponOffset>,
    characterId?: string,
    handHint?: string
  ): RemoteAvatar => {
    const body = new three.Mesh(bodyGeometry, bodyMaterial) as unknown as Object3DLike;
    const initialOffset = resolveWeaponOffsetForSlot(slot, offset, weaponOffsetsById);
    const weapon = createWeaponMesh(slot, initialOffset);
    const weaponParent = attachWeapon(body, weapon, initialOffset, handHint);
    const profile = profiles.get(id);
    const label = profile?.nickname ?? id;
    const nameplate = createNameplate(label);
    if (nameplate) {
      body.add?.(nameplate.sprite);
    }
    scene.add(body);
    const avatar: RemoteAvatar = {
      id,
      root: body,
      weapon,
      weaponParent,
      weaponOffset: offset,
      weaponOffsetsById,
      characterId,
      handBone: handHint,
      modelUrl: undefined,
      modelCharacterId: undefined,
      nameplate: nameplate ?? undefined,
      groundOffsetY: computeGroundOffset(body),
      weaponSlot: slot,
      viewYaw: 0,
      viewPitch: 0,
      playerFlags: 0,
      crouchBlend: 0,
      health: 100,
      deadBlend: 0,
      simPosX: 0,
      simPosY: 0,
      simPosZ: 0,
      loadoutBits: 0,
      adsBlend: 0,
      sprintBlend: 0,
      reloadBlend: 0,
      overheatBlend: 0,
      handGripBlend: 0,
      triggerPull: 0,
      aimPitch: 0,
      recoilPitch: 0,
      recoilYaw: 0,
      lastSeenMs: nowMs
    };
    ensureRootBaseScale(avatar);
    updateCrouchBindings(avatar);
    updateHandGripBindings(avatar);
    applyVisibility(avatar);
    avatars.set(id, avatar);
    void requestWeaponModel(avatar, slot);
    updateAimDebug(avatar);
    return avatar;
  };

  const updateWeapon = (avatar: RemoteAvatar, slot: number) => {
    const safeSlot = resolveWeaponSlot(slot);
    if (avatar.weaponSlot === safeSlot) {
      return;
    }
    if (avatar.aimDebug && avatar.weapon?.remove) {
      avatar.weapon.remove(avatar.aimDebug);
    }
    avatar.aimDebug = undefined;
    detachWeapon(avatar);
    const offset = resolveAvatarWeaponOffset(avatar, safeSlot);
    const nextWeapon = createWeaponMesh(safeSlot, offset);
    const parent = attachWeapon(avatar.root, nextWeapon, offset, avatar.handBone);
    avatar.weapon = nextWeapon;
    // The placeholder has no model yet, even when the next weapon shares the same file.
    avatar.weaponModelKey = undefined;
    avatar.weaponParent = parent;
    avatar.weaponSlot = safeSlot;
    updateHandGripBindings(avatar);
    updateAimDebug(avatar);
    void requestWeaponModel(avatar, safeSlot);
  };

  // Geometry and materials are shared with the model cache; only per-clone GPU
  // resources may be released here.
  const disposeSkeletons = (root: Object3DLike) => {
    root.traverse?.((node) => {
      (node as unknown as { skeleton?: { dispose?: () => void } }).skeleton?.dispose?.();
    });
  };

  const removeAvatar = (avatar: RemoteAvatar) => {
    scene.remove?.(avatar.root);
    disposeSkeletons(avatar.root);
    if (avatar.nameplate) {
      const { sprite, texture } = avatar.nameplate;
      (sprite as unknown as { material?: { dispose?: () => void } }).material?.dispose?.();
      (texture as unknown as { dispose?: () => void }).dispose?.();
    }
  };

  const applyRiggedModel = (
    current: RemoteAvatar,
    model: { root: Object3DLike; animations: unknown[] },
    source: { handBone?: string; modelUrl: string; characterId: string }
  ) => {
    const prevPosition = {
      x: current.root.position?.x ?? 0,
      y: current.root.position?.y ?? 0,
      z: current.root.position?.z ?? 0
    };
    scene.remove?.(current.root);
    disposeSkeletons(current.root);
    const weapon = current.weapon;
    const nameplate = current.nameplate;
    detachWeapon(current);
    const offset = resolveAvatarWeaponOffset(current);
    const weaponParent = attachWeapon(model.root, weapon, offset, source.handBone);
    if (nameplate) {
      model.root.add?.(nameplate.sprite);
    }
    model.root.position?.set?.(prevPosition.x, prevPosition.y, prevPosition.z);
    current.root = model.root;
    current.weaponParent = weaponParent;
    current.groundOffsetY = computeGroundOffset(model.root);
    ensureRootBaseScale(current);
    updateCrouchBindings(current);
    updateHandGripBindings(current);
    setupAnimations(current, model);
    applyAvatarRootPosition(current);
    applyCrouchPose(current);
    applyDeathPose(current);
    current.modelLoading = false;
    current.modelUrl = source.modelUrl;
    current.modelCharacterId = source.characterId;
    applyNameplateVisibility(current);
    applyVisibility(current);
    scene.add(model.root);
  };

  const upsertSnapshot = (snapshot: NetworkSnapshot, nowMs = performance.now()) => {
    if (!snapshot.clientId) {
      return;
    }
    const slot = resolveWeaponSlot(snapshot.weaponSlot);
    const profile = profiles.get(snapshot.clientId);
    const entry = catalog && profile ? resolveCharacterEntry(catalog, profile.characterId) : null;
    const desiredCharacterId = profile?.characterId;
    const desiredModelUrl = entry?.modelUrl;
    const avatar =
      avatars.get(snapshot.clientId) ??
      createAvatar(
        snapshot.clientId,
        slot,
        nowMs,
        entry?.weaponOffset,
        entry?.weaponOffsetsById,
        desiredCharacterId,
        entry?.handBone
      );
    avatar.lastSeenMs = nowMs;
    avatar.simPosX = snapshot.posX;
    avatar.simPosY = snapshot.posY;
    avatar.simPosZ = snapshot.posZ;
    avatar.velocity = { x: snapshot.velX, y: snapshot.velY, z: snapshot.velZ };
    avatar.height = snapshot.posZ;
    avatar.viewYaw = decodeYawQ(snapshot.viewYawQ);
    avatar.viewPitch = decodePitchQ(snapshot.viewPitchQ);
    avatar.playerFlags = snapshot.playerFlags;
    avatar.health = Number.isFinite(snapshot.health) ? snapshot.health : 100;
    avatar.deadBlend = avatar.health <= DEAD_HEALTH_EPSILON ? 1 : 0;
    if (!Number.isFinite(avatar.crouchBlend)) {
      avatar.crouchBlend = (snapshot.playerFlags & PLAYER_FLAG_CROUCHED) !== 0 ? 1 : 0;
    }
    avatar.loadoutBits = snapshot.loadoutBits;
    updateWeapon(avatar, slot);
    applyAvatarRootPosition(avatar);
    applyDeathPose(avatar);
    if (desiredModelUrl && desiredCharacterId && avatar.characterId === desiredCharacterId) {
      const needsModel =
        avatar.modelUrl !== desiredModelUrl || avatar.modelCharacterId !== desiredCharacterId;
      if (!avatar.modelLoading && needsModel) {
        avatar.modelLoading = true;
        void (async () => {
          const model = await loadRiggedModel(desiredModelUrl, entry?.skinUrl);
          const current = avatars.get(snapshot.clientId);
          if (!model || !current || current.characterId !== desiredCharacterId) {
            if (current) {
              current.modelLoading = false;
            }
            return;
          }
          applyRiggedModel(current, model, {
            handBone: entry.handBone,
            modelUrl: desiredModelUrl,
            characterId: desiredCharacterId
          });
        })();
      }
    }
  };

  const approachBlend = (current: number, target: number, speed: number, deltaSeconds: number) => {
    const safeDelta = Math.max(0, deltaSeconds);
    const blend = 1 - Math.exp(-speed * safeDelta);
    return current + (target - current) * blend;
  };

  const resolveThirdPersonRecoilKick = (
    weapon: (typeof WEAPON_DEFS)[number],
    loadoutBits: number,
    adsAmount: number,
    shotSeq: number
  ) => {
    const cooldown = Math.max(0.05, weapon.cooldownSeconds);
    const rateFactor = Math.min(1.4, Math.max(0.6, 0.18 / cooldown));
    let pitchKick = 0.007 + weapon.damage * 0.00045;
    if (weapon.kind === 'projectile') {
      pitchKick *= 1.5;
    }
    if (weapon.fireMode === 'SEMI') {
      pitchKick *= 1.1;
    }
    pitchKick *= rateFactor;
    pitchKick *= 1 - clamp01(adsAmount) * 0.25;
    if (hasLoadoutBit(loadoutBits, LOADOUT_BITS.compensator)) {
      pitchKick *= 0.75;
    }
    if (hasLoadoutBit(loadoutBits, LOADOUT_BITS.grip)) {
      pitchKick *= 0.85;
    }
    if (hasLoadoutBit(loadoutBits, LOADOUT_BITS.suppressor)) {
      pitchKick *= 0.95;
    }
    pitchKick = Math.min(pitchKick, 0.08) * THIRD_PERSON_RECOIL_SCALE;
    let yawKick = pitchKick * 0.35;
    if (hasLoadoutBit(loadoutBits, LOADOUT_BITS.grip)) {
      yawKick *= 0.8;
    }
    const yawSign = shotSeq % 2 === 0 ? 1 : -1;
    return { pitch: pitchKick, yaw: yawKick * yawSign };
  };

  const rotateByInverse = (quat: QuaternionTuple, vector: Vec3Tuple): Vec3Tuple => {
    const [x, y, z, w] = [-quat[0], -quat[1], -quat[2], quat[3]];
    const [vx, vy, vz] = vector;
    const tx = 2 * (y * vz - z * vy);
    const ty = 2 * (z * vx - x * vz);
    const tz = 2 * (x * vy - y * vx);
    return [
      vx + w * tx + y * tz - z * ty,
      vy + w * ty + z * tx - x * tz,
      vz + w * tz + x * ty - y * tx
    ];
  };

  const axisAngleQuat = (axis: Vec3Tuple, angle: number): QuaternionTuple => {
    const s = Math.sin(angle * 0.5);
    return normalizeQuat([axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle * 0.5)]);
  };

  // Aim and recoil turn the weapon about the avatar's own right/up axes. The weapon
  // hangs off a hand bone with an arbitrary, animated orientation, so express those
  // axes in the bone's space first.
  const applyWeaponAim = (avatar: RemoteAvatar, pitchDown: number, yaw: number) => {
    let parentQuat: QuaternionTuple = [0, 0, 0, 1];
    let node: Object3DLike | null = avatar.weaponParent;
    while (node && node !== avatar.root) {
      parentQuat = multiplyQuat(getBoneQuat(node), parentQuat);
      node = parentOf(node);
    }
    const pitchQuat = axisAngleQuat(rotateByInverse(parentQuat, [1, 0, 0]), pitchDown);
    const yawQuat = axisAngleQuat(rotateByInverse(parentQuat, [0, 1, 0]), yaw);
    setBoneQuat(
      avatar.weapon,
      multiplyQuat(yawQuat, multiplyQuat(pitchQuat, getBoneQuat(avatar.weapon)))
    );
  };

  const updateWeaponPose = (avatar: RemoteAvatar, deltaSeconds: number) => {
    const weapon = avatar.weapon;
    if (!weapon || !weapon.rotation || !weapon.position) {
      return;
    }
    const weaponTag = weapon as unknown as {
      __afpsBaseRotation?: { x: number; y: number; z: number };
      __afpsBasePosition?: { x: number; y: number; z: number };
    };
    const baseRotation = weaponTag.__afpsBaseRotation;
    const basePosition = weaponTag.__afpsBasePosition;
    if (!baseRotation || !basePosition) {
      return;
    }
    const flags = avatar.playerFlags ?? 0;
    const wantsOverheat = (flags & PLAYER_FLAG_OVERHEAT) !== 0;
    const wantsReload = (flags & PLAYER_FLAG_RELOAD) !== 0 && !wantsOverheat;
    const wantsSprint = (flags & PLAYER_FLAG_SPRINT) !== 0 && !wantsReload && !wantsOverheat;
    const wantsAds = (flags & PLAYER_FLAG_ADS) !== 0 && !wantsSprint && !wantsReload && !wantsOverheat;
    avatar.adsBlend = approachBlend(avatar.adsBlend ?? 0, wantsAds ? 1 : 0, ADS_BLEND_SPEED, deltaSeconds);
    avatar.sprintBlend = approachBlend(avatar.sprintBlend ?? 0, wantsSprint ? 1 : 0, SPRINT_BLEND_SPEED, deltaSeconds);
    avatar.reloadBlend = approachBlend(avatar.reloadBlend ?? 0, wantsReload ? 1 : 0, RELOAD_BLEND_SPEED, deltaSeconds);
    avatar.overheatBlend = approachBlend(avatar.overheatBlend ?? 0, wantsOverheat ? 1 : 0, OVERHEAT_BLEND_SPEED, deltaSeconds);
    const targetPitch = avatar.viewPitch ?? 0;
    const startingPitch = Number.isFinite(avatar.aimPitch) ? (avatar.aimPitch as number) : targetPitch;
    avatar.aimPitch = approachBlend(startingPitch, targetPitch, AIM_PITCH_BLEND_SPEED, deltaSeconds);
    const recoilPitch = (avatar.recoilPitch ?? 0) * Math.exp(-RECOIL_DECAY_SPEED * Math.max(0, deltaSeconds));
    const recoilYaw = (avatar.recoilYaw ?? 0) * Math.exp(-RECOIL_DECAY_SPEED * Math.max(0, deltaSeconds));
    avatar.recoilPitch = Math.abs(recoilPitch) < 1e-4 ? 0 : recoilPitch;
    avatar.recoilYaw = Math.abs(recoilYaw) < 1e-4 ? 0 : recoilYaw;
    const scale = weaponScaleForSlot(avatar.weaponSlot);
    const lengthScale = scale.length;
    const adsBlend = avatar.adsBlend ?? 0;
    const sprintBlend = avatar.sprintBlend ?? 0;
    const reloadBlend = avatar.reloadBlend ?? 0;
    const overheatBlend = avatar.overheatBlend ?? 0;
    const adsPosX = ADS_POSE.position.x * lengthScale;
    const adsPosY = ADS_POSE.position.y * lengthScale;
    const adsPosZ = ADS_POSE.position.z * lengthScale;
    const sprintPosX = SPRINT_POSE.position.x * lengthScale;
    const sprintPosY = SPRINT_POSE.position.y * lengthScale;
    const sprintPosZ = SPRINT_POSE.position.z * lengthScale;
    const reloadPosX = RELOAD_POSE.position.x * lengthScale;
    const reloadPosY = RELOAD_POSE.position.y * lengthScale;
    const reloadPosZ = RELOAD_POSE.position.z * lengthScale;
    const overheatPosX = OVERHEAT_POSE.position.x * lengthScale;
    const overheatPosY = OVERHEAT_POSE.position.y * lengthScale;
    const overheatPosZ = OVERHEAT_POSE.position.z * lengthScale;
    const positionOffsetX =
      adsBlend * adsPosX +
      sprintBlend * sprintPosX +
      reloadBlend * reloadPosX +
      overheatBlend * overheatPosX;
    const positionOffsetY =
      adsBlend * adsPosY +
      sprintBlend * sprintPosY +
      reloadBlend * reloadPosY +
      overheatBlend * overheatPosY;
    const positionOffsetZ =
      adsBlend * adsPosZ +
      sprintBlend * sprintPosZ +
      reloadBlend * reloadPosZ +
      overheatBlend * overheatPosZ;
    const rotationOffsetX =
      adsBlend * ADS_POSE.rotation.x +
      sprintBlend * SPRINT_POSE.rotation.x +
      reloadBlend * RELOAD_POSE.rotation.x +
      overheatBlend * OVERHEAT_POSE.rotation.x;
    const rotationOffsetY =
      adsBlend * ADS_POSE.rotation.y +
      sprintBlend * SPRINT_POSE.rotation.y +
      reloadBlend * RELOAD_POSE.rotation.y +
      overheatBlend * OVERHEAT_POSE.rotation.y;
    const rotationOffsetZ =
      adsBlend * ADS_POSE.rotation.z +
      sprintBlend * SPRINT_POSE.rotation.z +
      reloadBlend * RELOAD_POSE.rotation.z +
      overheatBlend * OVERHEAT_POSE.rotation.z;
    const poseSuppression = Math.min(1, reloadBlend + overheatBlend);
    const pitchScale = Math.max(0.35, 1 - poseSuppression * 0.55 - sprintBlend * 0.2);
    const aimPitch = (avatar.aimPitch ?? 0) * pitchScale;
    const recoilPosBack = -(avatar.recoilPitch ?? 0) * RECOIL_POSITION_BACK * lengthScale;
    const recoilPosUp = (avatar.recoilPitch ?? 0) * RECOIL_POSITION_UP * lengthScale;
    weapon.position.set(
      basePosition.x + positionOffsetX,
      basePosition.y + positionOffsetY + recoilPosUp,
      basePosition.z + positionOffsetZ + recoilPosBack
    );
    weapon.rotation.x = baseRotation.x + rotationOffsetX;
    weapon.rotation.y = baseRotation.y + rotationOffsetY;
    weapon.rotation.z = baseRotation.z + rotationOffsetZ;
    // Look pitch is positive when aiming down; recoil kicks the muzzle up.
    applyWeaponAim(avatar, aimPitch - (avatar.recoilPitch ?? 0), avatar.recoilYaw ?? 0);
  };

  const setLocalClientId = (clientId: string | null) => {
    localClientId = clientId;
    for (const avatar of avatars.values()) {
      applyVisibility(avatar);
    }
  };

  const setProfile = (profile: PlayerProfile) => {
    profiles.set(profile.clientId, profile);
    const avatar = avatars.get(profile.clientId);
    const entry = catalog ? resolveCharacterEntry(catalog, profile.characterId) : null;
    if (avatar) {
      avatar.characterId = profile.characterId;
      avatar.handBone = entry?.handBone;
      avatar.weaponOffset = entry?.weaponOffset;
      avatar.weaponOffsetsById = entry?.weaponOffsetsById;
      detachWeapon(avatar);
      avatar.weaponParent = attachWeapon(
        avatar.root,
        avatar.weapon,
        resolveAvatarWeaponOffset(avatar),
        avatar.handBone
      );
      updateHandGripBindings(avatar);
      if (!avatar.weaponModelKey) {
        void requestWeaponModel(avatar, avatar.weaponSlot);
      }
      if (!avatar.nameplate) {
        const nameplate = createNameplate(profile.nickname);
        if (nameplate) {
          avatar.nameplate = nameplate;
          avatar.root.add?.(nameplate.sprite);
        }
      } else {
        updateNameplateLabel(avatar, profile.nickname);
      }
      applyNameplateVisibility(avatar);
    }
  };

  const setCatalog = (next: CharacterCatalog) => {
    catalog = next;
    for (const avatar of avatars.values()) {
      const profile = profiles.get(avatar.id);
      if (!profile) {
        continue;
      }
      const entry = resolveCharacterEntry(next, profile.characterId);
      avatar.weaponOffset = entry.weaponOffset;
      avatar.weaponOffsetsById = entry.weaponOffsetsById;
      avatar.handBone = entry.handBone;
      detachWeapon(avatar);
      avatar.weaponParent = attachWeapon(
        avatar.root,
        avatar.weapon,
        resolveAvatarWeaponOffset(avatar),
        avatar.handBone
      );
      updateHandGripBindings(avatar);
      if (!avatar.weaponModelKey) {
        void requestWeaponModel(avatar, avatar.weaponSlot);
      }
      const desiredCharacterId = profile.characterId;
      const desiredModelUrl = entry.modelUrl;
      const needsModel =
        Boolean(desiredModelUrl) &&
        (avatar.modelUrl !== desiredModelUrl || avatar.modelCharacterId !== desiredCharacterId);
      if (desiredModelUrl && !avatar.modelLoading && needsModel) {
        avatar.modelLoading = true;
        void (async () => {
          const model = await loadRiggedModel(desiredModelUrl, entry.skinUrl);
          if (!model) {
            avatar.modelLoading = false;
            return;
          }
          const current = avatars.get(avatar.id);
          if (!current || current.characterId !== profile.characterId) {
            if (current) {
              current.modelLoading = false;
            }
            return;
          }
          applyRiggedModel(current, model, {
            handBone: entry.handBone,
            modelUrl: desiredModelUrl,
            characterId: desiredCharacterId
          });
        })();
      }
    }
  };

  const setNameplatesVisible = (visible: boolean) => {
    nameplatesVisible = visible !== false;
    for (const avatar of avatars.values()) {
      applyNameplateVisibility(avatar);
    }
  };

  const update = (deltaSeconds: number) => {
    for (const avatar of avatars.values()) {
      if (avatar.mixer) {
        avatar.mixer.update(deltaSeconds);
        const isDead = (avatar.health ?? 100) <= DEAD_HEALTH_EPSILON;
        if (isDead) {
          setAnimationState(avatar, 'idle');
        } else {
          const velocity = avatar.velocity;
          const speed = velocity ? Math.hypot(velocity.x, velocity.y) : 0;
          const verticalMotion =
            (velocity ? Math.abs(velocity.z) : 0) > 0.55 || (avatar.height ?? 0) > 0.35;
          if (verticalMotion && avatar.jumpAction) {
            setAnimationState(avatar, 'jump');
          } else if (speed > 0.2) {
            setAnimationState(avatar, 'run');
          } else {
            setAnimationState(avatar, 'idle');
          }
        }
      }
      const flags = avatar.playerFlags ?? 0;
      const wantsCrouch = (flags & PLAYER_FLAG_CROUCHED) !== 0;
      const crouchBlend = Number.isFinite(avatar.crouchBlend) ? (avatar.crouchBlend as number) : (wantsCrouch ? 1 : 0);
      const isDead = (avatar.health ?? 100) <= DEAD_HEALTH_EPSILON;
      avatar.deadBlend = isDead ? 1 : 0;
      avatar.crouchBlend = approachBlend(crouchBlend, isDead ? 0 : wantsCrouch ? 1 : 0, CROUCH_BLEND_SPEED, deltaSeconds);
      const hasHandGrip = (avatar.handGripBones?.length ?? 0) > 0;
      const gripBlend = Number.isFinite(avatar.handGripBlend) ? (avatar.handGripBlend as number) : 0;
      avatar.handGripBlend = approachBlend(gripBlend, hasHandGrip ? 1 : 0, HAND_GRIP_BLEND_SPEED, deltaSeconds);
      const pull = Number.isFinite(avatar.triggerPull) ? (avatar.triggerPull as number) : 0;
      avatar.triggerPull = approachBlend(pull, 0, TRIGGER_PULL_DECAY_SPEED, deltaSeconds);
      applyAvatarRootPosition(avatar);
      applyCrouchPose(avatar);
      applyHandGripPose(avatar);
      applyDeathPose(avatar);
      updateWeaponPose(avatar, deltaSeconds);
    }
  };

  const pulseWeaponRecoil = (clientId: string, shotSeq: number, loadoutBits?: number) => {
    const avatar = avatars.get(clientId);
    if (!avatar) {
      return;
    }
    const weapon = WEAPON_DEFS[resolveWeaponSlot(avatar.weaponSlot)];
    if (!weapon) {
      return;
    }
    const bits = loadoutBits ?? avatar.loadoutBits ?? 0;
    const adsAmount = avatar.adsBlend ?? ((avatar.playerFlags ?? 0) & PLAYER_FLAG_ADS ? 1 : 0);
    const kick = resolveThirdPersonRecoilKick(weapon, bits, adsAmount, shotSeq);
    const nextPitch = Math.min(0.35, (avatar.recoilPitch ?? 0) + kick.pitch);
    const nextYaw = Math.max(-0.3, Math.min(0.3, (avatar.recoilYaw ?? 0) + kick.yaw));
    avatar.recoilPitch = nextPitch;
    avatar.recoilYaw = nextYaw;
    avatar.triggerPull = 1;
  };

  const setAimDebugEnabled = (enabled: boolean) => {
    aimDebugEnabled = enabled === true;
    for (const avatar of avatars.values()) {
      updateAimDebug(avatar);
    }
  };

  const prune = (nowMs = performance.now()) => {
    for (const [id, avatar] of avatars.entries()) {
      if (nowMs - avatar.lastSeenMs <= STALE_MS) {
        continue;
      }
      removeAvatar(avatar);
      avatars.delete(id);
      profiles.delete(id);
    }
  };

  const getDebugInfo = (clientId: string) => {
    const avatar = avatars.get(clientId);
    if (!avatar) {
      return null;
    }
    const rootPos = avatar.root.position
      ? { x: avatar.root.position.x, y: avatar.root.position.y, z: avatar.root.position.z }
      : undefined;
    let boundsCenter: { x: number; y: number; z: number } | undefined;
    let boundsSize: { x: number; y: number; z: number } | undefined;
    let centerDelta: { x: number; y: number; z: number } | undefined;
    if (three.Box3 && three.Vector3) {
      const box = new three.Box3().setFromObject(avatar.root);
      const center = new three.Vector3();
      const size = new three.Vector3();
      box.getCenter(center);
      box.getSize(size);
      boundsCenter = { x: center.x, y: center.y, z: center.z };
      boundsSize = { x: size.x, y: size.y, z: size.z };
      if (rootPos) {
        centerDelta = { x: center.x - rootPos.x, y: center.y - rootPos.y, z: center.z - rootPos.z };
      }
    }
    return {
      root: rootPos,
      boundsCenter,
      boundsSize,
      centerDelta,
      groundOffsetY: avatar.groundOffsetY
    };
  };

  const listAvatars = () => {
    return Array.from(avatars.values()).map((avatar) => ({
      id: avatar.id,
      position: avatar.root.position
        ? { x: avatar.root.position.x, y: avatar.root.position.y, z: avatar.root.position.z }
        : undefined,
      lastSeenMs: avatar.lastSeenMs,
      modelUrl: avatar.modelUrl,
      characterId: avatar.characterId
    }));
  };

  const dispose = () => {
    for (const avatar of avatars.values()) {
      removeAvatar(avatar);
    }
    avatars.clear();
    profiles.clear();
  };

  return {
    upsertSnapshot,
    setLocalClientId,
    setProfile,
    setCatalog,
    setNameplatesVisible,
    pulseWeaponRecoil,
    setAimDebugEnabled,
    update,
    prune,
    listAvatars,
    getDebugInfo,
    dispose
  };
};
