import { AnimationMixer, LoopOnce, Quaternion, Vector3 } from 'three';
import type { AnimationAction, AnimationClip, Object3D } from 'three';
import type { WeaponHold } from '../weapons/model_catalog';

/**
 * Poses a skinned character from what the server says about a player.
 *
 * Clips supply the raw motion. On top of that the legs are solved to feet that move at the
 * player's real speed, the torso and head follow the view, and both hands hold a weapon that
 * points exactly where the player looks.
 *
 * The characters face +Z with +X on their left. "Facing" vectors below use that frame.
 */

export type AvatarMotion = {
  /** Sim velocity (z up), m/s. */
  velocity: { x: number; y: number; z: number };
  viewYaw: number;
  /** Positive looks down. */
  viewPitch: number;
  crouched: boolean;
  alive: boolean;
  ads: number;
  sprint: number;
  reload: number;
  overheat: number;
  recoilPitch: number;
  recoilYaw: number;
  /** World point the player is hanging from by a grapple rope, held in the left hand. */
  grapple?: { x: number; y: number; z: number } | null;
};

export type AvatarRig = {
  update: (deltaSeconds: number, motion: AvatarMotion) => void;
  /** Places the weapon in the right hand. The weapon must be a child of `hand`. */
  setWeapon: (weapon: Object3D | null, hold: WeaponHold, scale: number) => void;
  readonly hand: Object3D;
  readonly leftHand: Object3D;
};

const BONES = [
  'Root', 'Body', 'Abdomen', 'Torso', 'Head',
  'UpperArmL', 'LowerArmL', 'WristL', 'UpperArmR', 'LowerArmR', 'WristR',
  'UpperLegL', 'LowerLegL', 'FootL', 'UpperLegR', 'LowerLegR', 'FootR'
] as const;
type BoneName = (typeof BONES)[number];

const SIDES = ['L', 'R'] as const;
type Side = (typeof SIDES)[number];

// Speed over the ground of a planted foot in the run clips at normal playback rate, for a
// character 1.7 m tall. The four directions share it to within a few percent.
const RUN_CLIP_SPEED = 2.95;
// Below this speed the stride shrinks instead of playing in slow motion.
const FULL_STRIDE_SPEED = 1.5;
const MAX_STRIDE_SCALE = 1.15;
const MAX_NATURAL_RATE = 1.7;
const MOVING_SPEED = 0.15;
// Grounded players have a vertical speed of exactly zero.
const AIRBORNE_SPEED = 0.05;

const TURN_START = 0.85;
const TURN_STOP = 0.06;
const TURN_RATE = 7;
const TURN_STEP_HEIGHT = 0.05;

const CROUCH_HIP_DROP = 0.47;
const CROUCH_LEAN = 0.78;
const MAX_LANDING_DIP = 0.2;

// A foot this close to its lowest point is planted and must not move over the ground.
const PLANT_HEIGHT = 0.02;
const MAX_PLANT_DRIFT = 0.2;
// The run clips kick the free foot up to 0.76 m behind the player, well outside the 0.5 m that can
// be hit. A lifted foot is drawn in to this distance, and starts to be from the first one on.
const FREE_FOOT_REACH = 0.42;
const FREE_FOOT_EASE = 0.28;
const FREE_FOOT_HEIGHT = 0.1;
// Clearance the knee needs for the leg around it to stay above the ground.
const MIN_KNEE_HEIGHT = 0.13;

const PALM_FORWARD = 0.07;
const PALM_SIDE = 0.025;
const REACH_MARGIN = 0.995;

const AXIS_X = new Vector3(1, 0, 0);
const AXIS_Y = new Vector3(0, 1, 0);
const AXIS_Z = new Vector3(0, 0, 1);

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const lerp = (from: number, to: number, t: number) => from + (to - from) * t;
const wrapAngle = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
const approach = (from: number, to: number, speed: number, dt: number) =>
  to + (from - to) * Math.exp(-speed * Math.max(0, dt));

