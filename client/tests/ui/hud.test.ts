import { describe, expect, it, vi } from 'vitest';
import { createHudOverlay } from '../../src/ui/hud';

describe('hud overlay', () => {
  it('creates overlay elements and updates state', () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="app"></div>';
    const hud = createHudOverlay(document);

    expect(hud.element.className).toContain('hud-overlay');
    expect(document.querySelector('#app')?.firstElementChild).toBe(hud.element);

    const lock = hud.element.querySelector('.hud-lock');
    const sensitivity = hud.element.querySelector('.hud-sensitivity');
    const health = hud.element.querySelector('.hud-health');
    const healthBarLabel = hud.element.querySelector('.hud-healthbar-label');
    const healthBarFill = hud.element.querySelector('.hud-healthbar-fill') as HTMLElement | null;
    const ammo = hud.element.querySelector('.hud-ammo');
    const score = hud.element.querySelector('.hud-score');
    const weapon = hud.element.querySelector('.hud-weapon');
    const cooldown = hud.element.querySelector('.hud-weapon-cooldown');
    const abilities = hud.element.querySelector('.hud-abilities');
    const dashCooldown = hud.element.querySelector('.hud-ability-dash');
    const shieldCooldown = hud.element.querySelector('.hud-ability-shield');
    const shockwaveCooldown = hud.element.querySelector('.hud-ability-shockwave');
    const hitmarker = hud.element.querySelector('.hud-hitmarker');

    expect(lock?.textContent).toContain('Click to lock');
    expect(sensitivity?.textContent).toContain('--');
    expect(health?.textContent).toContain('--');
    expect(healthBarLabel?.textContent).toContain('--');
    expect(healthBarFill?.style.width).toBe('0%');
    expect(ammo?.textContent).toContain('--');
    expect(score?.textContent).toContain('--');
    expect(weapon?.textContent).toContain('Weapon 1');
    expect(cooldown?.textContent).toContain('--');
    expect(abilities).not.toBeNull();
    expect(dashCooldown?.textContent).toContain('Dash');
    expect(dashCooldown?.textContent).toContain('--');
    expect(shieldCooldown?.textContent).toContain('Shield');
    expect(shieldCooldown?.textContent).toContain('--');
    expect(shockwaveCooldown?.textContent).toContain('Shockwave');
    expect(shockwaveCooldown?.textContent).toContain('--');
    expect(hitmarker?.classList.contains('is-active')).toBe(false);

    hud.setLockState('locked');
    expect(hud.element.dataset.lock).toBe('locked');
    expect(lock?.textContent).toContain('Locked');

    hud.setLockState('unsupported');
    expect(hud.element.dataset.lock).toBe('unsupported');
    expect(lock?.textContent).toContain('Unsupported');

    hud.setSensitivity(0.004);
    expect(sensitivity?.textContent).toContain('0.004');

    hud.setVitals({ health: 88, ammo: Infinity });
    expect(health?.textContent).toContain('88');
    expect(healthBarLabel?.textContent).toContain('88');
    expect(healthBarFill?.style.width).toBe('88%');
    expect(ammo?.textContent).toContain('INF');

    hud.setScore({ kills: 2, deaths: 1 });
    expect(score?.textContent).toContain('2');
    expect(score?.textContent).toContain('1');

    hud.setWeapon(1, 'Launcher');
    expect(weapon?.textContent).toContain('Weapon 2');
    expect(weapon?.textContent).toContain('Launcher');

    const magazine = document.querySelector<HTMLElement>('.hud-magazine');
    expect(magazine?.textContent).toBe('--Launcher');
    hud.setMagazine({ ammo: 6, low: true });
    expect(magazine?.textContent).toBe('6Launcher');
    expect(magazine?.dataset.low).toBe('true');
    hud.setMagazine({ ammo: 6, low: true, reloading: true });
    expect(magazine?.textContent).toBe('6Reloading');
    expect(magazine?.dataset).toMatchObject({ low: 'false', reloading: 'true' });
    hud.setWeapon(2, 'Rifle');
    expect(magazine?.textContent).toBe('6Reloading');
    hud.setMagazine({ ammo: 30 });
    expect(magazine?.textContent).toBe('30Rifle');

    hud.setWeaponCooldown(0.5);
    expect(cooldown?.textContent).toContain('0.50');

    hud.setWeaponCooldown(0);
    expect(cooldown?.textContent).toContain('Ready');

    hud.setAbilityCooldowns({ dash: 1.25, shockwave: 0, shieldCooldown: 0.5 });
    expect(dashCooldown?.textContent).toContain('1.25');
    expect(shieldCooldown?.textContent).toContain('0.50');
    expect(shockwaveCooldown?.textContent).toContain('Ready');

    hud.setAbilityCooldowns({ shieldActive: true, shieldTimer: 0.2 });
    expect(shieldCooldown?.textContent).toContain('Active');

    hud.triggerHitmarker(true);
    expect(hitmarker?.classList.contains('is-active')).toBe(true);
    expect(hitmarker?.classList.contains('is-kill')).toBe(true);
    // A kill stays up longer than a hit, and a hit right after it does not cut it short.
    hud.triggerHitmarker(false);
    vi.advanceTimersByTime(300);
    expect(hitmarker?.classList.contains('is-kill')).toBe(true);
    vi.advanceTimersByTime(200);
    expect(hitmarker?.classList.contains('is-active')).toBe(false);
    hud.triggerHitmarker(false, true);
    expect(hitmarker?.className).toContain('is-shielded');
    expect(hitmarker?.className).not.toContain('is-kill');
    vi.advanceTimersByTime(150);
    expect(hitmarker?.className).not.toMatch(/is-/);
    hud.triggerHitmarker(true);

    hud.dispose();
    expect(document.querySelector('.hud-overlay')).toBeNull();
    vi.useRealTimers();
  });

  it('falls back to body when container is missing', () => {
    document.body.innerHTML = '';
    const hud = createHudOverlay(document, 'missing');

    expect(document.body.contains(hud.element)).toBe(true);

    hud.dispose();
  });
});
