import { ref } from "vue"
import { alignByTime, cumulativeDistances, parseGpx, type GpxTrack } from "@/lib/gpx"

export interface RouteMedia {
  id: number
  name: string
  kind: "photo" | "video"
  distanceM: number | null // null = couldn't place (track has no timestamps)
  progress: number | null
  time: number // file timestamp used to align (epoch ms)
}

// Shared route state — one loaded GPX track + its aligned media at a time.
export const track = ref<GpxTrack | null>(null)
export const media = ref<RouteMedia[]>([])
export const gpxError = ref<string | null>(null)
export const presetIdx = ref(0) // selected camera preset, carried into the editor

let seq = 0

export async function importGpx(file: File) {
  gpxError.value = null
  try {
    track.value = parseGpx(await file.text(), file.name)
  } catch (e) {
    track.value = null
    gpxError.value = e instanceof Error ? e.message : "Failed to load GPX file."
  }
}

export function addMedia(files: FileList) {
  const t = track.value
  const cum = t ? cumulativeDistances(t.points) : []
  for (const f of Array.from(files)) {
    const hit = t ? alignByTime(t, cum, f.lastModified) : null
    media.value.push({
      id: seq++,
      name: f.name,
      kind: f.type.startsWith("video") ? "video" : "photo",
      distanceM: hit?.distanceM ?? null,
      progress: hit?.progress ?? null,
      time: f.lastModified,
    })
  }
}

export function resetRoute() {
  track.value = null
  media.value = []
  gpxError.value = null
}
