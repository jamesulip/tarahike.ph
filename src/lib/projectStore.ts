import type { Keyframe } from "./keyframes"
import type { OverlayWidget } from "./overlayWidgets"
import { parseGpx, trackStats } from "./gpx"
import type { RouteMedia } from "@/composables/useRoute"

// IndexedDB for projects. v3 layout: "projects" (id → StoredProject) so the
// user can keep several routes at once, and "mediaFiles" (`${projectId}:${mediaId}`
// → Blob, written once at upload so autosaves stay small). v1/v2's single-record
// "project" store is migrated into "projects" on startup (record + blob rekey).
// Best-effort everywhere — callers catch failures and carry on in-memory.

export interface ProjectSummary {
  distanceM: number
  ascentM: number
  lon: number // route start, for the home card's static-map thumbnail
  lat: number
}

export interface StoredProject {
  id: string
  name: string
  createdAt: number
  savedAt: number
  gpxText: string
  gpxName: string
  presetIdx: number
  presetKey?: string // stable preset identity ("manual" incl.) — records saved before Relive/Strava lack it
  basemapKey?: string // map style key ("clarity" | "topo" | "carto" | "osm") — records saved before the picker lack it
  media: RouteMedia[]
  timelineKey: string | null // useKeyframes' initializedFor — null = editor never opened
  keyframes: Keyframe[]
  density: number
  videoSec: number | null // target video length; null = real time
  overlays?: OverlayWidget[] // data-overlay widgets on the frame (older records lack it)
  aspectKey?: string // frame aspect ("fit" | "9:16" | "1:1" | "16:9"); stable key, never an index
  fitRatio?: number | null // the editor frame's measured ratio — what "fit" meant when framing
  summary: ProjectSummary | null // home-card stats, computed at save time
}

const DB_NAME = "tarahike"
const PROJECTS = "projects"
const MEDIA_STORE = "mediaFiles"
const LEGACY_STORE = "project"
const LEGACY_KEY = "current"

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 3)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(PROJECTS)) db.createObjectStore(PROJECTS)
      if (!db.objectStoreNames.contains(MEDIA_STORE)) db.createObjectStore(MEDIA_STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function run<T>(storeName: string, mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = op(db.transaction(storeName, mode).objectStore(storeName))
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  } finally {
    db.close()
  }
}

// ---- Projects ---------------------------------------------------------------

export async function listProjects(): Promise<StoredProject[]> {
  const all = await run(PROJECTS, "readonly", (s) => s.getAll() as IDBRequest<StoredProject[]>)
  return (all ?? []).sort((a, b) => b.savedAt - a.savedAt)
}

export async function getProject(id: string): Promise<StoredProject | null> {
  return (await run(PROJECTS, "readonly", (s) => s.get(id) as IDBRequest<StoredProject | undefined>)) ?? null
}

export async function putProject(p: StoredProject): Promise<void> {
  await run(PROJECTS, "readwrite", (s) => s.put(p, p.id))
}

export async function deleteProjectRecord(id: string): Promise<void> {
  await run(PROJECTS, "readwrite", (s) => s.delete(id))
}

// ---- Media blobs (scoped to the open project/draft) -------------------------
// useRoute doesn't know which project is open, so the scope lives here: the
// project manager sets it when opening a project or starting a draft, and all
// blob reads/writes key under it.

let mediaScope: string | null = null

export function setMediaScope(projectId: string | null) {
  mediaScope = projectId
}

export async function saveMediaBlob(mediaId: number, blob: Blob): Promise<void> {
  if (!mediaScope) return
  await run(MEDIA_STORE, "readwrite", (s) => s.put(blob, `${mediaScope}:${mediaId}`))
}

export async function loadMediaBlob(mediaId: number): Promise<Blob | null> {
  if (!mediaScope) return null
  return (await run(MEDIA_STORE, "readonly", (s) => s.get(`${mediaScope}:${mediaId}`) as IDBRequest<Blob | undefined>)) ?? null
}

export async function deleteMediaBlob(mediaId: number): Promise<void> {
  if (!mediaScope) return
  await run(MEDIA_STORE, "readwrite", (s) => s.delete(`${mediaScope}:${mediaId}`))
}

