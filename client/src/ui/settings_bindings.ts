import {
  DEFAULT_BINDINGS,
  WEAPON_SLOT_ACTIONS,
  formatCode,
  mouseCode,
  type InputAction,
  type InputBindings
} from '../input/actions';
import { MAX_KEYS_PER_ACTION, assignBinding, bindingProblem, cloneBindings } from '../input/bindings';
import { WEAPON_DEFS } from '../weapons/config';
import { createHint, createSection } from './settings_rows';

const ACTION_LABELS: Array<[InputAction, string]> = [
  ['forward', 'Move Forward'],
  ['backward', 'Move Backward'],
  ['left', 'Move Left'],
  ['right', 'Move Right'],
  ['jump', 'Jump'],
  ['sprint', 'Sprint'],
  ['crouch', 'Crouch'],
  ['dash', 'Dash'],
  ['grapple', 'Grapple'],
  ['shield', 'Shield'],
  ['shockwave', 'Shockwave'],
  ['fire', 'Fire'],
  ['ads', 'Aim Down Sights'],
  ['reload', 'Reload'],
  ['nextWeapon', 'Next Weapon'],
  ['previousWeapon', 'Previous Weapon'],
  ...WEAPON_SLOT_ACTIONS.slice(0, WEAPON_DEFS.length).map((action, index): [InputAction, string] => [
    action,
    `Weapon ${index + 1}: ${WEAPON_DEFS[index]!.displayName}`
  ]),
  ['scoreboard', 'Scoreboard (hold)'],
  ['skipKillCam', 'Skip Kill Cam'],
  ['nameTags', 'Toggle Name Tags'],
  ['debugOverlay', 'Toggle Debug']
];

const LABEL_BY_ACTION = Object.fromEntries(ACTION_LABELS) as Record<InputAction, string>;

const HELP = 'Select a key, then press the new key or mouse button. Escape cancels.';

