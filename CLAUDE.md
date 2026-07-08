# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

- `npm run dev` — Vite dev server
- `npm run build` — type-checks with `vue-tsc -b` then builds; **this is the only way to type-check** (no separate lint/test setup)
- `npm run preview` — serve the production build

No test runner or linter is configured. TypeScript is strict (`noUnusedLocals`/`noUnusedParameters`/`noFallthroughCasesInSwitch`), so `npm run build` is the correctness gate.

## What this is

tarahike.ph turns a hiker's GPX track (plus optional photos/videos) into a cinematic route flyover video. It's a mobile-first Vue 3 SPA. The intended flow is 4 screens — **Upload → Preview → Keyframe editor → Export** — but only the Upload screen exists so far. `src/router/index.ts` has a single `/` route → `UploadPage.vue`; add screens as new pages + routes there.

## Architecture

- **Stack:** Vue 3 `<script setup>` SFCs, Vite, Tailwind v4 (`@tailwindcss/vite`, no config file — theme lives in CSS), vue-router, `@lucide/vue` icons, VueUse.
- **`@/` aliases `src/`** (vite + tsconfig).
- **UI components** live in `src/components/ui/<name>/` following the shadcn-vue convention: a `.vue` file plus an `index.ts` that re-exports it and, where the component has variants, a `cva()` variant map (see `button/index.ts`, `badge/index.ts`). `cn()` in `src/lib/utils.ts` (clsx + tailwind-merge) merges classes. Add new shadcn-vue components via the shadcn-vue MCP tools (`components.json` is configured, style `reka-nova`).

## Design system — "Cinematic Route"

This is the load-bearing detail. The palette, type, and spacing are deliberate; match them exactly rather than inventing values.

- **Tokens are in `src/style.css`**, not a JS config. Base HSL channels (`--cream-*`, `--forest-*`, `--terracotta-*`) map to shadcn semantic vars. **terracotta = `primary`**, cream = background/muted, forest = foreground. There are also design-only tokens with no shadcn equivalent (`--glass-*`, `--on-map-*`, `--sheet-*`, `--shadow-*`) for map/glass surfaces.
- **Fonts:** `font-sans` = Work Sans (body/UI), `font-serif` = Bitter (headings/titles). Use `font-serif` for screen titles.
- **Radius** base `--radius: 12px`; components often use explicit `rounded-[10px]`.
- Reference values also live in the user's memory notes (`tarahike-design-system`, `tarahike-app-flow`).

## Content voice

Calm, plain, outdoorsy, terse. **Sentence case everywhere**; uppercase only for micro-labels (badges, section eyebrows). Buttons are verbs ("Continue", "Try sample route"). Metric units spaced and signed ("9.4 km", "+660 m"); durations `m:ss`. Filenames `lowercase_with_underscores` (`ridge_loop.gpx`). No hype, no emoji.

## Not built yet

The GPX/media pipeline is stubbed. `UploadPage.vue` lists dropped files by name only — EXIF GPS extraction and snap-to-route placement are deliberate TODOs (marked with a `ponytail:` comment). The 7 camera presets (Follow, First Person, Fly Along, Orbit, Reveal, Scenic, Documentary) are defined as a chip row but have no behavior yet.
