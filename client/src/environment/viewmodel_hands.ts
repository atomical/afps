import {
  BufferGeometry,
  Color,
  CylinderGeometry,
  Euler,
  Float32BufferAttribute,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  OctahedronGeometry,
  Quaternion,
  Vector3
} from 'three';
import { ConvexGeometry } from 'three/examples/jsm/geometries/ConvexGeometry.js';
import type { HandPlacement, WeaponModelSpec } from '../weapons/model_catalog';

// The hands are built in metres, as if held in front of the camera, and scaled into the gun's units at the end.
// Handle space: +Y runs up the handle towards the gun, -Z towards the muzzle, and the palm is on +X (right hand).

const SKIN = new Color(0xf2b795);
const SLEEVE = new Color(0x4a7192);
const CUFF = new Color(0x34526c);

const FINGER_RADIUS = 0.0095;
const FINGER_SPACING = 0.0185;
const WRIST_RADIUS = 0.021;
const CUFF_LENGTH = 0.022;
// Long enough to leave the bottom of the view from every gun.
const SLEEVE_LENGTH = 0.42;

const HANDS_FLAG = 'isViewmodelHands';

type Ball = { at: Vector3; radius: number };
type Part = { geometry: BufferGeometry; color: Color };
type Hand = { parts: Part[]; wrist: Vector3 };

const ball = (x: number, y: number, z: number, radius = FINGER_RADIUS): Ball => ({
  at: new Vector3(x, y, z),
  radius
});

const BALL_POINTS = (() => {
  const positions = new OctahedronGeometry(1, 1).getAttribute('position');
  const unique = new Map<string, Vector3>();
  for (let i = 0; i < positions.count; i += 1) {
    const point = new Vector3().fromBufferAttribute(positions, i);
    unique.set(
      point
        .toArray()
        .map((value) => value.toFixed(3))
        .join(),
      point
    );
  }
  return [...unique.values()];
})();

/** Smallest faceted solid around a set of balls. */
const hull = (balls: Ball[], color = SKIN): Part => ({
  geometry: new ConvexGeometry(
    balls.flatMap(({ at, radius }) =>
      BALL_POINTS.map((point) => point.clone().multiplyScalar(radius).add(at))
    )
  ),
  color
});

/** A finger: one solid per bone, meeting at the joints. */
const chain = (joints: Ball[]): Part[] =>
  joints.slice(1).map((joint, i) => hull([joints[i]!, joint]));

const tube = (
  from: Vector3,
  to: Vector3,
  fromRadius: number,
  toRadius: number,
  color: Color
): Part => {
  const axis = to.clone().sub(from);
  const geometry = new CylinderGeometry(toRadius, fromRadius, axis.length(), 8).toNonIndexed();
  const turn = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis.normalize());
  geometry.applyMatrix4(
    new Matrix4().compose(from.clone().add(to).multiplyScalar(0.5), turn, new Vector3(1, 1, 1))
  );
  return { geometry, color };
};

/** A right hand closed around an upright handle. The first finger reaches for the trigger if there is one. */
const wrapHand = (halfWidth: number, halfDepth: number, onTrigger: boolean): Hand => {
  const w = halfWidth + FINGER_RADIUS;
  const d = halfDepth + FINGER_RADIUS;
  const top = FINGER_SPACING * 1.5;
  const knuckle = d * 0.3;
  const parts: Part[] = [];
  for (let i = 0; i < 4; i += 1) {
    const y = top - i * FINGER_SPACING;
    const radius = FINGER_RADIUS * (i === 3 ? 0.88 : 1);
    parts.push(
      ...(i === 0 && onTrigger
        ? chain([
            ball(w + 0.003, y, knuckle, FINGER_RADIUS * 1.1),
            ball(w + 0.002, y + 0.006, -d - 0.004),
            ball(0.002, y + 0.006, -d - 0.016, FINGER_RADIUS * 0.88)
          ])
        : chain([
            ball(w + 0.003, y, knuckle, radius * 1.1),
            ball(w, y, -d + 0.004, radius),
            ball(-w + 0.004, y, -d, radius),
            ball(-w, y, -d + 0.022, radius * 0.88)
          ]))
    );
  }
  const wrist = new Vector3(w * 0.5, -0.008, d + 0.055);
  parts.push(
    hull([
      ball(w + 0.003, top, knuckle, 0.0115),
      ball(w + 0.002, -top, knuckle, 0.0105),
      ball(w * 0.3, top, d + 0.008, 0.012),
      ball(w * 0.4, -top, d + 0.008, 0.0115),
      { at: wrist, radius: WRIST_RADIUS }
    ]),
    ...chain([
      ball(w * 0.3, 0.014, d + 0.024, 0.0145),
      ball(-w, top + 0.004, d * 0.55, 0.0115),
      ball(-w - 0.001, top + 0.005, -d * 0.35, 0.01),
      ball(-w, top + 0.002, -d * 0.35 - 0.02, 0.0085)
    ])
  );
  return { parts, wrist };
};