export const createBindingsSection = (
  doc: Document,
  { bindings, onChange }: { bindings: InputBindings; onChange?: (bindings: InputBindings) => void }
) => {
  const win = doc.defaultView!;
  const section = createSection(doc, 'keyboard', 'Keyboard', 'Keys and mouse buttons');
  let current = cloneBindings(bindings);
  let capture: { action: InputAction; slot: number } | null = null;

  const message = createHint(doc, HELP);
  message.setAttribute('role', 'status');
  const list = doc.createElement('div');
  list.className = 'settings-keyboard-list';
  const buttons = new Map<InputAction, HTMLButtonElement[]>();

  const addRow = (label: string) => {
    const row = doc.createElement('div');
    row.className = 'settings-keyboard-row';
    const action = doc.createElement('span');
    action.className = 'settings-keyboard-action';
    action.textContent = label;
    const keys = doc.createElement('span');
    keys.className = 'settings-keyboard-keys';
    row.append(action, keys);
    list.append(row);
    return { row, keys };
  };

  for (const [action, label] of ACTION_LABELS) {
    const { row, keys } = addRow(label);
    row.dataset.action = action;
    const slots = Array.from({ length: MAX_KEYS_PER_ACTION }, (_, slot) => {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'settings-key';
      button.addEventListener('click', () => startCapture(action, slot));
      return button;
    });
    keys.append(...slots);
    buttons.set(action, slots);
  }
  // The browser uses Escape to release the mouse, so it cannot do anything else.
  addRow('Toggle Settings').keys.textContent = 'Escape (fixed)';

  const render = () => {
    for (const [action, slots] of buttons) {
      const codes = current[action];
      slots[0]!.closest<HTMLElement>('.settings-keyboard-row')!.dataset.unbound = String(codes.length === 0);
      slots.forEach((button, slot) => {
        const code = codes[slot];
        const capturing = capture?.action === action && capture.slot === slot;
        const text = code ? formatCode(code) : codes.length === 0 && slot === 0 ? 'Unbound' : '+';
        button.textContent = capturing ? 'Press a key' : text;
        button.dataset.capturing = String(capturing);
        button.dataset.empty = String(!code);
        const kind = slot === 0 ? 'key' : 'second key';
        button.setAttribute('aria-label', `${LABEL_BY_ACTION[action]}, ${kind}: ${code ? formatCode(code) : 'none'}`);
      });
    }
  };

  const say = (text: string, tone: 'info' | 'warning' = 'info') => {
    message.textContent = text;
    message.dataset.tone = tone;
  };

  const block = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  // The press that was captured still has a release, a click and maybe a menu to come. None of them
  // may reach the panel or the game.
  const swallowRelease = (release: 'keyup' | 'mouseup') => {
    const followUps = ['keyup', 'mouseup', 'click', 'auxclick', 'contextmenu'];
    const stop = () => {
      win.clearTimeout(timeout);
      for (const type of followUps) {
        win.removeEventListener(type, block, true);
      }
      win.removeEventListener(release, finish, true);
    };
    const finish = () => win.setTimeout(stop, 0);
    const timeout = win.setTimeout(stop, 1000);
    win.addEventListener(release, finish, true);
    for (const type of followUps) {
      win.addEventListener(type, block, true);
    }
  };

  const bind = (code: string) => {
    const { action, slot } = capture!;
    const problem = bindingProblem(action, code);
    if (problem) {
      say(`${problem} Press another key, or Escape to cancel.`, 'warning');
      return;
    }
    const change = assignBinding(current, action, slot, code);
    current = change.bindings;
    const key = formatCode(code);
    const label = LABEL_BY_ACTION[action];
    if (change.displaced) {
      const other = LABEL_BY_ACTION[change.displaced.action];
      const { replacement } = change.displaced;
      const left = current[change.displaced.action].map(formatCode).join(' / ');
      const outcome = replacement
        ? `${other} now uses ${formatCode(replacement)} instead.`
        : left
          ? `${other} still has ${left}.`
          : `${other} has no key now.`;
      say(`${key} was used for ${other}. It is now ${label}. ${outcome}`, 'warning');
    } else if (code.startsWith('Control')) {
      say(`${label} is now ${key}. Browser shortcuts such as Ctrl+W still work and can close the game.`, 'warning');
    } else {
      say(`${label} is now ${key}.`);
    }
    stopCapture();
    onChange?.(cloneBindings(current));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    block(event);
    if (event.repeat) {
      return;
    }
    if (event.code === 'Escape') {
      cancel();
    } else {
      bind(event.code);
    }
    swallowRelease('keyup');
  };
  const onMouseDown = (event: MouseEvent) => {
    block(event);
    bind(mouseCode(event.button));
    swallowRelease('mouseup');
  };
  const onWheel = (event: WheelEvent) => {
    block(event);
    if (event.deltaY) {
      bind(event.deltaY > 0 ? 'WheelDown' : 'WheelUp');
    }
  };

  const stopCapture = () => {
    capture = null;
    win.removeEventListener('keydown', onKeyDown, true);
    win.removeEventListener('mousedown', onMouseDown, true);
    win.removeEventListener('wheel', onWheel, true);
    win.removeEventListener('blur', cancel);
    render();
  };

  const cancel = () => {
    if (capture) {
      say(HELP);
      stopCapture();
    }
  };

  const startCapture = (action: InputAction, slot: number) => {
    cancel();
    capture = { action, slot };
    win.addEventListener('keydown', onKeyDown, true);
    win.addEventListener('mousedown', onMouseDown, true);
    win.addEventListener('wheel', onWheel, { capture: true, passive: false });
    win.addEventListener('blur', cancel);
    say(`Press a key or mouse button for ${LABEL_BY_ACTION[action]}. Escape cancels.`);
    render();
  };

  const reset = doc.createElement('button');
  reset.type = 'button';
  reset.className = 'settings-reset';
  reset.textContent = 'Reset to defaults';
  reset.addEventListener('click', () => {
    current = cloneBindings(DEFAULT_BINDINGS);
    render();
    say('All keys are back to their defaults.');
    onChange?.(cloneBindings(current));
  });

  render();
  section.element.append(message, list, reset);
  return { ...section, cancelCapture: cancel };
};