export async function deleteMediaBlobsFor(projectId: string): Promise<void> {
  await run(MEDIA_STORE, "readwrite", (s) => s.delete(IDBKeyRange.bound(`${projectId}:`, `${projectId}:￿`)))
}

/** Drop the open project/draft's blobs (route swapped — its media went with it). */
export async function clearActiveMediaBlobs(): Promise<void> {
  if (mediaScope) await deleteMediaBlobsFor(mediaScope)
}

/** Startup hygiene: drop blobs whose project no longer exists (deleted projects
 * that failed mid-cleanup, abandoned drafts, un-migrated numeric keys). */
export async function sweepOrphanBlobs(validIds: string[]): Promise<void> {
  const valid = new Set(validIds)
  const db = await openDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const cur = db.transaction(MEDIA_STORE, "readwrite").objectStore(MEDIA_STORE).openCursor()
      cur.onsuccess = () => {
        const c = cur.result
        if (!c) return resolve()
        if (!(typeof c.key === "string" && valid.has(c.key.split(":")[0]))) c.delete()
        c.continue()
      }
      cur.onerror = () => reject(cur.error)
    })
  } finally {
    db.close()
  }
}

// ---- v2 → v3 migration -------------------------------------------------------

interface LegacyProject {
  gpxText: string
  gpxName: string
  presetIdx: number
  media: RouteMedia[]
  timelineKey: string | null
  keyframes: Keyframe[]
  density: number
  videoSec?: number | null
  savedAt: number
}

/** One-time migration: the old single "current" record becomes a listed project
 * and its blob keys gain the project prefix. Returns the new id (so startup can
 * keep the user in that project) or null when there's nothing to migrate. */
export async function migrateLegacyProject(): Promise<string | null> {
  const db = await openDb()
  try {
    if (!db.objectStoreNames.contains(LEGACY_STORE)) return null
    const legacy = await new Promise<LegacyProject | undefined>((resolve, reject) => {
      const req = db.transaction(LEGACY_STORE, "readonly").objectStore(LEGACY_STORE).get(LEGACY_KEY)
      req.onsuccess = () => resolve(req.result as LegacyProject | undefined)
      req.onerror = () => reject(req.error)
    })
    if (!legacy?.gpxText) return null

    const id = crypto.randomUUID()
    let summary: ProjectSummary | null = null
    let name = String(legacy.gpxName ?? "route").replace(/\.gpx$/i, "")
    try {
      const t = parseGpx(legacy.gpxText, legacy.gpxName ?? "route.gpx")
      const stats = trackStats(t)
      summary = { distanceM: stats.distanceM, ascentM: stats.ascentM, lon: t.points[0].lon, lat: t.points[0].lat }
      name = t.name || name
    } catch {
      // unparseable text — card just shows no stats
    }
    await putProject({
      id,
      name,
      createdAt: legacy.savedAt ?? Date.now(),
      savedAt: legacy.savedAt ?? Date.now(),
      gpxText: legacy.gpxText,
      gpxName: legacy.gpxName ?? "route.gpx",
      presetIdx: legacy.presetIdx ?? 0,
      media: (legacy.media ?? []).map((m) => ({ ...m, pauseSec: m.pauseSec ?? 3 })),
      timelineKey: legacy.timelineKey ?? null,
      keyframes: legacy.keyframes ?? [],
      density: legacy.density ?? 1,
      videoSec: legacy.videoSec ?? null,
      summary,
    })

    // Rekey this project's blobs from the old bare numeric media ids.
    await new Promise<void>((resolve, reject) => {
      const store = db.transaction(MEDIA_STORE, "readwrite").objectStore(MEDIA_STORE)
      const cur = store.openCursor()
      cur.onsuccess = () => {
        const c = cur.result
        if (!c) return resolve()
        if (typeof c.key === "number") {
          store.put(c.value, `${id}:${c.key}`)
          c.delete()
        }
        c.continue()
      }
      cur.onerror = () => reject(cur.error)
    })

    await new Promise<void>((resolve, reject) => {
      const req = db.transaction(LEGACY_STORE, "readwrite").objectStore(LEGACY_STORE).delete(LEGACY_KEY)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
    return id
  } finally {
    db.close()
  }
}
