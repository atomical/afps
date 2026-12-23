import type { AudioManager } from '../audio/manager';
import { AbilityKind } from '../net/protocol';
import { SIM_CONFIG } from '../sim/config';
import type { MaterialLike, MeshLike, SceneLike, ThreeLike } from '../types';

type Vec3 = { x: number; y: number; z: number };

const ROPE_THICKNESS = 0.035;
const DASH_SECONDS = 0.3;
const DASH_LENGTH = 2.4;
const DASH_STREAKS = [
  { side: -0.32, height: 0.35 },
  { side: 0.3, height: 0.6 },
  { side: -0.24, height: 0.95 },
  { side: 0.34, height: 1.2 },
  { side: 0, height: 1.55 }
];
const SHOCKWAVE_SECONDS = 0.4;
const MAX_EFFECTS = 16;

export interface Rope {
  hand: Vec3;
  anchor: Vec3;
}

type Effect = { age: number; duration: number; meshes: MeshLike[]; animate: (progress: number) => void };

/** Draws grapple ropes, dashes and shockwaves. Positions use three axes, yaw is the sim's. */
export const createAbilityFx = (three: ThreeLike, parent: SceneLike) => {
  const extras = three as unknown as {
    MeshBasicMaterial?: new (params: object) => MaterialLike;
    SphereGeometry?: new (radius: number, width: number, height: number) => object;
    DoubleSide?: unknown;
  };
  const createMaterial = (color: number, opacity: number): MaterialLike => {
    const material = extras.MeshBasicMaterial
      ? new extras.MeshBasicMaterial({ color })
      : new three.MeshToonMaterial({ color });
    if (opacity < 1) {
      Object.assign(material, { transparent: true, opacity, depthWrite: false, side: extras.DoubleSide });
    }
    return material;
  };

  let box: object | null = null;
  let sphere: object | null = null;
  let ropeMaterial: MaterialLike | null = null;
  const ropes: MeshLike[] = [];
  let effects: Effect[] = [];

  const createMesh = (geometry: object, material: MaterialLike) => {
    const mesh = new three.Mesh(geometry as never, material as never) as unknown as MeshLike;
    parent.add(mesh);
    return mesh;
  };
  const boxGeometry = () => (box ??= new three.BoxGeometry(1, 1, 1) as unknown as object);

  /** Stretches a unit box between two points. */
  const stretch = (mesh: MeshLike, from: Vec3, to: Vec3, thickness: number) => {
    const dir = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
    const length = Math.hypot(dir.x, dir.y, dir.z);
    mesh.rotation.order = 'YXZ';
    mesh.rotation.y = Math.atan2(dir.x, dir.z);
    mesh.rotation.x = -Math.asin(length > 0 ? Math.max(-1, Math.min(1, dir.y / length)) : 0);
    mesh.scale?.set(thickness, thickness, Math.max(1e-3, length));
    mesh.position.set((from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2);
  };

  const finish = (effect: Effect) => {
    for (const mesh of effect.meshes) {
      parent.remove?.(mesh);
      (mesh as unknown as { material?: { dispose?: () => void } }).material?.dispose?.();
    }
  };
  const start = (effect: Omit<Effect, 'age'>) => {
    if (effects.length >= MAX_EFFECTS) {
      finish(effects.shift()!);
    }
    effect.animate(0);
    effects.push({ ...effect, age: 0 });
  };

  return {
    /** Ropes to show this frame; the others disappear. */
    setRopes: (next: readonly Rope[]) => {
      next.forEach((rope, index) => {
        ropeMaterial ??= createMaterial(0xd9c08a, 1);
        const mesh = (ropes[index] ??= createMesh(boxGeometry(), ropeMaterial));
        mesh.visible = true;
        stretch(mesh, rope.hand, rope.anchor, ROPE_THICKNESS);
      });
      for (let i = next.length; i < ropes.length; i += 1) {
        ropes[i]!.visible = false;
      }
    },
    /** Streaks that shoot ahead from where the dash started. */
    dash: (feet: Vec3, yaw: number) => {
      const material = createMaterial(0xbfe6ff, 0.75) as MaterialLike & { opacity: number };
      const forward = { x: Math.sin(yaw), z: -Math.cos(yaw) };
      const meshes = DASH_STREAKS.map(() => createMesh(boxGeometry(), material));
      start({
        duration: DASH_SECONDS,
        meshes,
        animate: (progress) => {
          material.opacity = 0.75 * (1 - progress);
          const head = DASH_LENGTH * (1 - (1 - progress) ** 3);
          const tail = DASH_LENGTH * progress * 0.8 - 0.5;
          DASH_STREAKS.forEach(({ side, height }, index) => {
            const at = (along: number): Vec3 => ({
              x: feet.x + forward.x * along - forward.z * side,
              y: feet.y + height,
              z: feet.z + forward.z * along + forward.x * side
            });
            stretch(meshes[index]!, at(tail), at(head), 0.03);
          });
        }
      });
    },
    /** A bubble that grows to exactly the radius the shockwave reaches. */
    shockwave: (center: Vec3) => {
      if (!extras.SphereGeometry) {
        return;
      }
      sphere ??= new extras.SphereGeometry(1, 32, 16);
      const material = createMaterial(0x9fd8ff, 0.35) as MaterialLike & { opacity: number };
      const mesh = createMesh(sphere, material);
      mesh.position.set(center.x, center.y, center.z);
      start({
        duration: SHOCKWAVE_SECONDS,
        meshes: [mesh],
        animate: (progress) => {
          const radius = SIM_CONFIG.shockwaveRadius * Math.max(0.05, 1 - (1 - progress) ** 2);
          mesh.scale?.set(radius, radius, radius);
          material.opacity = 0.35 * (1 - progress);
        }
      });
    },
    update: (deltaSeconds: number) => {
      effects = effects.filter((effect) => {
        effect.age += Math.max(0, deltaSeconds);
        if (effect.age >= effect.duration) {
          finish(effect);
          return false;
        }
        effect.animate(effect.age / effect.duration);
        return true;
      });
    },
    clear: () => {
      effects.forEach(finish);
      effects = [];
      ropes.forEach((mesh) => {
        mesh.visible = false;
      });
    }
  };
};

export type AbilityFx = ReturnType<typeof createAbilityFx>;

export interface AbilityUse {
  ability: AbilityKind;
  /** The feet for a dash, the centre of the blast for a shockwave. */
  position: Vec3;
  yaw: number;
}

/** Shows and sounds someone's ability. In first person the streaks of a dash would only cross the camera. */
export const playAbility = (
  fx: AbilityFx,
  audio: Pick<AudioManager, 'playPositional'>,
  { ability, position, yaw }: AbilityUse,
  firstPerson: boolean
) => {
  if (ability === AbilityKind.Dash) {
    if (!firstPerson) {
      fx.dash(position, yaw);
    }
    const chest = { x: position.x, y: position.y + 1, z: position.z };
    audio.playPositional('fx:dash', chest, { group: 'sfx', volume: firstPerson ? 0.35 : 0.8 });
  } else if (ability === AbilityKind.Shockwave) {
    fx.shockwave(position);
    audio.playPositional('fx:shockwave', position, { group: 'sfx', volume: firstPerson ? 0.7 : 1 });
  }
};

/** A point fixed to the view, in metres to the right, up and ahead of the eye. Pitch is positive looking down. */
export const offsetFromView = (
  eye: Vec3,
  yaw: number,
  pitch: number,
  offset: { right: number; up: number; forward: number }
): Vec3 => {
  const forward = { x: Math.sin(yaw) * Math.cos(pitch), y: -Math.sin(pitch), z: -Math.cos(yaw) * Math.cos(pitch) };
  const right = { x: Math.cos(yaw), y: 0, z: Math.sin(yaw) };
  const up = {
    x: -right.z * forward.y,
    y: right.z * forward.x - right.x * forward.z,
    z: right.x * forward.y
  };
  return {
    x: eye.x + right.x * offset.right + up.x * offset.up + forward.x * offset.forward,
    y: eye.y + right.y * offset.right + up.y * offset.up + forward.y * offset.forward,
    z: eye.z + right.z * offset.right + up.z * offset.up + forward.z * offset.forward
  };
};

/** Where a rope held in the left hand starts for the player looking through the camera. */
export const FIRST_PERSON_ROPE_HAND = { right: -0.3, up: -0.32, forward: 0.55 };
