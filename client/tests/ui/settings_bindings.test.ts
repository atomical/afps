import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InputBindings } from '../../src/input/actions';
import { createSettingsOverlay } from '../../src/ui/settings';

const setup = () => {
  document.body.innerHTML = '<div id="app"></div>';
  const onBindingsChange = vi.fn<(bindings: InputBindings) => void>();
  const settings = createSettingsOverlay(document, { onBindingsChange });
  settings.setVisible(true);
  const row = (action: string) => settings.element.querySelector<HTMLElement>(`[data-action='${action}']`)!;
  const keys = (action: string) => Array.from(row(action).querySelectorAll('button')).map((key) => key.textContent);
  const edit = (action: string, slot = 0) => row(action).querySelectorAll('button')[slot]!.click();
  const message = () => settings.element.querySelector("[role='status']")!;
  return { settings, onBindingsChange, row, keys, edit, message };
};

const press = (code: string, target: EventTarget = document.body) => {
  const event = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  target.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true, cancelable: true }));
  vi.advanceTimersByTime(1);
  return event;
};

describe('key bindings panel', () => {
  const game = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    game.mockReset();
    for (const type of ['keydown', 'keyup', 'mousedown', 'mouseup', 'click']) {
      window.addEventListener(type, game);
    }
  });
  afterEach(() => {
    vi.runAllTimers();
    vi.useRealTimers();
    for (const type of ['keydown', 'keyup', 'mousedown', 'mouseup', 'click']) {
      window.removeEventListener(type, game);
    }
  });

  it('lists every action with its keys, all 14 weapons included', () => {
    const { keys, row } = setup();
    expect(keys('forward')).toEqual(['W', 'Up arrow']);
    expect(keys('fire')).toEqual(['Left mouse', '+']);
    expect(keys('reload')).toEqual(['R', '+']);
    expect(keys('skipKillCam')).toEqual(['X', '+']);
    expect(keys('weaponSlot14')).toEqual([']', '+']);
    expect(row('weaponSlot3').textContent).toContain('Weapon 3: ');
  });

  it('captures a key without letting the game or the panel see it', () => {
    const { keys, edit, onBindingsChange } = setup();
    edit('dash');
    expect(keys('dash')[0]).toBe('Press a key');
    game.mockReset();
    const event = press('KeyG');
    expect(event.defaultPrevented).toBe(true);
    expect(game).not.toHaveBeenCalled();
    expect(keys('dash')).toEqual(['G', '+']);
    expect(onBindingsChange.mock.calls[0]![0].dash).toEqual(['KeyG']);

    vi.runAllTimers();
    press('KeyG');
    expect(game).toHaveBeenCalledTimes(2);
    expect(onBindingsChange).toHaveBeenCalledTimes(1);
  });

  it('captures mouse buttons, and the click that follows does not start another capture', () => {
    const { keys, edit, row } = setup();
    edit('grapple', 1);
    const button = row('grapple').querySelectorAll('button')[1]!;
    button.dispatchEvent(new MouseEvent('mousedown', { button: 3, bubbles: true, cancelable: true }));
    button.dispatchEvent(new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true }));
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(keys('grapple')).toEqual(['Q', 'Mouse 4']);
  });

  it('says what happened to the action that used the key before', () => {
    const { keys, edit, message, row } = setup();
    edit('jump');
    press('KeyX');
    expect(keys('jump')[0]).toBe('X');
    expect(keys('skipKillCam')[0]).toBe('Space');
    expect(message().textContent).toBe('X was used for Skip Kill Cam. It is now Jump. Skip Kill Cam now uses Space instead.');
    expect((message() as HTMLElement).dataset.tone).toBe('warning');

    edit('jump', 1);
    press('KeyE');
    expect(message().textContent).toContain('Dash has no key now.');
    expect(keys('dash')[0]).toBe('Unbound');
    expect(row('dash').dataset.unbound).toBe('true');
  });

  it('keeps waiting after a key that cannot be used, and Escape cancels', () => {
    const { settings, keys, edit, message, onBindingsChange } = setup();
    edit('crouch');
    const wheel = new Event('wheel', { bubbles: true, cancelable: true });
    Object.defineProperty(wheel, 'deltaY', { value: 1 });
    window.dispatchEvent(wheel);
    expect(message().textContent).toContain('wheel cannot be used');
    expect(keys('crouch')[0]).toBe('Press a key');
    game.mockReset();
    press('Escape');
    expect(game).not.toHaveBeenCalled();
    expect(settings.isVisible()).toBe(true);
    expect(keys('crouch')[0]).toBe('C');
    expect(onBindingsChange).not.toHaveBeenCalled();
  });

  it('stops capturing when the panel closes or another tab opens', () => {
    const { settings, edit, onBindingsChange } = setup();
    edit('dash');
    settings.setVisible(false);
    press('KeyG');
    settings.setVisible(true);
    edit('dash');
    settings.element.querySelectorAll<HTMLButtonElement>('.settings-tab')[0]!.click();
    press('KeyG');
    expect(onBindingsChange).not.toHaveBeenCalled();
  });

  it('resets to the defaults', () => {
    const { settings, keys, edit, onBindingsChange } = setup();
    edit('forward');
    press('KeyI');
    settings.element.querySelector<HTMLButtonElement>('.settings-reset')!.click();
    expect(keys('forward')).toEqual(['W', 'Up arrow']);
    expect(onBindingsChange.mock.calls.at(-1)![0].forward).toEqual(['KeyW', 'ArrowUp']);
  });
});
