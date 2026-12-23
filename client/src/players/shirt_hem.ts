import type { Object3D, SkinnedMesh } from 'three';

// In the shipped models a shirt ends exactly where the trousers begin, at hip height. As soon as the hips
// bend, the two part and the inside of the waistband shows. A slightly longer, wider hem covers the join.
const HIP_HEIGHT = { min: 0.9, max: 1.15 };
const CHEST_HEIGHT = 1.3;
const HEM_BAND = 0.06;
const HEM_DROP = 0.05;
const HEM_FLARE = 0.03;

/** Lengthens the shirt of a character model. Clones share geometry, so each one is changed only once. */
export const extendShirtHem = (root: Object3D) => {
  root.traverse?.((node) => {
    const mesh = node as SkinnedMesh;
    const position = mesh.isSkinnedMesh ? mesh.geometry.getAttribute('position') : null;
    if (!position || mesh.geometry.userData.hemExtended) {
      return;
    }
    mesh.geometry.userData.hemExtended = true;
    let bottom = Infinity;
    let top = -Infinity;
    for (let i = 0; i < position.count; i += 1) {
      bottom = Math.min(bottom, position.getY(i));
      top = Math.max(top, position.getY(i));
    }
    if (bottom < HIP_HEIGHT.min || bottom > HIP_HEIGHT.max || top < CHEST_HEIGHT) {
      return;
    }
    const rim: number[] = [];
    let centerX = 0;
    let centerZ = 0;
    for (let i = 0; i < position.count; i += 1) {
      if (position.getY(i) < bottom + HEM_BAND) {
        rim.push(i);
        centerX += position.getX(i);
        centerZ += position.getZ(i);
      }
    }
    centerX /= rim.length;
    centerZ /= rim.length;
    for (const i of rim) {
      const [x, y, z] = [position.getX(i), position.getY(i), position.getZ(i)];
      const amount = Math.min(1, (1.5 * (bottom + HEM_BAND - y)) / HEM_BAND);
      const outwards = HEM_FLARE / (Math.hypot(x - centerX, z - centerZ) || 1);
      position.setXYZ(
        i,
        x + (x - centerX) * outwards * amount,
        y - HEM_DROP * amount,
        z + (z - centerZ) * outwards * amount
      );
    }
    position.needsUpdate = true;
  });
};