/** Quaternion whose X and Y axes point along the given perpendicular directions. */
const basis = (x: Vector3, y: Vector3) => {
  const z = x.clone().cross(y);
  const w = Math.sqrt(Math.max(0, 1 + x.x + y.y + z.z)) / 2;
  if (w > 1e-3) {
    return new Quaternion((y.z - z.y) / (4 * w), (z.x - x.z) / (4 * w), (x.y - y.x) / (4 * w), w).normalize();
  }
  const first = new Quaternion().setFromUnitVectors(AXIS_X, x);
  const second = new Quaternion().setFromUnitVectors(AXIS_Y.clone().applyQuaternion(first), y);
  return second.multiply(first).normalize();
};

// Hand bones have +Y along the fingers and +Z out of the back of the hand. The thumb is on -X
// on the right hand and +X on the left. Orientations are relative to the weapon's direction.
const RIGHT_HAND_ON_GRIP = basis(new Vector3(0, -1, 0), new Vector3(0, 0, 1));
const LEFT_FINGERS = new Vector3(-0.6, 0.15, 0.79).normalize();
const LEFT_BACK = new Vector3(0.1, -1, 0.2)
  .addScaledVector(LEFT_FINGERS, -new Vector3(0.1, -1, 0.2).dot(LEFT_FINGERS))
  .normalize();
const LEFT_HAND_ON_FOREGRIP = basis(LEFT_FINGERS.clone().cross(LEFT_BACK), LEFT_FINGERS);
// Weapon models point their barrel along -Z.
const WEAPON_TURN = new Quaternion().setFromAxisAngle(AXIS_Y, Math.PI);

/** Leg yaw (towards the right) that lets the nearest straight clip cover a diagonal. */
export const resolveLegYaw = (moveAngle: number) => {
  const size = Math.abs(moveAngle);
  const quarter = Math.PI / 4;
  const yaw = size <= quarter ? size : size >= 3 * quarter ? size - Math.PI : 2 * quarter - size;
  return Math.sign(moveAngle) * yaw;
};

export const resolveRunWeights = (moveAngle: number) => {
  const residual = moveAngle - resolveLegYaw(moveAngle);
  const forward = Math.cos(residual);
  const right = Math.sin(residual);
  const sum = Math.abs(forward) + Math.abs(right);
  return {
    forward: Math.max(0, forward) / sum,
    back: Math.max(0, -forward) / sum,
    right: Math.max(0, right) / sum,
    left: Math.max(0, -right) / sum,
    // Averaging two perpendicular strides makes a shorter one.
    stride: 1 / sum
  };
};

const findClip = (clips: AnimationClip[], names: string[]) => {
  for (const name of names) {
    const found = clips.find((clip) => clip.name.split('|').pop()!.toLowerCase() === name);
    if (found) {
      return found;
    }
  }
  return undefined;
};

