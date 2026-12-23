export interface InputSample {
  moveX: number;
  moveY: number;
  lookDeltaX: number;
  lookDeltaY: number;
  jump: boolean;
  fire: boolean;
  ads: boolean;
  sprint: boolean;
  crouch: boolean;
  dash: boolean;
  grapple: boolean;
  shield: boolean;
  shockwave: boolean;
  weaponSlot: number;
}

export interface InputSampler {
  sample: () => InputSample;
  /** Mouse movement since the last call or sample. It is then left out of the next sample. */
  takeLook: () => { x: number; y: number };
  setBindings: (bindings: InputBindings) => void;
  reset: () => void;
  dispose: () => void;
}

export interface InputBindings {
  forward: string[];
  backward: string[];
  left: string[];
  right: string[];
  jump: string[];
  sprint: string[];
  crouch: string[];
  dash: string[];
  grapple: string[];
  shield: string[];
  shockwave: string[];
  weaponSlot1: string[];
  weaponSlot2: string[];
}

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
  shockwave: ['KeyR'],
  weaponSlot1: ['Digit1', 'Numpad1'],
  weaponSlot2: ['Digit2', 'Numpad2']
};

const safeNumber = (value: number) => (Number.isFinite(value) ? value : 0);

const isAnyPressed = (keys: Set<string>, bindings: string[]) =>
  bindings.some((binding) => keys.has(binding));

export interface InputSamplerOptions {
  target: Window;
  bindings?: InputBindings;
  weaponSlots?: number;
  /** While this returns false (menu open, pointer free) mouse buttons and wheel do not reach the game. */
  isMouseActive?: () => boolean;
  /** While this returns false (menu open) keys do not reach the game. */
  isKeyboardActive?: () => boolean;
  initialWeaponSlot?: number;
}

