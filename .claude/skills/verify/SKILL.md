---
name: verify
description: Drive tarahike.ph in a headless browser to verify changes end-to-end (build/launch/drive recipe).
---

# Verifying tarahike.ph changes

## Launch

- Dev server is usually already running — check `pgrep -fl vite`, then probe ports 5173/5174 with curl. Never start a second one or `pkill -f vite`; never kill the user's.
- `npm run build` is the only static gate (vue-tsc + vite build). It does not verify runtime behavior.

## Drive (headless browser)

No Playwright in the repo, but browser binaries are cached. Recipe that works:

1. In the scratchpad: `npm init -y && npm i playwright-core` (no browser download needed).
2. Launch the cached Chromium — pick the newest `chromium-*` under `~/Library/Caches/ms-playwright/`:
   ```js
   chromium.launch({
     executablePath: "~/Library/Caches/ms-playwright/chromium-<rev>/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
     headless: true,
     args: ["--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"], // MapLibre WebGL works under SwiftShader
   })
   ```
3. Viewport 412×915 (the app is mobile-first).
4. Collect `page.on("console")` errors and `page.on("pageerror")` — MapLibre failures often surface only there while the map still looks fine.

## Reaching each screen

- Fastest path to a loaded project: goto `/new` → click "Try sample route" (loads the bundled `public/ridge_loop.gpx`) → click "Create project" → lands on `/preview`.
- `/preview` and `/editor` bounce to `/` without a loaded track (router guard), so always go through the flow above first. The headless profile is ephemeral — each launch starts with empty IndexedDB.
- Preview → Editor: click the "Continue" button. Editor → Export: click "Export".
- Map tiles + terrain need ~5–6 s to settle after any navigation or style change before a screenshot is meaningful.

## Gotchas

- Persistence checks: reload the page and inspect UI state (autosave debounce is 400 ms — wait before reloading).
- A full MP4 export renders in real time (minutes) — too slow to drive; verify export-affecting changes on the settings screen + the shared code paths exercised by preview/editor.
