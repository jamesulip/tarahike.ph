import { ref, watch } from "vue"
import { basemapKey, gpxSource, hydrateRoute, media, presetIdx, resetRoute, track } from "./useRoute"
import { density, hydrateTimeline, keyframes, resetTimeline, timelineSnapshot, videoSec } from "./useKeyframes"
import { aspectKey, fitRatio, hydrateOverlays, overlaySnapshot, resetOverlays, widgets } from "./useOverlays"
import {
  deleteProjectRecord,
  deleteMediaBlobsFor,
  getProject,
  listProjects,
  migrateLegacyProject,
  putProject,
  setMediaScope,
  sweepOrphanBlobs,
  type StoredProject,
} from "@/lib/projectStore"
import { trackStats } from "@/lib/gpx"
import { DEFAULT_BASEMAP } from "@/lib/basemap"
import { CAMERA_PRESETS, MANUAL_PRESET } from "@/lib/presets"

// Project manager. The user keeps multiple projects in IndexedDB; exactly one
// is "open" (its state lives in useRoute/useKeyframes). A *draft* is the
// new-project flow before "Create": it has a media-blob scope but no record —
// nothing persists until createProject(), and an abandoned draft's blobs are
// swept on the next startup. Once created, every change autosaves (debounced
// 400 ms), and the last-open project is restored on startup so a refresh in
// /preview or /editor keeps working. Best-effort: storage failures never block.

const LAST_KEY = "tarahike:lastProject"

export const projects = ref<StoredProject[]>([])
export const activeProjectId = ref<string | null>(null) // created projects only — null while drafting
export const projectName = ref("")

let draftId: string | null = null
let createdAt = 0
let hydrating = true // suppress autosave while restoring/switching

function lsGet(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function lsSet(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // private browsing — refresh just lands on the project list
  }
}

export async function refreshProjects() {
  try {
    projects.value = await listProjects()
  } catch {
    projects.value = []
  }
}

/** presetIdx is an index into CAMERA_PRESETS (out of range = Manual), so records
 * carry the stable presetKey and are remapped here — appending presets never
 * re-points a save. Key-less records predate Relive/Strava: 0–6 still match,
 * and 7 could only mean Manual. */
function presetIndexOf(p: StoredProject): number {
  if (!p.presetKey) return p.presetIdx >= 7 ? CAMERA_PRESETS.length : p.presetIdx
  if (p.presetKey === MANUAL_PRESET.key) return CAMERA_PRESETS.length
  return Math.max(0, CAMERA_PRESETS.findIndex((x) => x.key === p.presetKey))
}

function applyProject(p: StoredProject) {
  setMediaScope(p.id)
  hydrateRoute(p.gpxText, p.gpxName, p.media, presetIndexOf(p), p.basemapKey)
  hydrateTimeline({ key: p.timelineKey, keyframes: p.keyframes, density: p.density, videoSec: p.videoSec ?? null })
  hydrateOverlays(p.overlays, p.aspectKey, p.fitRatio)
  activeProjectId.value = p.id
  projectName.value = p.name
  createdAt = p.createdAt
  draftId = null
}

async function restore() {
  try {
    const migratedId = await migrateLegacyProject().catch(() => null)
    await refreshProjects()
    sweepOrphanBlobs(projects.value.map((p) => p.id)).catch(() => {})
    const last = migratedId ?? lsGet(LAST_KEY)
    const saved = last ? projects.value.find((p) => p.id === last) : undefined
    if (saved) {
      applyProject(saved)
      lsSet(LAST_KEY, saved.id)
    }
  } catch {
    // unreadable storage — start with an empty list
  }
  hydrating = false
}

/** Resolves once the last-open project (if any) is back in memory. */
export const restored = restore()

/** Flush any pending debounced autosave NOW (snapshotRecord reads state
 * synchronously, so this captures the outgoing project before a switch). */
function flushPersist() {
  clearTimeout(timer)
  void persist()
}

