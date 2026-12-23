import { DAMAGE_DIRECTION_SECTORS, DAMAGE_DIRECTION_UNKNOWN } from '../net/protocol';

const INDICATOR_MS = 1200;
const FADE_FROM = 0.45; // share of the time an indicator stays at full strength
const HURT_SOUND_GAP_MS = 90;
const LOW_HEALTH = 30;
// The warning sound does not repeat until health has clearly recovered.
const LOW_HEALTH_REARM = 45;

export interface DamageTaken {
  damage: number;
  /** World compass sector, or DAMAGE_DIRECTION_UNKNOWN. */
  direction: number;
  shielded: boolean;
}

export interface DamageFeedback {
  element: HTMLElement;
  hit: (hit: DamageTaken, nowMs: number) => void;
  setHealth: (health: number) => void;
  /** Turns the indicators with the view and fades them. Everything is hidden while suppressed. */
  update: (viewYaw: number, nowMs: number, suppressed: boolean) => void;
  dispose: () => void;
}

type Indicator = { element: HTMLElement; yaw: number | null; startedAt: number; strength: number };

export const createDamageFeedback = (
  doc: Document,
  play: (key: string, options: { group: 'sfx'; volume: number }) => void,
  containerId = 'app'
): DamageFeedback => {
  const element = doc.createElement('div');
  element.className = 'damage-feedback';
  const lowHealth = doc.createElement('div');
  lowHealth.className = 'damage-low-health';
  element.append(lowHealth);
  (doc.getElementById(containerId) ?? doc.body).appendChild(element);

  // One per direction, so sustained fire from one side is one steady mark.
  const indicators = new Map<number, Indicator>();
  let lastSoundAt = -Infinity;
  let warned = false;

  const clear = () => {
    for (const indicator of indicators.values()) {
      indicator.element.remove();
    }
    indicators.clear();
  };

  return {
    element,
    hit: ({ damage, direction, shielded }, nowMs) => {
      const known = direction >= 0 && direction < DAMAGE_DIRECTION_SECTORS;
      const key = known ? direction : DAMAGE_DIRECTION_UNKNOWN;
      const weight = Math.min(1, Math.max(0, damage) / 50);
      let indicator = indicators.get(key);
      if (!indicator) {
        const mark = doc.createElement('div');
        element.append(mark);
        indicator = {
          element: mark,
          yaw: known ? (direction / DAMAGE_DIRECTION_SECTORS) * Math.PI * 2 : null,
          startedAt: nowMs,
          strength: 0
        };
        indicators.set(key, indicator);
      }
      indicator.element.className = `damage-indicator${known ? '' : ' is-around'}${shielded ? ' is-shielded' : ''}`;
      indicator.startedAt = nowMs;
      indicator.strength = 0.6 + 0.4 * weight;
      if (nowMs - lastSoundAt >= HURT_SOUND_GAP_MS) {
        lastSoundAt = nowMs;
        if (shielded) {
          play('fx:shield-hit', { group: 'sfx', volume: 0.5 });
        } else {
          play('fx:hurt', { group: 'sfx', volume: 0.45 + 0.35 * weight });
        }
      }
    },
    setHealth: (health) => {
      const low = health > 0 && health <= LOW_HEALTH;
      lowHealth.style.opacity = low ? String(0.4 + 0.5 * (1 - health / LOW_HEALTH)) : '0';
      if (low && !warned) {
        warned = true;
        play('fx:low-health', { group: 'sfx', volume: 0.5 });
      } else if (health >= LOW_HEALTH_REARM || health <= 0) {
        warned = false;
      }
    },
    update: (viewYaw, nowMs, suppressed) => {
      element.style.visibility = suppressed ? 'hidden' : '';
      if (suppressed) {
        clear();
        return;
      }
      for (const [key, indicator] of indicators) {
        const age = (nowMs - indicator.startedAt) / INDICATOR_MS;
        if (age >= 1) {
          indicator.element.remove();
          indicators.delete(key);
          continue;
        }
        const fade = Math.min(1, (1 - age) / (1 - FADE_FROM));
        indicator.element.style.opacity = String(indicator.strength * fade);
        if (indicator.yaw !== null) {
          // Yaw grows to the right, and so do CSS angles.
          indicator.element.style.transform = `translate(-50%, -50%) rotate(${indicator.yaw - viewYaw}rad)`;
        }
      }
    },
    dispose: () => {
      clear();
      element.remove();
    }
  };
};