/** Returns null when the model does not have the skeleton or clips this needs. */
export const createAvatarRig = (
  container: Object3D,
  clips: unknown[],
  /** Called whenever a foot comes down while the player walks, with its place in the world. */
  onFootPlant?: (point: { x: number; y: number; z: number }) => void
): AvatarRig | null => {
  const bones = {} as Record<BoneName, Object3D>;
  for (const name of BONES) {
    const bone = container.getObjectByName?.(name);
    if (!bone?.quaternion || !bone.parent) {
      return null;
    }
    bones[name] = bone;
  }
  const typedClips = clips as AnimationClip[];
  const idleClip = findClip(typedClips, ['idle_gun', 'idle']);
  const runClip = findClip(typedClips, ['run']);
  const deathClip = findClip(typedClips, ['death']);
  if (!idleClip || !runClip || !deathClip) {
    return null;
  }

  const mixer = new AnimationMixer(container);
  const createAction = (clip: AnimationClip) => {
    const action = mixer.clipAction(clip);
    action.play();
    action.setEffectiveWeight(0);
    return action;
  };
  const idle = createAction(idleClip);
  const death = createAction(deathClip);
  death.setLoop(LoopOnce, 1);
  death.clampWhenFinished = true;
  const forward = createAction(runClip);
  const runs: Record<'forward' | 'back' | 'left' | 'right', AnimationAction> = {
    forward,
    back: forward,
    left: forward,
    right: forward
  };
  (['back', 'left', 'right'] as const).forEach((key) => {
    const clip = findClip(typedClips, [`run_${key}`]);
    if (clip) {
      runs[key] = createAction(clip);
    }
  });

  // Rotations and points are chained through the parents directly. Going through world matrices
  // would mean rebuilding and decomposing them after every bone that moves.
  const worldQuat = (bone: Object3D) => {
    const result = bone.quaternion.clone();
    for (let node = bone.parent; node; node = node.parent) {
      result.premultiply(node.quaternion);
    }
    return result;
  };
  const toWorld = (space: Object3D, point: Vector3) => {
    for (let node: Object3D | null = space; node; node = node.parent) {
      point.multiply(node.scale).applyQuaternion(node.quaternion).add(node.position);
    }
    return point;
  };
  const toLocal = (space: Object3D, point: Vector3): Vector3 => {
    if (space.parent) {
      toLocal(space.parent, point);
    }
    return point.sub(space.position).applyQuaternion(space.quaternion.clone().invert()).divide(space.scale);
  };
  const worldPos = (bone: Object3D) => toWorld(bone.parent!, bone.position.clone());
  const setWorldQuat = (bone: Object3D, quat: Quaternion) => {
    bone.quaternion.copy(worldQuat(bone.parent!).invert().multiply(quat)).normalize();
  };
  const setWorldPos = (bone: Object3D, position: Vector3) => {
    bone.position.copy(toLocal(bone.parent!, position.clone()));
  };
  const rotateWorld = (bone: Object3D, rotation: Quaternion) =>
    setWorldQuat(bone, rotation.clone().multiply(worldQuat(bone)));

  const bindFacing = worldQuat(container).invert();
  const relativeBind = (bone: Object3D) => bindFacing.clone().multiply(worldQuat(bone));
  const torsoBind = relativeBind(bones.Torso);
  const abdomenBind = relativeBind(bones.Abdomen);
  const headBind = relativeBind(bones.Head);
  const footBind = { L: relativeBind(bones.FootL), R: relativeBind(bones.FootR) };

  // The foot bones hang off the root, so the end of the shin has to be found from the bind pose.
  const ankleOffsets = {} as Record<Side, Vector3>;
  SIDES.forEach((side) => {
    ankleOffsets[side] = toLocal(bones[`LowerLeg${side}`], worldPos(bones[`Foot${side}`]));
  });
  const wristOffsets = {
    L: bones.WristL.position.clone(),
    R: bones.WristR.position.clone()
  };

  // The mixer only writes values that changed, so it has to find its own output again next frame.
  const animated = BONES.map((name) => ({
    bone: bones[name],
    quaternion: bones[name].quaternion.clone(),
    position: bones[name].position.clone()
  }));

  const solveLimb = (
    upper: Object3D,
    lower: Object3D,
    endOffset: Vector3,
    target: Vector3,
    pole: Vector3,
    minJointY = -Infinity
  ) => {
    const start = worldPos(upper);
    const joint = worldPos(lower);
    const end = toWorld(lower, endOffset.clone());
    const upperLength = joint.distanceTo(start);
    const lowerLength = end.distanceTo(joint);
    const direction = target.clone().sub(start);
    const distance = clamp(
      direction.length(),
      Math.abs(upperLength - lowerLength) + 1e-3,
      (upperLength + lowerLength) * REACH_MARGIN
    );
    direction.normalize();
    const along = (upperLength ** 2 - lowerLength ** 2 + distance ** 2) / (2 * distance);
    const bend = pole.clone().addScaledVector(direction, -pole.dot(direction)).normalize();
    const nextJoint = start.clone().addScaledVector(direction, along);
    const bendLength = Math.sqrt(Math.max(0, upperLength ** 2 - along ** 2));
    // The joint can turn about the line from start to end, so turn it up as far as it has to be.
    const up = AXIS_Y.clone().addScaledVector(direction, -direction.y);
    const neededUp = (minJointY - nextJoint.y) / Math.max(1e-6, bendLength * up.length());
    up.normalize();
    if (bend.dot(up) < neededUp) {
      const side = bend.clone().addScaledVector(up, -bend.dot(up)).normalize();
      const cosine = Math.min(1, neededUp);
      bend.copy(up).multiplyScalar(cosine).addScaledVector(side, Math.sqrt(1 - cosine * cosine));
    }
    nextJoint.addScaledVector(bend, bendLength);
    const reached = start.clone().addScaledVector(direction, distance);
    const swing = new Quaternion();
    rotateWorld(
      upper,
      swing.setFromUnitVectors(joint.sub(start).normalize(), nextJoint.clone().sub(start).normalize())
    );
    const movedEnd = toWorld(lower, endOffset.clone());
    rotateWorld(
      lower,
      swing.setFromUnitVectors(
        movedEnd.sub(nextJoint).normalize(),
        reached.clone().sub(nextJoint).normalize()
      )
    );
    return reached;
  };

  // Lowest point of each foot over a run cycle.
  let footFloor = Infinity;
  forward.setEffectiveWeight(1);
  for (let i = 0; i < 20; i += 1) {
    forward.time = (i / 20) * runClip.duration;
    mixer.update(0);
    footFloor = Math.min(footFloor, worldPos(bones.FootL).y - container.position.y);
  }
  forward.setEffectiveWeight(0);
  const plants = {
    L: { point: null as Vector3 | null, drift: new Vector3() },
    R: { point: null as Vector3 | null, drift: new Vector3() }
  };

  let phase = 0;
  let idleTime = 0;
  let deathTime = 0;
  let deathBlend = 0;
  let wasAlive = true;
  let moveBlend = 0;
  let moveAngle = 0;
  let crouch = 0;
  let air = 0;
  let airShape = 0;
  let landingDip = 0;
  let landingSpeed = 0;
  let fallSpeed = 0;
  let wasAirborne = false;
  let bodyYaw: number | null = null;
  let turning = 0;
  let turnPhase = 0;
  let leanForward = 0;
  let leanRight = 0;
  let reloadTime = 0;
  let roping = 0;
  const ropeDirection = new Vector3(0, 1, 0);

  let handScale = 1;
  for (let node: Object3D | null = bones.WristR; node; node = node.parent) {
    handScale *= node.scale.x;
  }
  let weapon: Object3D | null = null;
  let hold: WeaponHold | null = null;
  let weaponScale = 1;

  const setWeapon: AvatarRig['setWeapon'] = (nextWeapon, nextHold, scale) => {
    weapon = nextWeapon;
    hold = nextHold;
    weaponScale = scale * handScale;
    if (!nextWeapon) {
      return;
    }
    // Where the weapon's origin is from the wrist, first in the weapon's facing frame.
    const offset = new Vector3(...nextHold.grip)
      .multiplyScalar(-weaponScale)
      .applyQuaternion(WEAPON_TURN)
      .add(new Vector3(PALM_SIDE, 0, PALM_FORWARD));
    const toHand = RIGHT_HAND_ON_GRIP.clone().invert();
    nextWeapon.position.copy(offset.applyQuaternion(toHand).divideScalar(handScale));
    nextWeapon.quaternion.copy(toHand.multiply(WEAPON_TURN));
  };

  const reset = () => {
    deathTime = 0;
    deathBlend = 0;
    moveBlend = 0;
    crouch = 0;
    air = 0;
    landingDip = 0;
    landingSpeed = 0;
    fallSpeed = 0;
    wasAirborne = false;
    bodyYaw = null;
    leanForward = 0;
    leanRight = 0;
  };

  const update: AvatarRig['update'] = (deltaSeconds, motion) => {
    const dt = clamp(Number.isFinite(deltaSeconds) ? deltaSeconds : 0, 0, 0.1);
    if (motion.alive && !wasAlive) {
      reset();
    }
    wasAlive = motion.alive;

    const { velocity, viewYaw } = motion;
    const speed = motion.alive ? Math.hypot(velocity.x, velocity.y) : 0;
    const sin = Math.sin(viewYaw);
    const cos = Math.cos(viewYaw);
    const speedForward = velocity.x * sin - velocity.y * cos;
    const speedRight = velocity.x * cos + velocity.y * sin;
    const moving = speed > MOVING_SPEED;
    const airborne = motion.alive && Math.abs(velocity.z) > AIRBORNE_SPEED;

    if (moving) {
      const target = Math.atan2(speedRight, speedForward);
      moveAngle =
        moveBlend < 0.05 ? target : wrapAngle(moveAngle + wrapAngle(target - moveAngle) * (1 - Math.exp(-18 * dt)));
    }
    moveBlend = approach(moveBlend, clamp(speed / FULL_STRIDE_SPEED, 0, 1), 16, dt);
    roping = approach(roping, motion.alive && motion.grapple ? 1 : 0, 20, dt);
    crouch = approach(crouch, motion.alive && motion.crouched ? 1 : 0, 14, dt);
    air = approach(air, airborne ? 1 : 0, airborne ? 14 : 22, dt);
    airShape = approach(airShape, clamp((velocity.z + 2) / 7, 0, 1), 10, dt);
    if (airborne) {
      fallSpeed = Math.max(0, -velocity.z);
    } else if (wasAirborne) {
      landingSpeed += fallSpeed * 0.45;
    }
    wasAirborne = airborne;
    // A stiff, well damped spring; the hips dip and come back up.
    const stiffness = 260;
    const damping = 28;
    landingSpeed += (-stiffness * landingDip - damping * landingSpeed) * dt;
    landingDip = clamp(landingDip + landingSpeed * dt, -0.02, MAX_LANDING_DIP);
    leanForward = approach(leanForward, clamp(speedForward * 0.018, -0.12, 0.3), 9, dt);
    leanRight = approach(leanRight, clamp(speedRight * 0.012, -0.2, 0.2), 9, dt);

    // Standing still, the feet stay put until the view has turned far enough to need a step.
    if (bodyYaw === null || moving || airborne || !motion.alive) {
      const offset = bodyYaw === null ? 0 : wrapAngle(bodyYaw - viewYaw);
      bodyYaw = motion.alive ? viewYaw + approach(offset, 0, 14, dt) : (bodyYaw ?? viewYaw);
      turning = 0;
    } else {
      const offset = wrapAngle(viewYaw - bodyYaw);
      if (Math.abs(offset) > TURN_START) {
        turning = 1;
      } else if (Math.abs(offset) < TURN_STOP) {
        turning = 0;
      }
      if (turning) {
        // Fast spins must not leave the legs behind.
        const rate = TURN_RATE * Math.max(1, Math.abs(offset) / TURN_START);
        bodyYaw += clamp(offset, -rate * dt, rate * dt);
        bodyYaw = viewYaw - clamp(wrapAngle(viewYaw - bodyYaw), -1.4, 1.4);
      }
    }
    turnPhase = turning ? turnPhase + dt * 2.6 : 0;

    const weights = resolveRunWeights(moveAngle);
    const naturalSpeed = RUN_CLIP_SPEED * weights.stride;
    const strideScale = clamp(speed / (naturalSpeed * MAX_NATURAL_RATE), 1, MAX_STRIDE_SCALE);
    const strideSpeed = naturalSpeed * strideScale * Math.max(0.05, clamp(speed / FULL_STRIDE_SPEED, 0, 1));
    const cycle = Object.entries(runs).reduce(
      (sum, [key, action]) => sum + action.getClip().duration * weights[key as keyof typeof runs],
      0
    );
    // Legs keep only a little of their run in the air.
    phase = (phase + (dt * (speed / strideSpeed) * (1 - air * 0.85)) / cycle) % 1;
    idleTime = (idleTime + dt) % idleClip.duration;
    if (!motion.alive) {
      deathTime = Math.min(deathTime + dt, deathClip.duration - 1e-3);
      deathBlend = approach(deathBlend, 1, 16, dt);
      if (deathBlend > 0.995) {
        deathBlend = 1;
      }
    }

    const living = 1 - deathBlend;
    const actionWeights = new Map<AnimationAction, number>();
    const addWeight = (action: AnimationAction, weight: number) =>
      actionWeights.set(action, (actionWeights.get(action) ?? 0) + weight);
    addWeight(idle, living * (1 - moveBlend));
    addWeight(death, deathBlend);
    for (const key of ['forward', 'back', 'left', 'right'] as const) {
      addWeight(runs[key], living * moveBlend * weights[key]);
      runs[key].time = phase * runs[key].getClip().duration;
    }
    actionWeights.forEach((weight, action) => action.setEffectiveWeight(weight));
    idle.time = idleTime;
    death.time = deathTime;

    animated.forEach((entry) => {
      entry.bone.quaternion.copy(entry.quaternion);
      entry.bone.position.copy(entry.position);
    });
    mixer.update(0);
    animated.forEach((entry) => {
      entry.quaternion.copy(entry.bone.quaternion);
      entry.position.copy(entry.bone.position);
    });

    if (living <= 0) {
      return;
    }

    const facing = worldQuat(container);
    const legYaw = resolveLegYaw(moveAngle) * moveBlend;
    const legTurn = -legYaw - wrapAngle(bodyYaw - viewYaw);
    const legFacing = facing.clone().multiply(new Quaternion().setFromAxisAngle(AXIS_Y, legTurn * living));
    // About the player's own axis; the root bone sits a little in front of it.
    const legRotation = new Quaternion().setFromAxisAngle(AXIS_Y, legTurn * living);
    const rootOffset = worldPos(bones.Root).sub(container.position).applyQuaternion(legRotation);
    rotateWorld(bones.Root, legRotation);
    setWorldPos(bones.Root, rootOffset.add(container.position));

    // Hips.
    const still = 1 - moveBlend;
    const drop = (crouch * CROUCH_HIP_DROP + landingDip * (1 - crouch * 0.6)) * living;
    const hips = worldPos(bones.Body);
    hips.y -= drop;
    hips.add(new Vector3(0, 0, -0.1 * crouch * living).applyQuaternion(legFacing));

    // Feet, relative to the ground point under the player.
    const ground = container.position.clone();
    const travel = new Vector3(0, 0, 1).applyQuaternion(facing);
    if (moving) {
      travel.set(velocity.x / speed, 0, velocity.y / speed);
    }
    const feet = {} as Record<Side, { position: Vector3; rotation: Quaternion }>;
    SIDES.forEach((side) => {
      const sign = side === 'L' ? 1 : -1;
      const foot = bones[`Foot${side}`];
      const position = worldPos(foot).sub(ground);
      const along = position.x * travel.x + position.z * travel.z;
      position.addScaledVector(travel, along * (strideScale - 1) * moveBlend * living);
      let toeDown = 0;
      if (turning) {
        const step = Math.sin((turnPhase + (side === 'L' ? 0 : 0.5)) * Math.PI * 2);
        position.y += Math.max(0, step) * TURN_STEP_HEIGHT * living;
      }
      // Crouched and still: one foot back on its toes.
      const kneel = crouch * still * living;
      const local = position.clone().applyQuaternion(legFacing.clone().invert());
      local.z += kneel * (side === 'L' ? 0.1 : -0.2);
      local.x += kneel * sign * 0.03;
      if (side === 'R') {
        local.y += kneel * 0.1;
        toeDown += kneel * 0.6;
      }
      // Low hips leave no room for the high back kick of a run.
      local.y = lerp(local.y, footFloor + (local.y - footFloor) * 0.4, crouch * moveBlend * living);
      const plant = plants[side];
      const world = local.clone().applyQuaternion(legFacing).add(ground);
      const planted = moving && air < 0.3 && position.y < footFloor + PLANT_HEIGHT;
      if (planted && plant.point) {
        plant.drift.set(plant.point.x - world.x, 0, plant.point.z - world.z);
      } else {
        plant.drift.multiplyScalar(Math.exp(-16 * dt));
      }
      if (plant.drift.length() > MAX_PLANT_DRIFT) {
        plant.drift.setLength(MAX_PLANT_DRIFT);
      }
      world.add(plant.drift);
      if (planted && !plant.point) {
        onFootPlant?.({ x: world.x, y: ground.y, z: world.z });
      }
      plant.point = planted ? (plant.point ?? world.clone()) : null;
      if (plant.point && plant.drift.length() >= MAX_PLANT_DRIFT) {
        plant.point.copy(world);
      }
      local.copy(world.sub(ground).applyQuaternion(legFacing.clone().invert()));
      const lifted = clamp((local.y - footFloor - PLANT_HEIGHT) / FREE_FOOT_HEIGHT, 0, 1) * moveBlend * living;
      const reachOut = Math.hypot(local.x, local.z);
      if (lifted > 0 && reachOut > FREE_FOOT_EASE) {
        const room = FREE_FOOT_REACH - FREE_FOOT_EASE;
        const drawnIn = FREE_FOOT_EASE + room * Math.tanh((reachOut - FREE_FOOT_EASE) / room);
        const scale = lerp(1, drawnIn / reachOut, lifted);
        local.x *= scale;
        local.z *= scale;
      }
      const flight = air * living;
      const airTarget =
        side === 'L'
          ? new Vector3(0.1, lerp(0.08, 0.3, airShape), lerp(-0.06, -0.26, airShape))
          : new Vector3(-0.1, lerp(0.2, 0.42, airShape), lerp(0.18, 0.12, airShape));
      local.lerp(airTarget, flight * 0.85);
      toeDown += flight * (side === 'L' ? lerp(0.35, 0.9, airShape) : 0.35);
      const pitch = new Quaternion().setFromAxisAngle(AXIS_X.clone().applyQuaternion(legFacing), toeDown);
      // The low feet of a crouched walk have no room for the steep toes of a run.
      const flat = legFacing.clone().multiply(footBind[side]);
      feet[side] = {
        position: local.applyQuaternion(legFacing).add(ground),
        rotation: pitch.multiply(worldQuat(foot).slerp(flat, 0.7 * crouch * moveBlend * living))
      };
    });
    setWorldPos(bones.Body, hips);

    // Legs.
    SIDES.forEach((side) => {
      const sign = side === 'L' ? 1 : -1;
      const pole = new Vector3(sign * (0.12 + crouch * lerp(0.23, 0.9, moveBlend)), 0, 1).applyQuaternion(legFacing);
      const foot = bones[`Foot${side}`];
      const { position, rotation } = feet[side];
      const reached = solveLimb(
        bones[`UpperLeg${side}`],
        bones[`LowerLeg${side}`],
        ankleOffsets[side],
        position,
        pole,
        ground.y + MIN_KNEE_HEIGHT
      );
      setWorldPos(foot, reached);
      setWorldQuat(foot, rotation);
    });

    // Torso and head.
    const pitch = clamp(motion.viewPitch, -1.5, 1.5);
    const pistol = hold?.stance === 'pistol';
    const ready = clamp(motion.sprint + motion.reload + motion.overheat, 0, 1);
    const blade = lerp(pistol ? 0.12 : 0.5, 0.2, motion.sprint);
    const lean = crouch * CROUCH_LEAN + landingDip * 0.8 + leanForward + pitch * lerp(0.32, 0.18, crouch);
    const turned = facing
      .clone()
      .multiply(new Quaternion().setFromAxisAngle(AXIS_Z, leanRight))
      .multiply(new Quaternion().setFromAxisAngle(AXIS_X, lean));
    const bladed = (amount: number) =>
      turned.clone().multiply(new Quaternion().setFromAxisAngle(AXIS_Y, -blade * amount));
    const follow = (bone: Object3D, target: Quaternion, amount: number) =>
      setWorldQuat(bone, worldQuat(bone).slerp(target, amount * living));
    follow(bones.Abdomen, bladed(0.4).multiply(abdomenBind), 0.55);
    follow(bones.Torso, bladed(1).multiply(torsoBind), 0.85);
    const view = facing.clone().multiply(new Quaternion().setFromAxisAngle(AXIS_X, pitch));
    const gaze = facing.clone().multiply(new Quaternion().setFromAxisAngle(AXIS_X, pitch * 0.85));
    follow(bones.Head, gaze.multiply(headBind), 0.95);

    if (!weapon || !hold) {
      return;
    }

    // The weapon follows the view exactly unless it is being carried, reloaded or vented.
    reloadTime = motion.reload > 0.05 ? reloadTime + dt : 0;
    const carry =
      1 - clamp(motion.sprint, 0, 1) * (1 - clamp(motion.reload + motion.overheat, 0, 1));
    const sprintAmount = 1 - carry;
    const aim = view
      .clone()
      .multiply(
        new Quaternion().setFromAxisAngle(
          AXIS_Y,
          sprintAmount * (pistol ? 0.35 : 0.75) + motion.recoilYaw * (1 - ready) + motion.reload * 0.25
        )
      )
      .multiply(
        new Quaternion().setFromAxisAngle(
          AXIS_X,
          sprintAmount * (0.55 - pitch * 0.6) -
            motion.recoilPitch -
            motion.reload * 0.35 +
            motion.overheat * 0.3
        )
      )
      .multiply(new Quaternion().setFromAxisAngle(AXIS_Z, motion.reload * 0.35));
    const shoulder = worldPos(bones.UpperArmR);
    const eye = worldPos(bones.Head).add(new Vector3(0, 0.07, 0));
    const hipGrip = pistol ? new Vector3(0.1, -0.03, 0.36) : new Vector3(0.05, -0.1, 0.2);
    const grip = shoulder.clone().add(hipGrip.applyQuaternion(view));
    const sightGrip = eye.add(
      new Vector3(0, -(hold.sight - hold.grip[1]) * weaponScale, pistol ? 0.38 : 0.2).applyQuaternion(view)
    );
    grip.lerp(sightGrip, motion.ads * (pistol ? 0.75 : 0.55) * (1 - ready));
    grip.add(new Vector3(0.03, -0.08, -0.03).multiplyScalar(sprintAmount).applyQuaternion(facing));
    grip.add(new Vector3(0, 0, -motion.recoilPitch * 0.4).applyQuaternion(aim));

    const handRotation = aim.clone().multiply(RIGHT_HAND_ON_GRIP);
    const toWrist = new Vector3(-PALM_SIDE, 0, -PALM_FORWARD);
    const elbowR = new Vector3(-0.55, -1, -0.25).applyQuaternion(facing);
    const drive = (side: Side, wrist: Vector3, rotation: Quaternion, pole: Vector3) => {
      const upper = bones[`UpperArm${side}`];
      const lower = bones[`LowerArm${side}`];
      const hand = bones[`Wrist${side}`];
      const from = [upper.quaternion.clone(), lower.quaternion.clone(), hand.quaternion.clone()];
      const reached = solveLimb(upper, lower, wristOffsets[side], wrist, pole);
      setWorldQuat(hand, rotation);
      if (living < 1) {
        [upper, lower, hand].forEach((bone, index) => bone.quaternion.copy(from[index]!.slerp(bone.quaternion, living)));
      }
      return reached;
    };
    const wristR = drive('R', grip.clone().add(toWrist.clone().applyQuaternion(aim)), handRotation, elbowR);
    grip.copy(wristR).sub(toWrist.applyQuaternion(aim));

    // Support hand: as far along the weapon as this arm can reach.
    const leftRotation = aim.clone().multiply(LEFT_HAND_ON_FOREGRIP);
    const toLeftWrist = LEFT_FINGERS.clone()
      .multiplyScalar(-0.075)
      .addScaledVector(LEFT_BACK, 0.025)
      .applyQuaternion(aim);
    const alongWeapon = (point: readonly [number, number, number]) =>
      new Vector3(...point)
        .sub(new Vector3(...hold!.grip))
        .multiplyScalar(weaponScale)
        .applyQuaternion(WEAPON_TURN)
        .applyQuaternion(aim)
        .add(grip)
        .add(toLeftWrist);
    const near = alongWeapon([hold.support[0], hold.support[1], hold.grip[2]]);
    const support = alongWeapon(hold.support);
    const shoulderL = worldPos(bones.UpperArmL);
    const reach =
      (worldPos(bones.LowerArmL).distanceTo(shoulderL) +
        wristOffsets.L.length() * handScale) *
      REACH_MARGIN;
    if (support.distanceTo(shoulderL) > reach && near.distanceTo(shoulderL) < reach) {
      const line = support.clone().sub(near);
      const from = near.clone().sub(shoulderL);
      const a = line.lengthSq();
      const b = 2 * from.dot(line);
      const c = from.lengthSq() - reach ** 2;
      support.copy(near).addScaledVector(line, (-b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a));
    }
    if (motion.reload > 0) {
      // Down to the belt for a magazine and back up.
      const belt = worldPos(bones.Body).add(new Vector3(0.2, 0.12, 0.1).applyQuaternion(facing));
      const swap = 0.5 - 0.5 * Math.cos(reloadTime * Math.PI * 2 * 1.1);
      support.lerp(belt, swap * motion.reload);
    }
    if (motion.grapple) {
      ropeDirection.set(motion.grapple.x, motion.grapple.y, motion.grapple.z).sub(shoulderL).normalize();
    }
    if (roping > 0.01) {
      // Let go of the weapon and hold the rope, arm stretched towards where it is attached.
      support.lerp(shoulderL.clone().addScaledVector(ropeDirection, reach * 0.9), roping);
      const fingers = AXIS_Y.clone().applyQuaternion(leftRotation);
      leftRotation.premultiply(
        new Quaternion().slerp(new Quaternion().setFromUnitVectors(fingers, ropeDirection), roping)
      );
    }
    drive('L', support, leftRotation, new Vector3(0.45, -1, 0).applyQuaternion(facing));
  };

  return { update, setWeapon, hand: bones.WristR, leftHand: bones.WristL };
};
