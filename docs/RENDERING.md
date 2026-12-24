# Rendering

How a frame is drawn today. Three.js r164, WebGL 2. Settings live in `DEFAULTS` at the top of `client/src/app.ts`.

---

## Scene

- One scene and one first-person `PerspectiveCamera`: 70 degree vertical field of view, near 0.1, far 100, rotation order `YXZ`.
- The simulation is z-up, the scene is y-up: sim `(x, y, z)` is drawn at `(x, z, y)`. Yaw 0 faces sim `-y`. Positive view pitch looks down, on the wire too.
- A warm ambient light and one directional key light. There are no shadow maps.
- A 220 m ground plane, a light blue background, and procedural clouds on procedural maps (`VITE_PROCEDURAL_CLOUDS`).
- The map comes from `client/src/environment/retro_urban_map.ts`: Kenney GLB prefabs placed by the procedural generator or by a static manifest. Its colliders must match the server's.
- A spinning cube stands in for the local player until the match is joined, then it is hidden.

## Colour and materials

- Tone mapping is off. The renderer is set to sRGB output, but that only applies when it draws straight to the canvas (see Known gaps).
- The ground, projectiles and other generated meshes use `MeshToonMaterial` with a 4-step ramp (a 4x1 `DataTexture`, nearest filtering, no mipmaps).
- GLB models keep the materials they were authored with. Building interiors use `MeshStandardMaterial`.
- Textures for muzzle flashes, impacts, decals and clouds are generated at startup (`client/src/rendering/procedural_textures.ts`).

## Passes

By default the renderer draws the scene straight to the canvas, with MSAA. The `Outlines` graphics setting (off by default, it takes about half of each frame) switches to a composer. `main.ts` passes in `EffectComposer`, `RenderPass`, `OutlinePass` and `OutputPass`, and the composer runs:

1. `RenderPass`: the scene.
2. One `OutlinePass` per team colour (two). They only ever select the local debug cube, so with the cube hidden they have nothing to outline. The hit-confirm flash changes these passes too, and is therefore only visible with the cube.
3. One `OutlinePass` for the first-person weapon: near-black, thicker.
4. `OutputPass`: converts linear colour to sRGB for the screen, so both paths show the same colours.

Outline passes work at half resolution. Other players are not outlined. Without the composer classes (as in unit tests) the renderer draws the scene directly. `docs/OUTLINES.md` compares outline techniques.

There is no bloom or anti-aliasing pass, and the canvas's MSAA does not reach the composer's own targets. Colour textures made in code need `colorSpace = SRGBColorSpace`, or they look washed out.

## Frame order

`renderFrame` in `app.ts`:

1. Take the predicted local pose, or the interpolated one before prediction starts.
2. Age projectiles, tracers, muzzle flashes, impacts and decals. Each kind is pooled and capped.
3. Place the camera: smoothed eye height, view smoothing after corrections, and the drop and roll on death.
4. Run the hooks from `main.ts`, which pose remote players at the shared playback time and place the first-person weapon.
5. Draw.

Remote players are drawn slightly in the past. See `docs/NETCODE.md`.

## Players and weapons

- Characters: 11 GLBs in `client/public/assets/characters/ultimate_modular_men`, each with 62 joints and 24 clips. `client/src/players/remote_avatars.ts` loads, clones and animates them. `avatar_rig.ts` layers aim and movement poses, and `hand_grip.ts` attaches weapons using `weapon_mounts.json`.
- The first-person weapon is a separate model attached to the camera (`client/src/environment/weapon_viewmodel.ts`). Its hands are a mesh made in code inside that model (`docs/WEAPONS.md`): one draw call, about 1,700 triangles.

### Compressed models

The character GLBs use `EXT_meshopt_compression`. Create every loader with `createGltfLoader()` (`client/src/assets/gltf_loader.ts`), which registers the decoder. A plain `GLTFLoader` cannot open them, and a unit test fails if one is created anywhere else.

`tools/compress_models.mjs` compresses new or changed models, and its header explains how. Positions, joints, clips and names stay exact. Normals, texture coordinates and skin weights are rounded, which moves skinned vertices by less than 2 mm. Uncompressed originals are in git history.

Files in `client/public` are all shipped. Keep source files (FBX and the like) in `assets_source`.

## Kill cam

`client/src/killcam/stage.ts` replays the last seconds from the killer's eyes with its own avatars, effects and weapon in the same scene. While it runs, `app.setViewOverride` draws that camera and hides the live players, effects and weapon. New live effects must be hidden there too.

## Tests and budgets

- `client/perf/budgets.json` holds the budgets for frame time, startup, memory, snapshot bandwidth and bundle size.
- `tools/perf_check.sh` runs `npm run perf:check`, builds, and checks the size of `client/dist`. `PERF_BUDGET_SCALE=1.5` relaxes budgets on slow machines.
- `npm run test:ui` checks in a browser that the scene draws, decals land and memory stays level.

## Known gaps

- No shadows, and no level of detail or instancing for map prefabs.
- Remote players have no outline or team colour in the scene.
- The three outline passes run even when nothing is selected for two of them. `OutlinePass` returns early in that case, so the cost is small.
