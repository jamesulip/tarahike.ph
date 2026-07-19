import { computed, reactive, ref, shallowRef } from "vue"
import type { Map as MapLibreMap } from "maplibre-gl"
import { track } from "./useRoute"
import { resampleByDistance, SPEED_MS } from "@/lib/camera"
import { generateKeyframes, type CinematicPreset, type Keyframe } from "@/lib/keyframes"

// Shared keyframe/playback state for the editor (ported from
// gpx-route-test/src/composables/useKeyframes.ts). The map instance is exposed
// here so the editor UI can capture / drive the camera without prop-drilling.
export const mapRef = shallowRef<MapLibreMap>()
export const keyframes = ref<Keyframe[]>([])

export const playback = reactive({
  playing: false,
  timeSec: 0,
})

/** Timeline selection (editor UI state — the pill on mobile, the inspector on
 * desktop). Lives here so both can bind it without prop-drilling; not persisted. */
export const selectedKfId = ref<number | null>(null)


export const duration = computed(() => keyframes.value[keyframes.value.length - 1]?.t ?? 0)

let nextId = 1

// ---- Undo / redo (snapshots of the keyframe list) -------------------------
const undoStack = ref<Keyframe[][]>([])
const redoStack = ref<Keyframe[][]>([])
export const canUndo = computed(() => undoStack.value.length > 0)
export const canRedo = computed(() => redoStack.value.length > 0)

function pushHistory() {
  undoStack.value.push(keyframes.value.map((k) => ({ ...k })))
  redoStack.value = []
}
export function undo() {
  if (!undoStack.value.length) return
  redoStack.value.push(keyframes.value.map((k) => ({ ...k })))
  keyframes.value = undoStack.value.pop()!
}
export function redo() {
  if (!redoStack.value.length) return
  undoStack.value.push(keyframes.value.map((k) => ({ ...k })))
  keyframes.value = redoStack.value.pop()!
}

// ---- Keyframe CRUD ---------------------------------------------------------
function captureCamera(): Omit<Keyframe, "id" | "t"> | null {
  const map = mapRef.value
  if (!map) return null
  const c = map.getCenter()
  return { lng: c.lng, lat: c.lat, zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() }
}

/** Capture the current map camera as a NEW keyframe: at the playhead if that
 * spot is free, otherwise appended 5 s after the last keyframe. */
export function addKeyframe() {
  const cam = captureCamera()
  if (!cam) return
  pushHistory()
  const kfs = keyframes.value
  let t = playback.timeSec
  if (kfs.some((k) => Math.abs(k.t - t) < 0.25)) t = (kfs[kfs.length - 1]?.t ?? 0) + 5
  kfs.push({ id: nextId++, t, ...cam })
  kfs.sort((a, b) => a.t - b.t)
  playback.timeSec = t
}

export function removeKeyframe(id: number) {
  pushHistory()
  keyframes.value = keyframes.value.filter((k) => k.id !== id)
}

/** Re-capture the current map camera into an existing keyframe (undoable). */
export function updateKeyframe(id: number) {
  const cam = captureCamera()
  const kf = keyframes.value.find((k) => k.id === id)
  if (!cam || !kf) return
  pushHistory()
  Object.assign(kf, cam)
}

/** Snapshot history once before a retime drag; moveKeyframe then mutates freely. */
export function beginKeyframeDrag() {
  pushHistory()
}

/** Retime a keyframe to `t` seconds (list stays sorted for cameraAt). */
export function moveKeyframe(id: number, t: number) {
  const kf = keyframes.value.find((k) => k.id === id)
  if (!kf) return
  kf.t = Math.max(0, t)
  keyframes.value.sort((a, b) => a.t - b.t)
}

/** Seek the playhead to a keyframe and fly the camera to it. */
export function goToKeyframe(kf: Keyframe) {
  playback.playing = false
  playback.timeSec = kf.t
  mapRef.value?.easeTo({ center: [kf.lng, kf.lat], zoom: kf.zoom, bearing: kf.bearing, pitch: kf.pitch, duration: 600 })
}

// ---- Timeline init ---------------------------------------------------------
let initializedFor: string | null = null

/** Keyframe generation density: 0.5 = sparse/calm camera, 1.5 = dense/detailed. */
export const density = ref(1)

/** Target video length in seconds; null = real time (the 16 m/s marker pace). */
export const videoSec = ref<number | null>(null)

