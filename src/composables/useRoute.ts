import { reactive, ref } from "vue"
import { alignByLocation, alignByTime, cumulativeDistances, parseGpx, type GpxTrack } from "@/lib/gpx"
import { readExif } from "@/lib/exif"
import { DEFAULT_BASEMAP, isBasemapKey, type BasemapKey } from "@/lib/basemap"
import { clearActiveMediaBlobs, deleteMediaBlob, loadMediaBlob, saveMediaBlob } from "@/lib/projectStore"

export interface RouteMedia {
  id: number
  name: string
  kind: "photo" | "video"
  distanceM: number | null // null = couldn't place (track has no timestamps)
  progress: number | null
  time: number // file timestamp used to align (epoch ms)
  pauseSec: number // how long the flyover holds on this photo (videos play through)
}

// Shared route state — one loaded GPX track + its aligned media at a time.
export const track = ref<GpxTrack | null>(null)
export const media = ref<RouteMedia[]>([])
export const gpxError = ref<string | null>(null)
export const presetIdx = ref(0) // selected camera preset, carried into the editor
export const basemapKey = ref<BasemapKey>(DEFAULT_BASEMAP) // map style, shared by preview/editor/export
export const gpxSource = ref<{ text: string; name: string } | null>(null) // raw GPX, kept for persistence

let seq = 0

export async function importGpx(file: File) {
  gpxError.value = null
  try {
    const text = await file.text()
    track.value = parseGpx(text, file.name)
    gpxSource.value = { text, name: file.name }
  } catch (e) {
    track.value = null
    gpxSource.value = null
    gpxError.value = e instanceof Error ? e.message : "Failed to load GPX file."
  }
}

/** Rebuild route state from a persisted project (usePersistence, on startup). */
export function hydrateRoute(gpxText: string, gpxName: string, savedMedia: RouteMedia[], savedPresetIdx: number, savedBasemap?: string) {
  track.value = parseGpx(gpxText, gpxName)
  gpxSource.value = { text: gpxText, name: gpxName }
  media.value = savedMedia.map((m) => ({ ...m, pauseSec: m.pauseSec ?? 3 }))
  presetIdx.value = savedPresetIdx
  basemapKey.value = isBasemapKey(savedBasemap) ? savedBasemap : DEFAULT_BASEMAP // records saved before the picker lack it
  seq = savedMedia.reduce((max, m) => Math.max(max, m.id + 1), seq)
}

export async function addMedia(files: FileList | File[]) {
  const t = track.value
  const cum = t ? cumulativeDistances(t.points) : []
  for (const f of Array.from(files)) {
    // Photo EXIF GPS places the shot exactly on the route; without it, the
    // capture time (EXIF DateTimeOriginal, then file timestamp) snaps to the
    // nearest GPX <time>.
    const exif = f.type.startsWith("image") ? await readExif(f) : null
    const time = exif?.timeMs ?? f.lastModified
    if (media.value.some((m) => m.name === f.name && m.time === time)) continue // already added
    let hit: { distanceM: number; progress: number } | null = null
    if (t) {
      if (exif?.lat !== undefined && exif.lon !== undefined) hit = alignByLocation(t, cum, exif.lat, exif.lon)
      hit ??= alignByTime(t, cum, time)
    }
    const id = seq++
    media.value.push({
      id,
      name: f.name,
      kind: f.type.startsWith("video") ? "video" : "photo",
      distanceM: hit?.distanceM ?? null,
      progress: hit?.progress ?? null,
      time,
      pauseSec: 3,
    })
    mediaUrls.set(id, URL.createObjectURL(f))
    saveMediaBlob(id, f).catch(() => {
      // storage unavailable — the object URL still covers this session
    })
  }
}

// Object URLs for media file contents; the blobs themselves live in IndexedDB
// (written once at upload) so the app can show them after a refresh. The map
// is reactive so templates re-render when a URL resolves; `mediaLoads` memoizes
// in-flight and missing blobs so nothing is fetched (or retried) twice.
const mediaUrls = reactive(new Map<number, string>())
const mediaLoads = new Map<number, Promise<string | null>>()

async function loadMediaUrl(id: number): Promise<string | null> {
  try {
    const blob = await loadMediaBlob(id)
    if (!blob) return null
    const url = URL.createObjectURL(blob)
    mediaUrls.set(id, url)
    return url
  } catch {
    return null
  }
}

/** Object URL for a media item's file — sync + reactive for templates; kicks
 * off the IndexedDB load on first read and re-renders when it lands. */
export function mediaUrl(id: number): string | undefined {
  const cached = mediaUrls.get(id)
  if (!cached && !mediaLoads.has(id)) mediaLoads.set(id, loadMediaUrl(id))
  return cached
}

/** Object URL for a media item's file, or null when the blob isn't stored. */
export async function mediaFileUrl(id: number): Promise<string | null> {
  const cached = mediaUrls.get(id)
  if (cached) return cached
  let load = mediaLoads.get(id)
  if (!load) {
    load = loadMediaUrl(id)
    mediaLoads.set(id, load)
  }
  return load
}

/** Remove one media item (list, object URL, and stored blob). */
export function removeMedia(id: number) {
  media.value = media.value.filter((m) => m.id !== id)
  const url = mediaUrls.get(id)
  if (url) URL.revokeObjectURL(url)
  mediaUrls.delete(id)
  mediaLoads.delete(id)
  deleteMediaBlob(id).catch(() => {
    // storage unavailable — the list is already updated
  })
}

/** Place (or re-place) a media item at a route progress fraction (0–1). */
export function placeMedia(id: number, progress: number) {
  const m = media.value.find((x) => x.id === id)
  const t = track.value
  if (!m || !t) return
  const cum = cumulativeDistances(t.points)
  const p = Math.min(Math.max(progress, 0), 1)
  m.progress = p
  m.distanceM = p * (cum[cum.length - 1] ?? 0)
}

/** Clear the in-memory route state only (used when switching projects — the
 * stored blobs of the previous project must survive). */
export function resetRoute() {
  track.value = null
  media.value = []
  gpxError.value = null
  gpxSource.value = null
  for (const url of mediaUrls.values()) URL.revokeObjectURL(url)
  mediaUrls.clear()
  mediaLoads.clear()
}

/** Throw away the current route AND its stored media (the "Change" button —
 * swapping the GPX discards the media aligned to it). */
export function discardRoute() {
  resetRoute()
  clearActiveMediaBlobs().catch(() => {
    // storage unavailable — nothing to clear
  })
}
