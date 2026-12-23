import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DAMAGE_DIRECTION_UNKNOWN } from '../../src/net/protocol';
import { createDamageFeedback } from '../../src/ui/damage_feedback';

const setup = () => {
  const play = vi.fn();
  const feedback = createDamageFeedback(document, play);
  const marks = () => Array.from(feedback.element.querySelectorAll<HTMLElement>('.damage-indicator'));
  const turn = () => Number(/rotate\((.+)rad\)/.exec(marks()[0]!.style.transform)?.[1]);
  const warning = () => Number(feedback.element.querySelector<HTMLElement>('.damage-low-health')!.style.opacity);
  return { play, feedback, marks, turn, warning };
};
const hit = (direction: number, overrides = {}) => ({ damage: 20, direction, shielded: false, ...overrides });

describe('damage feedback', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
  });

  it('points at the source and turns with the view', () => {
    const { feedback, turn } = setup();
    feedback.hit(hit(2), 0); // from sim +x, to the right of a player facing yaw 0
    feedback.update(0, 0, false);
    expect(turn()).toBeCloseTo(Math.PI / 2);
    feedback.update(Math.PI / 2, 10, false);
    expect(turn()).toBeCloseTo(0);
    feedback.update(Math.PI, 20, false);
    expect(turn()).toBeCloseTo(-Math.PI / 2);
  });

  it('keeps one mark per direction, fades it and removes it', () => {
    const { feedback, marks } = setup();
    feedback.hit(hit(2), 0);
    feedback.hit(hit(2), 100);
    feedback.hit(hit(5), 100);
    expect(marks()).toHaveLength(2);
    feedback.update(0, 200, false);
    const strong = Number(marks()[0]!.style.opacity);
    feedback.update(0, 1100, false);
    expect(Number(marks()[0]!.style.opacity)).toBeLessThan(strong / 2);
    feedback.update(0, 1400, false);
    expect(marks()).toHaveLength(0);
  });

  it('shows damage without a direction all around', () => {
    const { feedback, marks } = setup();
    feedback.hit(hit(DAMAGE_DIRECTION_UNKNOWN), 0);
    feedback.update(1, 0, false);
    expect(marks()[0]!.className).toContain('is-around');
    expect(marks()[0]!.style.transform).toBe('');
  });

  it('looks and sounds different when the shield took it', () => {
    const { feedback, marks, play } = setup();
    feedback.hit(hit(1, { shielded: true }), 0);
    expect(marks()[0]!.className).toContain('is-shielded');
    expect(play).toHaveBeenCalledWith('fx:shield-hit', expect.anything());
    feedback.hit(hit(1), 500);
    expect(marks()[0]!.className).not.toContain('is-shielded');
    expect(play).toHaveBeenLastCalledWith('fx:hurt', expect.anything());
  });

  it('is louder for more damage and does not stack pellets of one blast', () => {
    const { feedback, play } = setup();
    feedback.hit(hit(1, { damage: 5 }), 0);
    feedback.hit(hit(1, { damage: 5 }), 10);
    expect(play).toHaveBeenCalledTimes(1);
    feedback.hit(hit(1, { damage: 80 }), 500);
    expect(play.mock.calls[1]![1].volume).toBeGreaterThan(play.mock.calls[0]![1].volume);
    expect(play.mock.calls[1]![1].volume).toBeLessThanOrEqual(0.8);
  });

  it('warns of low health once until it has clearly recovered', () => {
    const { feedback, play, warning } = setup();
    feedback.setHealth(31);
    expect(warning()).toBe(0);
    for (const health of [30, 20, 32, 29]) {
      feedback.setHealth(health);
    }
    expect(warning()).toBeGreaterThan(0.4);
    expect(play.mock.calls.filter(([key]) => key === 'fx:low-health')).toHaveLength(1);
    feedback.setHealth(60);
    expect(warning()).toBe(0);
    feedback.setHealth(10);
    expect(play).toHaveBeenCalledTimes(2);
    feedback.setHealth(0);
    expect(warning()).toBe(0);
  });

  it('clears everything during a replay', () => {
    const { feedback, marks } = setup();
    feedback.hit(hit(1), 0);
    feedback.update(0, 10, true);
    expect(marks()).toHaveLength(0);
    expect(feedback.element.style.visibility).toBe('hidden');
  });
});