export const createInputSampler = ({
  target,
  bindings = DEFAULT_BINDINGS,
  weaponSlots = 2,
  isMouseActive = () => true,
  isKeyboardActive = () => true,
  initialWeaponSlot = 0
}: InputSamplerOptions): InputSampler => {
  const pressed = new Set<string>();
  // Presses since the last sample, so a tap that ends before the next sample still registers once.
  const tapped = new Set<string>();
  let fire = false;
  let fireTapped = false;
  let ads = false;
  let suppressContextMenu = false;
  let lookDeltaX = 0;
  let lookDeltaY = 0;
  let currentBindings = bindings;
  const weaponSlotCount =
    typeof weaponSlots === 'number' && Number.isFinite(weaponSlots) ? Math.max(1, Math.floor(weaponSlots)) : 2;

  const wrapWeaponSlot = (value: number) => {
    const next = Math.floor(value);
    return ((next % weaponSlotCount) + weaponSlotCount) % weaponSlotCount;
  };

  let weaponSlot = Number.isFinite(initialWeaponSlot) ? wrapWeaponSlot(initialWeaponSlot) : 0;

  const onKeyDown = (event: KeyboardEvent) => {
    if (!isKeyboardActive()) {
      return;
    }
    pressed.add(event.code);
    if (!event.repeat) {
      tapped.add(event.code);
    }
    if (currentBindings.weaponSlot1.includes(event.code)) {
      weaponSlot = 0;
    } else if (currentBindings.weaponSlot2.includes(event.code)) {
      weaponSlot = 1;
    }
  };

  const onKeyUp = (event: KeyboardEvent) => {
    if (event.code === 'MetaLeft' || event.code === 'MetaRight') {
      // macOS sends no keyup for keys released while Cmd is held, so they would stay pressed.
      pressed.clear();
      return;
    }
    pressed.delete(event.code);
  };

  const onMouseDown = (event: MouseEvent) => {
    if (event.button === 2) {
      // The menu event can arrive after mouseup (Windows), when ADS is already released.
      suppressContextMenu = true;
    }
    if (!isMouseActive()) {
      return;
    }
    if (event.button === 0) {
      fire = true;
      fireTapped = true;
    }
    if (event.button === 2) {
      ads = true;
    }
  };

  const onMouseUp = (event: MouseEvent) => {
    if (event.button === 0) {
      fire = false;
    }
    if (event.button === 2) {
      ads = false;
    }
  };

  const onMouseMove = (event: MouseEvent) => {
    lookDeltaX += safeNumber(event.movementX);
    lookDeltaY += safeNumber(event.movementY);
  };

  const onWheel = (event: WheelEvent) => {
    if (weaponSlotCount <= 1 || !isMouseActive()) {
      return;
    }
    if (!Number.isFinite(event.deltaY) || event.deltaY === 0) {
      return;
    }
    event.preventDefault();
    const dir = event.deltaY > 0 ? 1 : -1;
    weaponSlot = wrapWeaponSlot(weaponSlot + dir);
  };

  const clearState = () => {
    pressed.clear();
    tapped.clear();
    fire = false;
    fireTapped = false;
    ads = false;
    suppressContextMenu = false;
    lookDeltaX = 0;
    lookDeltaY = 0;
  };

  const onContextMenu = (event: MouseEvent) => {
    if (suppressContextMenu) {
      event.preventDefault();
    }
    suppressContextMenu = false;
  };

  target.addEventListener('keydown', onKeyDown);
  target.addEventListener('keyup', onKeyUp);
  target.addEventListener('mousedown', onMouseDown);
  target.addEventListener('mouseup', onMouseUp);
  target.addEventListener('mousemove', onMouseMove);
  target.addEventListener('wheel', onWheel, { passive: false });
  target.addEventListener('contextmenu', onContextMenu);
  target.addEventListener('blur', clearState);

  const isPressedOrTapped = (codes: string[]) => isAnyPressed(pressed, codes) || isAnyPressed(tapped, codes);

  const sample = (): InputSample => {
    if (!isMouseActive()) {
      fire = false;
      fireTapped = false;
      ads = false;
    }
    if (!isKeyboardActive()) {
      pressed.clear();
      tapped.clear();
    }
    const forward = isAnyPressed(pressed, currentBindings.forward);
    const backward = isAnyPressed(pressed, currentBindings.backward);
    const left = isAnyPressed(pressed, currentBindings.left);
    const right = isAnyPressed(pressed, currentBindings.right);
    const jump = isPressedOrTapped(currentBindings.jump);
    const sprint = isAnyPressed(pressed, currentBindings.sprint);
    const crouch = isAnyPressed(pressed, currentBindings.crouch);
    const dash = isPressedOrTapped(currentBindings.dash);
    const grapple = isPressedOrTapped(currentBindings.grapple);
    const shield = isPressedOrTapped(currentBindings.shield);
    const shockwave = isPressedOrTapped(currentBindings.shockwave);

    const moveX = Number(right) - Number(left);
    const moveY = Number(forward) - Number(backward);

    const sampleValue: InputSample = {
      moveX,
      moveY,
      lookDeltaX: safeNumber(lookDeltaX),
      lookDeltaY: safeNumber(lookDeltaY),
      jump,
      fire: fire || fireTapped,
      ads,
      sprint,
      crouch,
      dash,
      grapple,
      shield,
      shockwave,
      weaponSlot
    };

    lookDeltaX = 0;
    lookDeltaY = 0;
    tapped.clear();
    fireTapped = false;

    return sampleValue;
  };

  const dispose = () => {
    target.removeEventListener('keydown', onKeyDown);
    target.removeEventListener('keyup', onKeyUp);
    target.removeEventListener('mousedown', onMouseDown);
    target.removeEventListener('mouseup', onMouseUp);
    target.removeEventListener('mousemove', onMouseMove);
    target.removeEventListener('wheel', onWheel);
    target.removeEventListener('contextmenu', onContextMenu);
    target.removeEventListener('blur', clearState);
    clearState();
  };

  const setBindings = (nextBindings: InputBindings) => {
    currentBindings = nextBindings;
  };

  const takeLook = () => {
    const look = { x: safeNumber(lookDeltaX), y: safeNumber(lookDeltaY) };
    lookDeltaX = 0;
    lookDeltaY = 0;
    return look;
  };

  return { sample, takeLook, setBindings, reset: clearState, dispose };
};
