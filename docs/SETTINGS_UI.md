# Settings UI: Audio + Keyboard + Gameplay

The settings window has three tabs:

- `Audio`: master, SFX, UI, music, and mute controls.
- `Keyboard`: read-only list of key bindings.
- `Gameplay`: kill cam on/off.

No other gameplay preferences (sensitivity, net stats, FX toggles, or attachments) are editable in settings.

## Toggle

- Key: `Escape`
- Behavior: opens/closes the settings panel and releases pointer lock.

## Tabs

### Audio

- Sliders: `Master`, `SFX`, `UI`, `Music`
- Toggle: `Mute all`
- Persistence key: `afps.audio.settings`
- Runtime wiring in `client/src/main.ts`:
  - `audio.setMuted(...)`
  - `audio.setVolume('master' | 'sfx' | 'ui' | 'music', ...)`
  - `saveAudioSettings(...)`

### Keyboard

- Shows fixed bindings for movement, combat actions, UI toggles, and debug keys.
- Includes crouch (`C`) in the movement/action list.
- Bindings are display-only in this build.

### Gameplay

- Toggle: `Kill cam` (default on). Turning it off also stops a replay that is running.
- Persistence key: `afps.killcam.enabled`
- Runtime wiring in `client/src/main.ts`: `killCam.setEnabled(...)`, `saveKillCamEnabled(...)`

## Files

- UI component: `client/src/ui/settings.ts`
- Styles: `client/src/style.css`
- Audio storage helpers: `client/src/audio/settings.ts`
- Kill cam storage helpers: `client/src/killcam/settings.ts`
- Main wiring: `client/src/main.ts`

## Tests

- `client/tests/ui/settings.test.ts`
- `client/tests/killcam/overlay.test.ts`
- `client/tests/main.test.ts`