/** Wipe the working state and open a fresh draft (the new-project flow). */
export function startDraft() {
  flushPersist() // the previous project's last edit must not die in the debounce window
  activeProjectId.value = null
  projectName.value = ""
  createdAt = 0
  presetIdx.value = 0 // fresh projects start on Follow, not the last project's pick
  basemapKey.value = DEFAULT_BASEMAP
  resetTimeline()
  resetRoute()
  resetOverlays()
  draftId = crypto.randomUUID()
  setMediaScope(draftId)
  lsSet(LAST_KEY, null)
}

/** Make sure blob writes have a scope when /new is reached directly. */
export function ensureDraft() {
  if (!activeProjectId.value && !draftId) startDraft()
}

function snapshotRecord(): StoredProject | null {
  const src = gpxSource.value
  const t = track.value
  if (!src || !t || !activeProjectId.value) return null
  const timeline = timelineSnapshot()
  const stats = trackStats(t)
  return {
    id: activeProjectId.value,
    name: projectName.value.trim() || t.name || src.name,
    createdAt: createdAt || Date.now(),
    savedAt: Date.now(),
    gpxText: src.text,
    gpxName: src.name,
    presetIdx: presetIdx.value,
    presetKey: (CAMERA_PRESETS[presetIdx.value] ?? MANUAL_PRESET).key,
    basemapKey: basemapKey.value,
    media: media.value.map((m) => ({ ...m })),
    timelineKey: timeline.key,
    keyframes: timeline.keyframes,
    density: timeline.density,
    videoSec: timeline.videoSec,
    ...overlaySnapshot(),
    summary: { distanceM: stats.distanceM, ascentM: stats.ascentM, lon: t.points[0].lon, lat: t.points[0].lat },
  }
}

/** Promote the current draft into a stored project (the "Create" button). */
export async function createProject(): Promise<boolean> {
  if (!track.value || !gpxSource.value || !draftId) return false
  activeProjectId.value = draftId
  draftId = null
  createdAt = Date.now()
  const rec = snapshotRecord()
  if (!rec) return false
  try {
    await putProject(rec)
  } catch {
    // storage unavailable — the project lives in memory for this session
  }
  lsSet(LAST_KEY, rec.id)
  await refreshProjects()
  return true
}

/** Load a stored project into the working state. */
export async function openProject(id: string): Promise<boolean> {
  const p = projects.value.find((x) => x.id === id)
  if (!p) return false
  flushPersist() // capture the outgoing project's last edit before switching
  hydrating = true
  resetTimeline()
  resetRoute()
  applyProject(p)
  lsSet(LAST_KEY, id)
  hydrating = false
  return true
}

/** Delete a project (record + media blobs); resets state if it was open. */
export async function deleteProject(id: string) {
  // A pending autosave firing mid-delete would re-insert the record AFTER the
  // delete lands (with its blobs already gone) — kill it first.
  clearTimeout(timer)
  try {
    await deleteProjectRecord(id)
    await deleteMediaBlobsFor(id)
  } catch {
    // storage unavailable — refreshProjects below reflects whatever remains
  }
  if (activeProjectId.value === id) {
    activeProjectId.value = null
    projectName.value = ""
    createdAt = 0
    resetTimeline()
    resetRoute()
    resetOverlays()
    setMediaScope(null)
    lsSet(LAST_KEY, null)
  }
  await refreshProjects()
}

async function persist() {
  const rec = snapshotRecord()
  if (!rec) {
    // "Change" on a created project discards the route AND its media blobs
    // (discardRoute) before a new GPX exists. Keep the stored record honest —
    // otherwise abandoning the swap leaves it listing media whose blobs are gone.
    if (activeProjectId.value && !track.value) {
      try {
        const p = await getProject(activeProjectId.value)
        if (p && p.media.length > 0) await putProject({ ...p, media: [], savedAt: Date.now() })
      } catch {
        // storage unavailable — nothing to reconcile
      }
    }
    return // draft or no route — nothing stored until Create
  }
  try {
    await putProject(rec)
  } catch {
    // storage unavailable (private browsing, quota) — keep working in memory
  }
}

let timer: ReturnType<typeof setTimeout> | undefined
watch(
  [track, media, presetIdx, basemapKey, keyframes, density, videoSec, projectName, widgets, aspectKey, fitRatio],
  () => {
    if (hydrating) return
    clearTimeout(timer)
    timer = setTimeout(persist, 400)
  },
  { deep: true },
)
