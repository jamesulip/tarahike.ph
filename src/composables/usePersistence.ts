import { watch } from "vue"
import { gpxSource, hydrateRoute, media, presetIdx, track } from "./useRoute"
import { density, hydrateTimeline, keyframes, timelineSnapshot, videoSec } from "./useKeyframes"
import { clearProject, loadProject, saveProject } from "@/lib/projectStore"

// Best-effort project persistence: restore the saved project once on startup
// (the router guard awaits `restored`, so refreshing /preview or /editor keeps
// the loaded route) and autosave to IndexedDB, debounced, on every change to
// route / media / preset / keyframes. Storage failures never block the app.

let hydrating = true // suppress autosave while restoring

async function restore() {
  try {
    const saved = await loadProject()
    if (saved?.gpxText) {
      hydrateRoute(saved.gpxText, saved.gpxName, saved.media, saved.presetIdx)
      hydrateTimeline({ key: saved.timelineKey, keyframes: saved.keyframes, density: saved.density, videoSec: saved.videoSec ?? null })
    }
  } catch {
    // unreadable / corrupt record — start fresh
  }
  hydrating = false
}

/** Resolves once the saved project (if any) is back in memory. */
export const restored = restore()

async function persist() {
  try {
    const src = gpxSource.value
    if (!src || !track.value) {
      await clearProject()
      return
    }
    const timeline = timelineSnapshot()
    await saveProject({
      gpxText: src.text,
      gpxName: src.name,
      presetIdx: presetIdx.value,
      media: media.value.map((m) => ({ ...m })),
      timelineKey: timeline.key,
      keyframes: timeline.keyframes,
      density: timeline.density,
      videoSec: timeline.videoSec,
      savedAt: Date.now(),
    })
  } catch {
    // storage unavailable (private browsing, quota) — keep working in memory
  }
}

let timer: ReturnType<typeof setTimeout> | undefined
watch(
  [track, media, presetIdx, keyframes, density, videoSec],
  () => {
    if (hydrating) return
    clearTimeout(timer)
    timer = setTimeout(persist, 400)
  },
  { deep: true },
)