/** A left hand, palm up, under a fore-end whose underside is at the origin. */
const cradleHand = (halfWidth: number, height: number): Hand => {
  const w = halfWidth + FINGER_RADIUS;
  // Fingertips close over a thin barrel and lie flat against the side of a deep one.
  const reach = Math.min(height, 0.036);
  const tipX = height < 0.036 ? w * 0.55 : w;
  const parts: Part[] = [];
  for (let i = 0; i < 4; i += 1) {
    const z = (i - 1.5) * FINGER_SPACING;
    const radius = FINGER_RADIUS * (i === 3 ? 0.88 : 1);
    parts.push(
      ...chain([
        ball(halfWidth * 0.4, -0.012, z, radius * 1.1),
        ball(w, 0.002, z, radius),
        ball(w, reach * 0.6, z, radius),
        ball(tipX, reach + 0.006, z, radius * 0.88)
      ])
    );
  }
  const wrist = new Vector3(-halfWidth * 0.5 - 0.012, -0.03, 0.075);
  parts.push(
    hull([
      ball(halfWidth * 0.4, -0.013, -1.5 * FINGER_SPACING, 0.0115),
      ball(halfWidth * 0.4, -0.013, 1.5 * FINGER_SPACING, 0.0115),
      ball(-halfWidth * 0.7, -0.013, -0.012, 0.0115),
      ball(-halfWidth * 0.8, -0.015, 0.035, 0.013),
      { at: wrist, radius: WRIST_RADIUS }
    ]),
    ...chain([
      ball(-halfWidth * 0.7, -0.014, 0.024, 0.0145),
      ball(-w - 0.001, 0.002, -0.004, 0.0115),
      ball(-w, reach * 0.6, -0.022, 0.01),
      ball(-tipX, reach + 0.004, -0.034, 0.0085)
    ])
  );
  return { parts, wrist };
};

const buildHand = (
  placement: HandPlacement,
  side: 'trigger' | 'support',
  scale: number
): Part[] => {
  const { hold } = placement;
  const hand =
    hold.kind === 'wrap'
      ? wrapHand(hold.halfWidth * scale, hold.halfDepth * scale, side === 'trigger')
      : cradleHand(hold.halfWidth * scale, hold.height * scale);
  // The wrapping hand is modelled as a right hand and the cradling one as a left hand.
  const isMirrored = (hold.kind === 'wrap') !== (side === 'trigger');
  const toGun = new Matrix4().compose(
    new Vector3(...placement.at).multiplyScalar(scale),
    new Quaternion().setFromEuler(new Euler(-(placement.tilt ?? 0), 0, 0)),
    new Vector3(isMirrored ? -1 : 1, 1, 1)
  );
  for (const { geometry } of hand.parts) {
    geometry.applyMatrix4(toGun);
    if (isMirrored) {
      flipWinding(geometry);
    }
  }
  const wrist = hand.wrist.clone().applyMatrix4(toGun);
  const arm = new Vector3(...placement.arm).normalize();
  const along = (distance: number) => wrist.clone().addScaledVector(arm, distance);
  return [
    ...hand.parts,
    tube(wrist, along(0.05), WRIST_RADIUS * 0.97, 0.024, SKIN),
    tube(along(0.03), along(0.03 + CUFF_LENGTH), 0.034, 0.035, CUFF),
    tube(along(0.03 + CUFF_LENGTH), along(SLEEVE_LENGTH), 0.032, 0.05, SLEEVE)
  ];
};

const flipWinding = (geometry: BufferGeometry) => {
  const positions = geometry.getAttribute('position');
  const a = new Vector3();
  const b = new Vector3();
  for (let i = 0; i < positions.count; i += 3) {
    a.fromBufferAttribute(positions, i);
    b.fromBufferAttribute(positions, i + 1);
    positions.setXYZ(i, b.x, b.y, b.z);
    positions.setXYZ(i + 1, a.x, a.y, a.z);
  }
};

const mergeParts = (parts: Part[], scale: number) => {
  const positions: number[] = [];
  const colors: number[] = [];
  for (const { geometry, color } of parts) {
    const source = geometry.getAttribute('position');
    for (let i = 0; i < source.count; i += 1) {
      positions.push(source.getX(i) * scale, source.getY(i) * scale, source.getZ(i) * scale);
      colors.push(color.r, color.g, color.b);
    }
  }
  const merged = new BufferGeometry();
  merged.setAttribute('position', new Float32BufferAttribute(positions, 3));
  merged.setAttribute('color', new Float32BufferAttribute(colors, 3));
  merged.computeVertexNormals();
  return merged;
};

/**
 * The player's hands and sleeves for one gun, as a single mesh in the space of the gun model. Every call makes its
 * own geometry and material, so they can be disposed of with the gun.
 */
export const createViewmodelHands = ({ hands, viewmodel }: WeaponModelSpec) => {
  const parts = [
    ...buildHand(hands.trigger, 'trigger', viewmodel.scale),
    ...(hands.support ? buildHand(hands.support, 'support', viewmodel.scale) : [])
  ];
  const mesh = new Mesh(
    mergeParts(parts, 1 / viewmodel.scale),
    new MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 })
  );
  mesh.name = 'viewmodel-hands';
  mesh.userData[HANDS_FLAG] = true;
  return mesh;
};

/** Whether a node is the hands and not the gun, for code that measures the gun. */
export const isViewmodelHands = (node: unknown) =>
  Boolean((node as { userData?: Record<string, unknown> }).userData?.[HANDS_FLAG]);
