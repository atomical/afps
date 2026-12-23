import {
  DEFAULT_BINDINGS,
  WEAPON_SLOT_ACTIONS,
  isMouseCode,
  mouseCode,
  type InputAction,
  type InputBindings
} from './actions';

export { DEFAULT_BINDINGS, type InputBindings };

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
  /** True for one sample per press, so that holding the key does not ask again. */
  reload: boolean;
  weaponSlot: number;
}

export interface InputToggles {
  ads: boolean;
  crouch: boolean;
}

export interface InputSampler {
  sample: () => InputSample;
  /** Mouse movement since the last call or sample. It is then left out of the next sample. */
  takeLook: () => { x: number; y: number };
  setBindings: (bindings: InputBindings) => void;
  /** Makes a press switch aiming or crouching on or off instead of lasting while held. */
  setToggles: (toggles: InputToggles) => void;
  /** Ends aiming and crouching that were switched on by a press. */
  releaseToggles: () => void;
  reset: () => void;
  dispose: () => void;
}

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
  toggles?: InputToggles;
}

export const createInputSampler = ({
  target,
  bindings = DEFAULT_BINDINGS,
  weaponSlots = 2,
  isMouseActive = () => true,
  isKeyboardActive = () => true,
  initialWeaponSlot = 0,
  toggles = { ads: false, crouch: false }
}: InputSamplerOptions): InputSampler => {
  const pressed = new Set<string>();
  // Presses since the last sample, so a tap that ends before the next sample still registers once.
  const tapped = new Set<string>();
  let currentToggles = toggles;
  let adsOn = false;
  let crouchOn = false;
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

  const isAction = (action: InputAction, code: string) => currentBindings[action]?.includes(code) ?? false;
  const isUsed = (code: string) => Object.values(currentBindings).some((codes) => codes.includes(code));

  const dropCodes = (codes: Set<string>, matches: (code: string) => boolean) => {
    for (const code of codes) {
      if (matches(code)) {
        codes.delete(code);
      }
    }
  };

  const press = (code: string) => {
    tapped.add(code);
    if (isAction('ads', code)) {
      adsOn = !adsOn;
    }
    if (isAction('crouch', code)) {
      crouchOn = !crouchOn;
    }
    const slot = WEAPON_SLOT_ACTIONS.findIndex((action) => isAction(action, code));
    if (slot >= 0 && slot < weaponSlotCount) {
      weaponSlot = slot;
    } else if (isAction('nextWeapon', code)) {
      weaponSlot = wrapWeaponSlot(weaponSlot + 1);
    } else if (isAction('previousWeapon', code)) {
      weaponSlot = wrapWeaponSlot(weaponSlot - 1);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!isKeyboardActive()) {
      return;
    }
    if (isMouseActive() && !event.metaKey && isUsed(event.code)) {
      // While playing, keys such as Tab, or S with Ctrl held to crouch, belong to the game.
      event.preventDefault();
    }
    pressed.add(event.code);
    if (!event.repeat) {
      press(event.code);
    }
  };

  const onKeyUp = (event: KeyboardEvent) => {
    if (event.code === 'MetaLeft' || event.code === 'MetaRight') {
      // macOS sends no keyup for keys released while Cmd is held, so they would stay pressed.
      dropCodes(pressed, (code) => !isMouseCode(code));
      return;
    }
    pressed.delete(event.code);
  };

  // Middle click scrolls and the side buttons leave the page.
  const blockBrowserAction = (event: MouseEvent) => {
    if (isMouseActive() && event.button !== 0 && event.button !== 2) {
      event.preventDefault();
    }
  };

  const onMouseDown = (event: MouseEvent) => {
    if (event.button === 2) {
      // The menu event can arrive after mouseup (Windows), when ADS is already released.
      suppressContextMenu = true;
    }
    if (!isMouseActive()) {
      return;
    }
    blockBrowserAction(event);
    pressed.add(mouseCode(event.button));
    press(mouseCode(event.button));
  };

  const onMouseUp = (event: MouseEvent) => {
    blockBrowserAction(event);
    pressed.delete(mouseCode(event.button));
  };

  const onMouseMove = (event: MouseEvent) => {
    lookDeltaX += safeNumber(event.movementX);
    lookDeltaY += safeNumber(event.movementY);
  };

  const onWheel = (event: WheelEvent) => {
    if (!isMouseActive()) {
      return;
    }
    if (!Number.isFinite(event.deltaY) || event.deltaY === 0) {
      return;
    }
    event.preventDefault();
    press(event.deltaY > 0 ? 'WheelDown' : 'WheelUp');
  };

  const releaseToggles = () => {
    adsOn = false;
    crouchOn = false;
  };

  const clearState = () => {
    pressed.clear();
    tapped.clear();
    releaseToggles();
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
      dropCodes(pressed, isMouseCode);
      dropCodes(tapped, isMouseCode);
      adsOn = false;
    }
    if (!isKeyboardActive()) {
      dropCodes(pressed, (code) => !isMouseCode(code));
      dropCodes(tapped, (code) => !isMouseCode(code));
      releaseToggles();
    }
    const forward = isAnyPressed(pressed, currentBindings.forward);
    const backward = isAnyPressed(pressed, currentBindings.backward);
    const left = isAnyPressed(pressed, currentBindings.left);
    const right = isAnyPressed(pressed, currentBindings.right);
    const jump = isPressedOrTapped(currentBindings.jump);
    const sprint = isAnyPressed(pressed, currentBindings.sprint);
    const crouch = currentToggles.crouch ? crouchOn : isAnyPressed(pressed, currentBindings.crouch);
    const ads = currentToggles.ads ? adsOn : isAnyPressed(pressed, currentBindings.ads);
    const fire = isPressedOrTapped(currentBindings.fire);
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
      fire,
      ads,
      sprint,
      crouch,
      dash,
      grapple,
      shield,
      shockwave,
      reload: isAnyPressed(tapped, currentBindings.reload),
      weaponSlot
    };

    lookDeltaX = 0;
    lookDeltaY = 0;
    tapped.clear();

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

  const setToggles = (next: InputToggles) => {
    currentToggles = next;
    releaseToggles();
  };

  const takeLook = () => {
    const look = { x: safeNumber(lookDeltaX), y: safeNumber(lookDeltaY) };
    lookDeltaX = 0;
    lookDeltaY = 0;
    return look;
  };

  return { sample, takeLook, setBindings, setToggles, releaseToggles, reset: clearState, dispose };
};
