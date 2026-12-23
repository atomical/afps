import { describe, expect, it, vi } from 'vitest';
import { createWasmPredictionSim } from '../../src/sim/wasm_adapter';

const makeSim = () => ({
  step: vi.fn(),
  getState: vi.fn(() => ({
    x: 1,
    y: -2,
    z: 0.5,
    velX: 0.5,
    velY: -0.5,
    velZ: 1,
    dashCooldown: 0.25,
    crouched: false,
    eyeHeight: 1.6,
    shieldCooldown: 0.4,
    shieldTimer: 1.2,
    shockwaveCooldown: 0.5
  })),
  setState: vi.fn(),
  reset: vi.fn(),
  saveAbilities: vi.fn(),
  restoreAbilities: vi.fn(),
  setConfig: vi.fn(),
  setColliders: vi.fn(),
  dispose: vi.fn()
});

describe('createWasmPredictionSim', () => {
  it('adapts wasm sim to prediction interface', () => {
    const sim = makeSim();
    const adapter = createWasmPredictionSim(sim);

    adapter.setConfig({
      moveSpeed: 5,
      sprintMultiplier: 2,
      accel: 50,
      friction: 8,
      gravity: 30,
      jumpVelocity: 7.5,
      dashImpulse: 12,
      dashCooldown: 0.5,
      grappleMaxDistance: 20,
      grapplePullStrength: 25,
      grappleDamping: 4,
      grappleCooldown: 1,
      grappleMinAttachNormalY: 0.2,
      grappleRopeSlack: 0.5,
      shieldDuration: 2,
      shieldCooldown: 5,
      shieldDamageMultiplier: 0.4,
      shockwaveRadius: 6,
      shockwaveImpulse: 10,
      shockwaveCooldown: 6,
      shockwaveDamage: 10,
      arenaHalfSize: 25,
      playerRadius: 0.5,
      playerHeight: 1.7,
      obstacleMinX: -1,
      obstacleMaxX: 1,
      obstacleMinY: -1,
      obstacleMaxY: 1
    });
    adapter.setState(3, 4, 2, 1, -1, 0.25, 0.15);
    adapter.setColliders([
      { id: 1, minX: -1, minY: -1, minZ: 0, maxX: 1, maxY: 1, maxZ: 2, surfaceType: 3 }
    ]);
    adapter.step(
      { moveX: 1, moveY: -1, sprint: true, jump: true, dash: true, grapple: true, shield: false, shockwave: false },
      0.016
    );

    expect(sim.setConfig).toHaveBeenCalledWith({
      moveSpeed: 5,
      sprintMultiplier: 2,
      accel: 50,
      friction: 8,
      gravity: 30,
      jumpVelocity: 7.5,
      dashImpulse: 12,
      dashCooldown: 0.5,
      grappleMaxDistance: 20,
      grapplePullStrength: 25,
      grappleDamping: 4,
      grappleCooldown: 1,
      grappleMinAttachNormalY: 0.2,
      grappleRopeSlack: 0.5,
      shieldDuration: 2,
      shieldCooldown: 5,
      shieldDamageMultiplier: 0.4,
      shockwaveRadius: 6,
      shockwaveImpulse: 10,
      shockwaveCooldown: 6,
      shockwaveDamage: 10,
      arenaHalfSize: 25,
      playerRadius: 0.5,
      playerHeight: 1.7,
      obstacleMinX: -1,
      obstacleMaxX: 1,
      obstacleMinY: -1,
      obstacleMaxY: 1
    });
    expect(sim.setColliders).toHaveBeenCalledWith([
      { id: 1, minX: -1, minY: -1, minZ: 0, maxX: 1, maxY: 1, maxZ: 2, surfaceType: 3 }
    ]);
    expect(sim.setState).toHaveBeenCalledWith(3, 4, 2, 1, -1, 0.25, 0.15);
    expect(sim.step).toHaveBeenCalledWith(
      {
        moveX: 1,
        moveY: -1,
        sprint: true,
        jump: true,
        dash: true,
        grapple: true,
        shield: false,
        shockwave: false,
        crouch: false,
        viewYaw: 0,
        viewPitch: 0
      },
      0.016
    );
    expect(adapter.getState()).toEqual({
      x: 1,
      y: -2,
      z: 0.5,
      velX: 0.5,
      velY: -0.5,
      velZ: 1,
      dashCooldown: 0.25,
      crouched: false,
      eyeHeight: 1.6,
      shockwaveCooldown: 0.5,
      shieldTimer: 1.2,
      shieldCooldown: 0.4,
      shieldActive: true
    });

    adapter.reset();
    expect(sim.reset).toHaveBeenCalled();
  });

  it('forwards ability slots and the crouched flag', () => {
    const sim = makeSim();
    const adapter = createWasmPredictionSim(sim);

    adapter.saveAbilities(7);
    adapter.restoreAbilities(9);
    adapter.setState(1, 2, 3, 0, 0, 0, 0, true);

    expect(sim.saveAbilities).toHaveBeenCalledWith(7);
    expect(sim.restoreAbilities).toHaveBeenCalledWith(9);
    expect(sim.setState).toHaveBeenCalledWith(1, 2, 3, 0, 0, 0, 0, true);
  });

  it('clamps non-finite shield timers', () => {
    const sim = makeSim();
    sim.getState = vi.fn(() => ({
      x: 0,
      y: 0,
      z: 0,
      velX: 0,
      velY: 0,
      velZ: 0,
      dashCooldown: 0,
      crouched: false,
      eyeHeight: 1.6,
      shieldCooldown: Number.POSITIVE_INFINITY,
      shieldTimer: Number.NaN,
      shockwaveCooldown: 0
    }));

    const adapter = createWasmPredictionSim(sim);
    expect(adapter.getState()).toEqual({
      x: 0,
      y: 0,
      z: 0,
      velX: 0,
      velY: 0,
      velZ: 0,
      dashCooldown: 0,
      crouched: false,
      eyeHeight: 1.6,
      shockwaveCooldown: 0,
      shieldTimer: 0,
      shieldCooldown: 0,
      shieldActive: false
    });
  });
});
