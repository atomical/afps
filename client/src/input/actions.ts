export const WEAPON_SLOT_COUNT = 14;

type Digit = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14;
export type WeaponSlotAction = `weaponSlot${Digit}`;

export type InputAction =
  | 'forward'
  | 'backward'
  | 'left'
  | 'right'
  | 'jump'
  | 'sprint'
  | 'crouch'
  | 'dash'
  | 'grapple'
  | 'shield'
  | 'shockwave'
  | 'fire'
  | 'ads'
  | 'reload'
  | WeaponSlotAction
  | 'nextWeapon'
  | 'previousWeapon'
  | 'scoreboard'
  | 'skipKillCam'
  | 'nameTags'
  | 'debugOverlay';

/** Key codes, `Mouse0` to `Mouse4`, `WheelUp` or `WheelDown` for each action. An empty list is unbound. */
export type InputBindings = Record<InputAction, string[]>;

export const WEAPON_SLOT_ACTIONS = Array.from(
  { length: WEAPON_SLOT_COUNT },
  (_, index) => `weaponSlot${index + 1}` as WeaponSlotAction
);

const WEAPON_SLOT_KEYS: string[][] = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map((digit) => [`Digit${digit}`, `Numpad${digit}`]),
  ['Minus'],
  ['Equal'],
  ['BracketLeft'],
  ['BracketRight']
];

export const DEFAULT_BINDINGS: InputBindings = {
  forward: ['KeyW', 'ArrowUp'],
  backward: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  jump: ['Space'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  crouch: ['KeyC'],
  dash: ['KeyE'],
  grapple: ['KeyQ'],
  shield: ['KeyF'],
  shockwave: ['KeyV'],
  fire: ['Mouse0'],
  ads: ['Mouse2'],
  reload: ['KeyR'],
  ...(Object.fromEntries(
    WEAPON_SLOT_ACTIONS.map((action, index) => [action, WEAPON_SLOT_KEYS[index]!])
  ) as Record<WeaponSlotAction, string[]>),
  nextWeapon: ['WheelDown'],
  previousWeapon: ['WheelUp'],
  scoreboard: ['KeyP'],
  skipKillCam: ['KeyX'],
  nameTags: ['KeyN'],
  debugOverlay: ['Backquote']
};

export const INPUT_ACTIONS = Object.keys(DEFAULT_BINDINGS) as InputAction[];

export const mouseCode = (button: number) => `Mouse${button}`;
export const isMouseCode = (code: string) => code.startsWith('Mouse') || code.startsWith('Wheel');
export const isWheelCode = (code: string) => code.startsWith('Wheel');

const LABELS: Record<string, string> = {
  Mouse0: 'Left mouse',
  Mouse1: 'Middle mouse',
  Mouse2: 'Right mouse',
  WheelUp: 'Wheel up',
  WheelDown: 'Wheel down',
  ArrowUp: 'Up arrow',
  ArrowDown: 'Down arrow',
  ArrowLeft: 'Left arrow',
  ArrowRight: 'Right arrow',
  ShiftLeft: 'Left Shift',
  ShiftRight: 'Right Shift',
  ControlLeft: 'Left Ctrl',
  ControlRight: 'Right Ctrl',
  AltLeft: 'Left Alt',
  AltRight: 'Right Alt',
  CapsLock: 'Caps Lock',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/'
};

export const formatCode = (code: string) => {
  const known = LABELS[code];
  if (known) {
    return known;
  }
  if (code.startsWith('Mouse')) {
    return `Mouse ${Number(code.slice(5)) + 1}`;
  }
  if (code.startsWith('Numpad')) {
    return `Num ${code.slice(6)}`;
  }
  return code.replace(/^(Key|Digit)(?=.$)/, '');
};

export const formatBinding = (codes: readonly string[]) => codes.map(formatCode).join(' / ');
