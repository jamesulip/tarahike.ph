# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

- `npm run dev` — Vite dev server. **The user usually has this running already — check (`pgrep -fl vite`, try ports 5173/5174) before starting one, and never `pkill -f vite`.**
- `npm run build` — type-checks with `vue-tsc -b` then builds; **this is the only correctness gate** (no test runner or linter). TypeScript is strict (`noUnusedLocals`/`noUnusedParameters`/`noFallthroughCasesInSwitch`).
- Requires `VITE_MAPBOX_TOKEN` in `.env` (set; `.env.example` documents it).

## What this is

tarahike.ph turns a hiker's GPX track (plus optional photos/videos) into a cinematic Mapbox flyover video. Mobile-first Vue 3 SPA, 4-screen flow: **Upload (`/`) → Preview (`/preview`) → Keyframe editor (`/editor`) → Export (not built)**. Routes are lazy-loaded in `src/router/index.ts`; a global guard bounces any non-upload route back to `/` when no track is loaded. `public/ridge_loop.gpx` is the bundled sample route.

## Architecture

- **Stack:** Vue 3 `<script setup>` SFCs, Vite, Tailwind v4 (theme lives in `src/style.css`, no config file), vue-router, mapbox-gl, `@lucide/vue`, shadcn-vue. `@/` aliases `src/`.

- **Shared state is module-level composables, not a store:**
  - `src/composables/useRoute.ts` — parsed `track`, aligned `media`, `gpxError`, selected `presetIdx`. Media are aligned to the route **by file timestamp only** (`lastModified` → nearest GPX `<time>`); `distanceM: null` means "couldn't place".
  - `src/composables/useKeyframes.ts` — editor timeline: `keyframes`, `playback`, undo/redo, `addKeyframe` (captures the live map camera via `mapRef`), marker math (`currentRoutePoint` at constant 16 m/s). `initTimeline(presetKey)` fills the timeline once per preset+track so edits survive navigation; `"manual"` starts empty.

- **The camera pipeline (ported from `~/Documents/GitHub/Personal/gpx-route-test` — the reference implementation):**
  1. `src/lib/gpx.ts` — `parseGpx` via browser-native `DOMParser` (no library), with stationary-break removal (`cleanTrack`); plus `trackStats`/`alignByTime` for the Upload screen.
  2. `src/lib/keyframes.ts` — `generateKeyframes(track, preset)`: resamples to 50 m, detects POIs (turns >50°, peaks >30 m prominence), places keyframes (even spacing + POIs) shaped by the preset's `STYLES` entry, then rescales the timeline to match the 16 m/s route marker and clamps pan rate. `cameraAt(kfs, t)` interpolates the full Mapbox camera with a Catmull-Rom/cardinal spline (tension 0.5, unwrapped bearings).
  3. Pages drive the map with `map.jumpTo(cameraAt(...))` per rAF frame — the spline does the smoothing, not Mapbox easing.
  - `src/lib/presets.ts` is the UI list (7 presets + `MANUAL_PRESET`); preset `key`s map to `CinematicPreset` in keyframes.ts and to lucide glyphs in `src/lib/presetIcons.ts`. `src/lib/routeAnalysis.ts` (used by Preview for stats/pins) and `src/lib/camera.ts`/`geo.ts` are supporting math.

- **Mapbox gotchas (both were real bugs here):**
  - `mapbox-gl.css` forces the container to `position: relative`, cancelling Tailwind `absolute inset-0` stretch — give map containers explicit `size-full` **and** a `ResizeObserver` → `map.resize()`, or the canvas silently falls back to 300px tall.
  - Both map pages use satellite-streets-v12 + `raster-dem` terrain (exaggeration 1.2) + fog; route line `#c1552e`; position marker is an orange dot div (`bg-orange-500 border-2 border-white`).
  - Editor rule: only steer the camera during playback/scrub — otherwise the map stays free for the user to frame a keyframe; grabbing the map pauses playback.

- **UI components** follow the shadcn-vue convention: `src/components/ui/<name>/` with a `.vue` + `index.ts` re-export (+ `cva()` variants where applicable — see `button/index.ts`). Add new ones via `npx shadcn-vue@latest add <name>` (style `reka-nova` in `components.json`). Note the generated `Card` bakes in `overflow-hidden` — override when content must not clip.

## Design source of truth

Screen designs live in the Claude Design project **"Cinematic Route Design System"** (projectId `30b26a8f-fb72-4e79-a7b0-c5387f304729`), readable via the DesignSync MCP tool — per-screen HTML mocks under `ui_kits/app/` (e.g. `Route Preview - Grid picker.html`) and `uploads/mocks/` (e.g. `keyframe-editor-mock.html` for the editor, `export-preview-mock.html` for the unbuilt Export screen). When building a new screen, fetch its mock first and match it exactly, mapped to the tokens below.

## Design system — "Cinematic Route"

Match existing values exactly rather than inventing new ones.

- **Tokens in `src/style.css`:** HSL base channels (`--cream-*`, `--forest-*`, `--terracotta-*`) mapped to shadcn vars — **terracotta = `primary`**, cream = background/muted, forest = foreground. Map/glass surfaces use the design-only tokens (`--glass-*`, `--on-map-*`, `--sheet-*`, `--shadow-*`, `--accent-tint`).
- **Fonts:** `font-sans` = Work Sans (body/UI), `font-serif` = Bitter (screen titles, stat values).
- **Radius** base 12px; components often use explicit `rounded-[10px]`/`rounded-[14px]`.
- **Voice:** calm, plain, terse. Sentence case; uppercase only for micro-labels. Buttons are verbs. Metric units spaced and signed ("9.4 km", "+660 m"); durations `m:ss`; filenames `lowercase_with_underscores`. No hype, no emoji.

## Deliberate gaps

- **Export screen (§4)** — Editor's Export button is a no-op until built.
- **Media alignment is timestamp-only** — no EXIF GPS (user declined the `exifr` dep); files without usable timestamps show "couldn't place".
- `ponytail:` comments mark known shortcuts with their upgrade paths (e.g. keyframes.ts terrain anti-clip uses the route's own elevation envelope, not a DEM query).
