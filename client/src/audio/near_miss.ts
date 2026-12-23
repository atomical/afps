type Vec3 = { x: number; y: number; z: number };

const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const unit = (v: Vec3): Vec3 | null => {
  const length = Math.hypot(v.x, v.y, v.z);
  return length > 0.05 ? { x: v.x / length, y: v.y / length, z: v.z / length } : null;
};

/**
 * Where a passing shot should be heard: one metre from the listener, between the side it passes on and
 * the side it comes from. One metre keeps the loudness the caller asked for.
 */
export const resolveNearMissPosition = (from: Vec3, to: Vec3, listener: Vec3): Vec3 => {
  const path = sub(to, from);
  const lengthSq = path.x ** 2 + path.y ** 2 + path.z ** 2;
  const toListener = sub(listener, from);
  const t =
    lengthSq > 0
      ? Math.max(0, Math.min(1, (toListener.x * path.x + toListener.y * path.y + toListener.z * path.z) / lengthSq))
      : 0;
  const nearest = { x: from.x + path.x * t, y: from.y + path.y * t, z: from.z + path.z * t };
  const side = unit(sub(nearest, listener));
  const source = unit(sub(from, listener));
  const direction =
    unit({
      x: (side?.x ?? 0) + (source?.x ?? 0),
      y: (side?.y ?? 0) + (source?.y ?? 0),
      z: (side?.z ?? 0) + (source?.z ?? 0)
    }) ??
    source ??
    side ?? { x: 0, y: 0, z: 0 };
  return { x: listener.x + direction.x, y: listener.y + direction.y, z: listener.z + direction.z };
};
