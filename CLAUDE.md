# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

- `npm run dev` — Vite dev server. **The user usually has this running already — check (`pgrep -fl vite`, try ports 5173/5174) before starting one, and never `pkill -f vite`.**
- `npm run build` — type-checks with `vue-tsc -b` then builds; **this is the only correctness gate** (no test runner or linter). TypeScript is strict (`noUnusedLocals`/`noUnusedParameters`/`noFallthroughCasesInSwitch`).
- **No map API key required** — the app uses keyless tiles (Esri World Imagery + CARTO labels + AWS Terrarium DEM), configured in `src/lib/basemap.ts`. `.env` is not needed to run. Optional: `VITE_STRAVA_CLIENT_ID`/`VITE_STRAVA_CLIENT_SECRET` (see `.env.example`) enable "Connect Strava" on `/new` — without them the button is hidden.

## What this is

tarahike.ph turns a hiker's GPX track (plus optional photos/videos) into a cinematic Mapbox flyover video. Mobile-first Vue 3 SPA, multi-project, 5-screen flow: **Projects home (`/`) → Project setup (`/new`: import GPX + media, name it, Create) → Preview (`/preview`) → Keyframe editor (`/editor`) → Export (`/export`: renders a real MP4)**. Routes are lazy-loaded in `src/router/index.ts`; a global guard awaits the IndexedDB restore (`usePersistence`'s `restored` promise — reloads the last-open project), then bounces preview/editor back to `/` when no track is loaded. `public/ridge_loop.gpx` is the bundled sample route.

## Architecture

- **Stack:** Vue 3 `<script setup>` SFCs, Vite, Tailwind v4 (theme lives in `src/style.css`, no config file), vue-router, maplibre-gl, `@lucide/vue`, shadcn-vue. `@/` aliases `src/`.

