import type { DataTextureLike, MaterialLike, MeshLike, Object3DLike, ThreeLike } from '../types';
import { generateImpactTexture, generateMuzzleFlashTexture, type TexturePixels } from '../rendering/procedural_textures';
import type { Vec3 } from './clip';

/** Short-lived replay effects in three axes. Separate from the live pools so neither can disturb the other. */
export interface ReplayFx {
  tracer: (from: Vec3, to: Vec3) => void;
  muzzleFlash: (position: Vec3, dir: Vec3, size: number) => void;
  impact: (position: Vec3, normal: Vec3, size: number, ttl: number) => void;
  /** Shows a projectile for this frame only. */
  projectile: (position: Vec3) => void;
  update: (deltaSeconds: number) => void;
  clear: () => void;
}

const TRACER_TTL = 0.08;
const TRACER_THICKNESS = 0.02;
const FLASH_TTL = 0.06;
const PROJECTILE_SIZE = 0.12;
const MAX_PER_KIND = 24;

type Pooled = { mesh: MeshLike; ttl: number };

const orientAlong = (object: Object3DLike, dir: Vec3) => {
  const length = Math.hypot(dir.x, dir.y, dir.z) || 1;
  object.rotation.order = 'YXZ';
  object.rotation.y = -Math.atan2(dir.x, -dir.z);
  object.rotation.x = Math.asin(Math.max(-1, Math.min(1, dir.y / length)));
};

export const createReplayFx = (three: ThreeLike, parent: Object3DLike): ReplayFx => {
  const extras = three as unknown as {
    MeshBasicMaterial?: new (params: { color: number }) => MaterialLike;
    AdditiveBlending?: unknown;
    DoubleSide?: unknown;
  };
  const unlitMaterial = (color: number): MaterialLike =>
    extras.MeshBasicMaterial ? new extras.MeshBasicMaterial({ color }) : new three.MeshToonMaterial({ color });
  const spriteMaterial = (pixels: TexturePixels, color: number): MaterialLike => {
    const texture: DataTextureLike = new three.DataTexture(pixels.data, pixels.width, pixels.height);
    texture.minFilter = three.NearestFilter;
    texture.magFilter = three.NearestFilter;
    texture.colorSpace = three.SRGBColorSpace;
    texture.needsUpdate = true;
    const material = unlitMaterial(color);
    Object.assign(material, { map: texture, transparent: true, depthWrite: false });
    if (extras.AdditiveBlending !== undefined) {
      Object.assign(material, { blending: extras.AdditiveBlending });
    }
    if (extras.DoubleSide !== undefined) {
      Object.assign(material, { side: extras.DoubleSide });
    }
    return material;
  };

  // Meshes are created on demand, reused oldest first, and never exceed the cap.
  const createPool = (create: () => MeshLike) => {
    const items: Pooled[] = [];
    let next = 0;
    return {
      items,
      take: (ttl: number) => {
        let entry = items.find((item) => item.ttl <= 0);
        if (!entry && items.length < MAX_PER_KIND) {
          entry = { mesh: create(), ttl: 0 };
          items.push(entry);
          parent.add?.(entry.mesh);
        }
        entry ??= items[next++ % items.length]!;
        entry.ttl = ttl;
        entry.mesh.visible = true;
        return entry.mesh;
      }
    };
  };

  const planeGeometry = new three.PlaneGeometry(1, 1);
  const flashMaterial = spriteMaterial(generateMuzzleFlashTexture({ seed: 0xabc001 }), 0xffffff);
  const impactMaterial = spriteMaterial(generateImpactTexture({ seed: 0x110001 }), 0xffe2b0);
  const tracerGeometry = new three.BoxGeometry(TRACER_THICKNESS, TRACER_THICKNESS, 1);
  const tracerMaterial = unlitMaterial(0xffd27d);
  const projectileGeometry = new three.BoxGeometry(PROJECTILE_SIZE, PROJECTILE_SIZE, PROJECTILE_SIZE);
  const projectileMaterial = new three.MeshToonMaterial({ color: 0xf2d9a1 });
  const tracers = createPool(() => new three.Mesh(tracerGeometry, tracerMaterial));
  const flashes = createPool(() => new three.Mesh(planeGeometry, flashMaterial));
  const impacts = createPool(() => new three.Mesh(planeGeometry, impactMaterial));
  const projectiles = createPool(() => new three.Mesh(projectileGeometry, projectileMaterial));
  const pools = [tracers, flashes, impacts, projectiles];

  return {
    tracer: (from, to) => {
      const dir = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
      const mesh = tracers.take(TRACER_TTL);
      orientAlong(mesh, dir);
      mesh.scale?.set(1, 1, Math.hypot(dir.x, dir.y, dir.z));
      mesh.position.set((from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2);
    },
    muzzleFlash: (position, dir, size) => {
      const mesh = flashes.take(FLASH_TTL);
      orientAlong(mesh, dir);
      mesh.scale?.set(size, size, 1);
      mesh.position.set(position.x, position.y, position.z);
    },
    impact: (position, normal, size, ttl) => {
      const offset = 0.01 / (Math.hypot(normal.x, normal.y, normal.z) || 1);
      const mesh = impacts.take(ttl);
      orientAlong(mesh, normal);
      mesh.scale?.set(size, size, 1);
      mesh.position.set(position.x + normal.x * offset, position.y + normal.y * offset, position.z + normal.z * offset);
    },
    projectile: (position) => {
      projectiles.take(1).position.set(position.x, position.y, position.z);
    },
    update: (deltaSeconds) => {
      for (const pool of pools) {
        for (const item of pool.items) {
          if (item.ttl > 0) {
            item.ttl -= pool === projectiles ? 1 : deltaSeconds;
            item.mesh.visible = item.ttl > 0;
          }
        }
      }
    },
    clear: () => {
      for (const pool of pools) {
        for (const item of pool.items) {
          item.ttl = 0;
          item.mesh.visible = false;
        }
      }
    }
  };
};
