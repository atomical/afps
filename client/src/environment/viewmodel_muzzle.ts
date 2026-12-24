import type { CameraLike, Object3DLike } from '../types';
import { isViewmodelHands } from './viewmodel_hands';

type Vec3 = { x: number; y: number; z: number };
type VectorLike = Vec3 & { set: (x: number, y: number, z: number) => unknown };
type MuzzleNode = {
  geometry?: { getAttribute?: (name: string) => PositionAttribute | undefined };
  updateMatrixWorld?: (force?: boolean) => void;
  localToWorld?: (vector: VectorLike) => unknown;
  worldToLocal?: (vector: VectorLike) => unknown;
};
type PositionAttribute = {
  count: number;
  getX: (index: number) => number;
  getY: (index: number) => number;
  getZ: (index: number) => number;
};

// Share of the gun's length that counts as the front face of the barrel.
const FRONT_FACE_FRACTION = 0.02;

/** Centre of the front (-Z) face of a gun model in the space of its root. */
export const findMuzzleLocal = (root: Object3DLike, scratch: VectorLike): Vec3 | null => {
  const rootNode = root as unknown as MuzzleNode;
  if (!root.traverse || !rootNode.updateMatrixWorld || !rootNode.worldToLocal) {
    return null;
  }
  rootNode.updateMatrixWorld(true);
  const points: Vec3[] = [];
  let front = Infinity;
  let back = -Infinity;
  root.traverse((child) => {
    const node = child as unknown as MuzzleNode;
    const positions = node.geometry?.getAttribute?.('position');
    if (!positions || !node.localToWorld || isViewmodelHands(child)) {
      return;
    }
    for (let i = 0; i < positions.count; i += 1) {
      scratch.set(positions.getX(i), positions.getY(i), positions.getZ(i));
      node.localToWorld(scratch);
      rootNode.worldToLocal!(scratch);
      points.push({ x: scratch.x, y: scratch.y, z: scratch.z });
      front = Math.min(front, scratch.z);
      back = Math.max(back, scratch.z);
    }
  });
  const limit = front + (back - front) * FRONT_FACE_FRACTION;
  const face = points.filter((point) => point.z <= limit);
  if (face.length === 0) {
    return null;
  }
  const middle = (values: number[]) => (Math.min(...values) + Math.max(...values)) / 2;
  return { x: middle(face.map((p) => p.x)), y: middle(face.map((p) => p.y)), z: front };
};

/** World position of a root-local point for the camera pose of the frame being built. */
export const viewmodelPointToWorld = (
  camera: CameraLike,
  root: Object3DLike,
  local: Vec3,
  scratch: VectorLike
): Vec3 => {
  (camera as unknown as MuzzleNode).updateMatrixWorld?.(true);
  scratch.set(local.x, local.y, local.z);
  (root as unknown as MuzzleNode).localToWorld?.(scratch);
  return { x: scratch.x, y: scratch.y, z: scratch.z };
};

/** Line from the gun's muzzle to where the shot ended, or null if the gun reaches past that point. */
export const resolveViewmodelTracer = (muzzle: Vec3, end: Vec3, shotDir: Vec3) => {
  const delta = { x: end.x - muzzle.x, y: end.y - muzzle.y, z: end.z - muzzle.z };
  const length = Math.hypot(delta.x, delta.y, delta.z);
  const ahead = delta.x * shotDir.x + delta.y * shotDir.y + delta.z * shotDir.z;
  if (!(length > 0) || !(ahead > 0)) {
    return null;
  }
  return {
    dir: { x: delta.x / length, y: delta.y / length, z: delta.z / length },
    length
  };
};