- **Shared state is module-level composables, not a store:**
  - `src/composables/useRoute.ts` — parsed `track`, aligned `media`, `gpxError`, selected `presetIdx`, raw `gpxSource` (kept for persistence). Media alignment order: **EXIF GPS first** (`src/lib/exif.ts`, snapped to the nearest track point within 1 km via `alignByLocation`), else capture time (EXIF `DateTimeOriginal` → file `lastModified` → nearest GPX `<time>`, within 30 min); `distanceM: null` means "couldn't place" (fixable later via `placeMedia` — the editor's place-at-playhead menu, or dragging a timeline media dot). Media file contents live in the `mediaFiles` IndexedDB store behind an object-URL cache — `mediaUrl(id)` sync + reactive for templates, `mediaFileUrl(id)` async; `removeMedia(id)` drops list entry, URL, and blob together.
  - `src/composables/useKeyframes.ts` — editor timeline: `keyframes`, `playback`, undo/redo, `addKeyframe` (captures the live map camera via `mapRef`), keyframe edit ops (`updateKeyframe`, `moveKeyframe`/`beginKeyframeDrag`, `goToKeyframe`), marker math (`currentRoutePoint` at constant 16 m/s). `initTimeline(presetKey)` fills the timeline once per preset+track so edits survive navigation; `"manual"` starts empty.
  - `src/composables/useOverlays.ts` — data-overlay widgets (elevation graph, speed/altitude/distance/time/grade tiles) + the persisted frame `aspectKey` (`"fit" | "9:16" | "1:1" | "16:9"` — string key, never an index). Widget layout is normalized (`x,y` = frame fractions, `w,h` = short-side fractions). **One draw path**: `src/lib/overlayWidgets.ts` `drawOverlays()` renders the widgets for BOTH the live editor canvas (`src/components/OverlayLayer.vue` — DOM proxies only for drag/resize/selection) and the export compositor, so the editor frame and the MP4 match by construction; never add a DOM-rendered widget. Data series come from `src/lib/telemetry.ts` (memoized per track; speed needs GPX timestamps — `hasTime`).
  - `src/lib/exporter.ts` + `src/pages/ExportPage.vue` — **MP4 export**: WebCodecs `VideoEncoder` + `mp4-muxer` over a dedicated hidden map (`canvasContextAttributes: { preserveDrawingBuffer: true }`, `fadeDuration: 0`, `maxTileCacheSize: 1000`, DPR pinned to 1 so GL pixels = output pixels). A **pre-warm pass** (`prewarmTiles`) flies the whole camera path once at a coarse ~200-sample stride awaiting `idle`, filling MapLibre's tile cache + browser HTTP cache so the encode loop reads tiles from RAM instead of the network (keeps frames sharp — no half-loaded tiles baked in — and fast; reported via `onPrewarm`). Deterministic frame schedule: flyover segments (compressed by `playbackRate`) interleaved with media dwells (photos hold `pauseSec`; videos seek per frame, muted). Per frame: `jumpTo(cameraAt)` → await `idle` (timeout-raced; fast mode uses a shorter ceiling) → composite map + route dot + overlays. Unsupported browsers (no H.264 WebCodecs) get a notice; the whole MP4 buffers in RAM (`ArrayBufferTarget`).
  - `src/lib/strava.ts` + `src/composables/useStrava.ts` + `src/components/StravaActivityDrawer.vue` — **Strava import** (optional, env-gated): client-side OAuth authorization-code flow (Strava has no PKCE, so the client secret lives in the Vite env/bundle by design; tokens in localStorage `tarahike:strava:auth`, auto-refresh). `/new` is the redirect URI — `UploadPage.onMounted` handles `?code=`, then the drawer lists activities (paged) and an import fetches the latlng/altitude/time streams and renders GPX text through the normal `importGpx` pipeline.
  - `src/composables/usePersistence.ts` + `src/lib/projectStore.ts` — the **project manager**: multiple projects in IndexedDB (db `tarahike` v3: `projects` store, id → full record incl. raw GPX text, media metadata, preset, density, keyframes, `videoSec`, home-card `summary`; plus `mediaFiles`, `${projectId}:${mediaId}` → Blob, written once at upload so autosaves stay small; v2's single-record store migrates on startup). The **new-project flow is a draft**: media blobs get a scope (`setMediaScope`) but nothing persists until `createProject()`; created projects autosave (debounced 400 ms) and the last-open id (localStorage) restores on startup via the exported `restored` promise (awaited by the router guard). Orphan blobs are swept at startup. Best-effort: storage failures are swallowed. Editor's trash and home-card delete both go through `deleteProject`.

- **The camera pipeline (ported from `~/Documents/GitHub/Personal/gpx-route-test` — the reference implementation):**
  1. `src/lib/gpx.ts` — `parseGpx` via browser-native `DOMParser` (no library), with stationary-break removal (`cleanTrack`); plus `trackStats`/`alignByTime` for the Upload screen.
  2. `src/lib/keyframes.ts` — `generateKeyframes(track, preset)`: resamples to 50 m, detects POIs (turns >50°, peaks >30 m prominence), places keyframes (even spacing + POIs) shaped by the preset's `STYLES` entry, then rescales the timeline to match the 16 m/s route marker and clamps pan rate. `cameraAt(kfs, t)` interpolates the full Mapbox camera with a Catmull-Rom/cardinal spline (tension 0.5, unwrapped bearings).
  3. Pages drive the map with `map.jumpTo(cameraAt(...))` per rAF frame — the spline does the smoothing, not Mapbox easing.
  - `src/lib/presets.ts` is the UI list (9 presets + `MANUAL_PRESET`; append-only — `presetIdx` persists as an index, remapped through the stored `presetKey` in usePersistence); preset `key`s map to `CinematicPreset` in keyframes.ts and to lucide glyphs in `src/lib/presetIcons.ts`. `src/lib/routeAnalysis.ts` (used by Preview for stats/pins) and `src/lib/camera.ts`/`geo.ts` are supporting math.

- **MapLibre gotchas (were real bugs here):**
  - `maplibre-gl.css` forces the container to `position: relative`, cancelling Tailwind `absolute inset-0` stretch — give map containers explicit `size-full` **and** a `ResizeObserver` → `map.resize()`, or the canvas silently falls back to 300px tall.
  - All three map pages (Preview, Editor, Export) build the map from `src/lib/basemap.ts`: `SATELLITE_STYLE` (the keyless Esri+CARTO raster style, passed as `style`) + `addTerrainAndSky(map)` in `map.on("load")` (Terrarium `raster-dem` at exaggeration 1.2 — tiles top out at z13, MapLibre overzooms; `setSky` recreates the old cream `setFog` haze, which has no MapLibre equivalent). Route line `#c1552e`; position marker is an orange dot div (`bg-orange-500 border-2 border-white`). Antialias/preserveDrawingBuffer go through `canvasContextAttributes` (MapLibre 5), not top-level options.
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

- **Export has no WebM fallback** — browsers without H.264 WebCodecs (older Firefox) see an unsupported notice; the designed fallback slot is where `pickCodec` returns null. Exported videos carry no audio track.
- **EXIF is hand-rolled, JPEG-only** — `src/lib/exif.ts` reads GPS + DateTimeOriginal from JPEG APP1 (the `exifr` dep was declined); HEIC/PNG/videos fall back to file timestamp, and files with neither show "couldn't place".
- **No static-map imagery** — the keyless tile stack has no static-image API, so the old Mapbox Static Images thumbnails are gone: home-card thumbs (`ProjectsPage`), the editor filmstrip lane, and the export poster are now decorative forest-gradient tiles / icons.
- `ponytail:` comments mark known shortcuts with their upgrade paths (e.g. keyframes.ts terrain anti-clip uses the route's own elevation envelope, not a DEM query).
