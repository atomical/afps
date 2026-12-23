# Settings UI

The settings window has six tabs. Every change applies at once and is saved in the browser.

- `Audio`: master, SFX, UI, music, and mute controls.
- `Keyboard`: every action with its keys, and a reset button.
- `Gameplay`: kill cam on/off.
- `Controls`: mouse sensitivity, sensitivity while aiming, inverted look, toggle or hold for aim and crouch.
- `Graphics`: field of view, resolution, automatic resolution, outlines.
- `Loadout`: the five attachments.

Net stats and FX toggles are not in settings.

## Toggle

- Key: `Escape`. It cannot be changed, because browsers use it to release the mouse.
- Behavior: opens/closes the settings panel and releases pointer lock.

## Tabs

### Audio

- Sliders: `Master`, `SFX`, `UI`, `Music`
- Toggle: `Mute all`
- Persistence key: `afps.audio.settings`

### Keyboard

- Actions and defaults are in `client/src/input/actions.ts`, the rules in `client/src/input/bindings.ts`.
- An action has up to two keys. Select one, then press a key or a mouse button. `Escape` cancels.
- The wheel works for actions that need only a press (jump, fire, weapons and similar), not for held ones.
- A key does one thing only. Taking a key from another action gives that action the old key in exchange, and a message says so. With nothing to exchange, the other action is shown as `Unbound`.
- Saved keys win over the defaults of actions added later, which may then start unbound.
- The kill cam overlay shows the current skip key.
- While playing, bound keys are kept from the browser (`Tab`, or `Ctrl+S` when crouching with `Ctrl`). `Ctrl+W` cannot be blocked.
- Persistence key: `afps.input.bindings`

### Gameplay

- Toggle: `Kill cam` (default on). Turning it off also stops a replay that is running.
- Persistence key: `afps.killcam.enabled`

### Controls

- `Mouse sensitivity`: `1.00` is `0.002` radians per pixel. Persistence key: `afps.look.sensitivity`. It overrides `VITE_LOOK_SENSITIVITY`.
- `Sensitivity while aiming`: share of the normal sensitivity, default 55%.
- `Invert vertical look`
- `Toggle aim`, `Toggle crouch`: off by default (hold). Death, opening the menu and losing window focus end a toggled aim or crouch.
- Persistence key: `afps.controls.settings`

### Graphics

- `Field of view`: vertical, 55 to 95 degrees, default 70. Aiming zooms by the same factor from any value. The gun keeps its size and place on screen (`client/src/environment/viewmodel_fov.ts`). Kill cam replays use the viewer's value.
- `Resolution`: 50% to 100% of the display, which is capped at two device pixels per CSS pixel.
- `Automatic resolution`: off by default. Lowers the resolution further, down to half, below about 48 frames per second. See `client/src/rendering/auto_resolution.ts` for how it avoids switching back and forth.
- `Outlines`: on by default. Off skips the outline passes, which cost more than the rest of the frame.
- Persistence key: `afps.graphics.settings`

### Loadout

- Toggles: suppressor, compensator, optic, extended magazine, grip. They apply to every weapon.
- The magazine rule is in `docs/GAMEPLAY_FEATURES.md`.
- Persistence key: `afps.loadout.bits`

## Files

- Window, audio and gameplay tabs: `client/src/ui/settings.ts`
- Other tabs: `client/src/ui/settings_bindings.ts`, `settings_controls.ts`, `settings_graphics.ts`, `settings_loadout.ts`, with shared rows in `settings_rows.ts`
- Styles: `client/src/style.css`
- Storage: `client/src/audio/settings.ts`, `client/src/killcam/settings.ts`, `client/src/input/bindings.ts`, `client/src/input/control_settings.ts`, `client/src/input/sensitivity.ts`, `client/src/rendering/graphics_settings.ts`, `client/src/weapons/loadout.ts`
- Main wiring: `client/src/main.ts`

## Tests

- `client/tests/ui/settings.test.ts`, `client/tests/ui/settings_bindings.test.ts`
- `client/tests/input/`, `client/tests/rendering/`
- `client/tests/killcam/overlay.test.ts`
- `client/tests/main.test.ts`