/** Fill the timeline for the chosen preset (once per preset+track — edits
 * survive navigating back and forth). `manual` starts empty. */
export function initTimeline(presetKey: string) {
  const key = `${presetKey}:${track.value?.name ?? ""}`
  if (initializedFor === key) return
  initializedFor = key
  keyframes.value =
    presetKey === "manual" ? [] : generateKeyframes(track.value!, presetKey as CinematicPreset, nextId, density.value)
  nextId += keyframes.value.length
  undoStack.value = []
  redoStack.value = []
  selectedKfId.value = null
  playback.playing = false
  playback.timeSec = 0
}

/** Persistable view of the timeline (usePersistence autosaves this). */
export function timelineSnapshot() {
  return { key: initializedFor, keyframes: keyframes.value.map((k) => ({ ...k })), density: density.value, videoSec: videoSec.value }
}

/** Rebuild the timeline from a persisted project (usePersistence, on startup).
 * A null key means the editor was never opened — initTimeline still generates.
 * Ids are sanitized: a record carrying missing/NaN keyframe ids (bad import,
 * damaged save) would poison `nextId` (NaN forever) and make selection
 * impossible (NaN === NaN is false) — re-id anything non-finite instead. */
export function hydrateTimeline(snap: { key: string | null; keyframes: Keyframe[]; density: number; videoSec: number | null }) {
  initializedFor = snap.key
  let seq = snap.keyframes.reduce((max, k) => (Number.isFinite(k.id) ? Math.max(max, k.id + 1) : max), nextId)
  keyframes.value = snap.keyframes.map((k) => (Number.isFinite(k.id) ? { ...k } : { ...k, id: seq++ }))
  nextId = seq
  density.value = snap.density
  videoSec.value = snap.videoSec ?? null
  undoStack.value = []
  redoStack.value = []
  selectedKfId.value = null
  playback.playing = false
  playback.timeSec = 0
}

/** Wipe the timeline entirely (project deleted). */
export function resetTimeline() {
  initializedFor = null
  keyframes.value = []
  undoStack.value = []
  redoStack.value = []
  selectedKfId.value = null
  density.value = 1
  videoSec.value = null
  playback.playing = false
  playback.timeSec = 0
}

/** Re-generate the preset timeline at the current density (undoable). */
export function regenerate(presetKey: string) {
  if (presetKey === "manual" || !track.value) return
  pushHistory()
  keyframes.value = generateKeyframes(track.value, presetKey as CinematicPreset, nextId, density.value)
  nextId += keyframes.value.length
  playback.playing = false
  playback.timeSec = 0
}

// ---- Route marker / timeline ranges ----------------------------------------
const STEP_M = 15
const resampled = computed(() => (track.value ? resampleByDistance(track.value.points, STEP_M) : null))

// Playhead time <-> route distance at the constant 16 m/s travel speed.
export const routeDurationSec = computed(() => {
  const pts = resampled.value
  return pts ? ((pts.length - 1) * STEP_M) / SPEED_MS : 0
})

// Scrubbable range: whole route, min 60 s, 30 s headroom past the last keyframe.
export const timelineSec = computed(() => Math.max(60, routeDurationSec.value, duration.value + 30))

// Playback runs past the last keyframe until the marker finishes the route.
export const playEnd = computed(() => Math.max(duration.value, routeDurationSec.value))

// Clock multiplier that compresses the whole timeline into `videoSec` (camera
// and marker together). Derived, so it re-fits when keyframes move the end.
export const playbackRate = computed(() => (videoSec.value ? playEnd.value / videoSec.value : 1))

export function routePointAt(progress: number): [number, number] | null {
  const pts = resampled.value
  if (!pts) return null
  const pos = Math.min(Math.max(progress, 0), 1) * (pts.length - 1)
  const i = Math.min(pts.length - 2, Math.floor(pos))
  const f = pos - i
  const a = pts[i]
  const b = pts[i + 1] ?? a
  return [a.lon + (b.lon - a.lon) * f, a.lat + (b.lat - a.lat) * f]
}

/** Route position at the playhead: distance travelled = time × 16 m/s. */
export const currentRoutePoint = computed(() => {
  const rd = routeDurationSec.value
  return rd > 0 ? routePointAt(Math.min(playback.timeSec / rd, 1)) : null
})
