<script setup lang="ts">
// Keyframe editor — Screen 3. Interactive map on top (frame the shot by hand),
// solid cream dock below with a multi-track timeline (design source:
// ui_kits/app/timeline-variations.html, variant A): ruler, camera lane with
// keyframe diamonds, filmstrip of static-map thumbnails, one playhead crossing
// all lanes; aspect + video-duration dropdowns live in the toolbar. Presets
// pre-fill the timeline;
// Manual starts it empty. Camera only follows the spline during playback or a
// scrub — otherwise the map is free for the user to set up the next keyframe.
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue"
import { useRouter } from "vue-router"
import maplibregl from "maplibre-gl"
import "maplibre-gl/dist/maplibre-gl.css"
import { ChevronDown, ChevronLeft, Image as ImageIcon, Pause, Play, Plus, Redo2, SkipBack, SkipForward, Trash2, Undo2, Video as VideoIcon, X } from "@lucide/vue"
import { AspectRatio } from "@/components/ui/aspect-ratio"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Slider } from "@/components/ui/slider"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { cameraAt, type Keyframe } from "@/lib/keyframes"
import { BASEMAPS, addTerrainAndSky, basemapStyle, type BasemapKey } from "@/lib/basemap"
import { CAMERA_PRESETS, MANUAL_PRESET } from "@/lib/presets"
import { activeProjectId, deleteProject as removeProject, projectName } from "@/composables/usePersistence"
import {
  addKeyframe,
  beginKeyframeDrag,
  canRedo,
  canUndo,
  currentRoutePoint,
  density,
  duration,
  goToKeyframe,
  initTimeline,
  keyframes,
  mapRef,
  moveKeyframe,
  playback,
  playbackRate,
  playEnd,
  redo,
  regenerate,
  removeKeyframe,
  resetTimeline,
  routeDurationSec,
  routePointAt,
  selectedKfId,
  timelineSec,
  undo,
  updateKeyframe,
  videoSec,
} from "@/composables/useKeyframes"
import { fmtTime, parseDuration } from "@/lib/timeFormat"
import { basemapKey, media, mediaFileUrl, placeMedia, presetIdx, resetRoute, track, type RouteMedia } from "@/composables/useRoute"
import { ASPECTS, aspectKey, fitRatio, resetOverlays, toggleWidget, widgets, type AspectKey } from "@/composables/useOverlays"
import { WIDGET_META, type WidgetKind } from "@/lib/overlayWidgets"
import { inFrontOfCamera } from "@/lib/mapView"
import { telemetryForTrack } from "@/lib/telemetry"
import OverlayLayer from "@/components/OverlayLayer.vue"
import MediaRail from "@/components/editor/MediaRail.vue"
import InspectorPanel from "@/components/editor/InspectorPanel.vue"

const router = useRouter()
const gpxTrack = track.value! // guaranteed by the router guard
const preset = computed(() => CAMERA_PRESETS[presetIdx.value] ?? MANUAL_PRESET)
const hasTime = telemetryForTrack(gpxTrack).hasTime // speed widget needs GPX timestamps

const mapContainer = ref<HTMLDivElement>()
const trackEl = ref<HTMLDivElement>()
const dotEl = ref<HTMLDivElement>() // route dot — self-projected each frame in tick()
let map: maplibregl.Map | undefined
const mediaMarkers = new Map<number, maplibregl.Marker>()

// Lucide image/video glyphs for media map markers (markers are plain DOM).
const PHOTO_GLYPH =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>'
const VIDEO_GLYPH =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/></svg>'
const PLAY_BADGE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg>'
let resizeObs: ResizeObserver | undefined
let raf = 0
let lastTs = 0
let scrubbing = false

const progressPct = computed(() => (playback.timeSec / timelineSec.value) * 100)

// Duration control: type the finished video's length and the clock rate
// derives from it (playbackRate = route time / videoSec), so camera and marker
// compress together. All visible times divide by the rate — what you read is
// what the video will run. Accepts `m:ss` or plain seconds; empty = real time
// (the 16 m/s marker pace). Committed on Enter/blur; invalid input reverts.
const fmtRate = (r: number) => `${r >= 10 ? Math.round(r) : Math.round(r * 10) / 10}×`
const durationEditing = ref(false)
const durationInput = ref("")

const mediaDwellSec = computed(() => {
  return media.value
    .filter((m) => m.progress !== null)
    .reduce((sum, m) => sum + (m.kind === "photo" ? m.pauseSec : 8), 0)
})

function startDurationEdit(e: FocusEvent) {
  durationEditing.value = true
  durationInput.value = videoSec.value ? fmtTime(videoSec.value) : ""
  ;(e.target as HTMLInputElement).select()
}

function commitDuration() {
  durationEditing.value = false
  const text = durationInput.value.trim()
  if (!text) {
    videoSec.value = null // empty = real time
    return
  }
  const sec = parseDuration(text)
  if (sec) videoSec.value = Math.min(sec, 3600) // invalid/zero just reverts to the shown value
}

// Frame aspect: letterbox the map viewport to the export aspect ratio so the
// user frames keyframes against what the video will actually show. "Fit" uses
// the viewport's own ratio (no letterbox). The map element never remounts —
// only its box changes; the ResizeObserver picks that up via map.resize().
// The selection lives in useOverlays (persisted) — the Export screen renders
// at the same frame.
const aspect = computed(() => ASPECTS.find((a) => a.key === aspectKey.value) ?? ASPECTS[0])

const viewportEl = ref<HTMLDivElement>()
const vpSize = ref({ w: 0, h: 0 })
const frameRatio = computed(() => aspect.value.ratio ?? (vpSize.value.h > 0 ? vpSize.value.w / vpSize.value.h : 9 / 16))
// Record what "Fit" resolves to HERE — the export renders that exact frame
// instead of re-measuring its own (differently-chromed) viewport.
watch(vpSize, ({ w, h }) => {
  if (w > 0 && h > 0) fitRatio.value = w / h
})
// Widest frame that fits the viewport at the chosen ratio (height-capped).
const frameWidth = computed(() => {
  const { w, h } = vpSize.value
  return w && h ? `${Math.min(w, h * frameRatio.value)}px` : "100%"
})

// Ruler ticks (design: timeline-variations §A): step picked so ≤ ~30 minor
// ticks fit; every 3rd is taller, every 6th labelled.
const TICK_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600]
const ruler = computed(() => {
  const total = timelineSec.value
  const step = TICK_STEPS.find((s) => total / s <= 30) ?? 900
  const ticks = []
  for (let i = 0; i * step <= total; i++) ticks.push({ t: i * step, tall: i % 3 === 0, label: i % 6 === 0 })
  return ticks
})

// Filmstrip lane: nine decorative gradient tiles (keyless tiles have no static
// image API, so the old satellite thumbnails are dropped) — the media dots ride
// on top and the strip keeps its visual rhythm.
const FILMSTRIP_TILES = 9

// ---- Desktop keyboard shortcuts: space play/pause, ←/→ seek 5 s of video time, ⌘Z undo ----
function seekBy(videoDelta: number) {
  playback.playing = false
  lastStopId = null
  playback.timeSec = Math.min(Math.max(playback.timeSec + videoDelta * playbackRate.value, 0), timelineSec.value)
  const cam = keyframes.value.length ? cameraAt(keyframes.value, playback.timeSec) : null
  if (cam && map) map.jumpTo({ center: [cam.lng, cam.lat], zoom: cam.zoom, bearing: cam.bearing, pitch: cam.pitch })
}
// ---- Media stops -----------------------------------------------------------
// Placed media become markers on the route; when playback reaches one, the
// timeline pauses and the photo/video fades in over the map. During playback
// (`auto`) a photo holds for its per-media `pauseSec` then resumes on its own,
// and a video resumes when it ends; opened by tap, it waits for Continue.
const mediaStop = ref<{ media: RouteMedia; url: string | null; auto: boolean } | null>(null)
const PAUSE_OPTIONS = [1, 2, 3, 5, 8, 10]
const pauseBarKey = ref(0) // bump to restart the drain animation
let mediaTimer: ReturnType<typeof setTimeout> | undefined

// Placed media as timeline positions (route progress × real-time duration).
const mediaStops = computed(() =>
  media.value
    .filter((m) => m.progress !== null)
    .map((m) => ({ m, t: m.progress! * routeDurationSec.value }))
    .sort((a, b) => a.t - b.t),
)

// The stop that just fired: resuming from it must not re-trigger it (a media at
// t=0 would otherwise pause → resume → pause forever, since resuming from the
// start re-enters its own trigger window). Re-armed by any deliberate playhead
// move (scrub, seek, restart) so replaying the route stops there again.
let lastStopId: number | null = null

/** Pause at the first media crossed this frame ((prev, now] — catches high-rate
 * jumps; snapping back to its exact time keeps later media ahead of the head). */
function checkMediaStop(prevSec: number, nowSec: number) {
  const hit = mediaStops.value.find(
    (s) => (s.t > prevSec || (prevSec === 0 && s.t === 0)) && s.t <= nowSec && s.m.id !== lastStopId,
  )
  if (!hit) return
  playback.timeSec = hit.t
  playback.playing = false
  openMedia(hit.m, true)
}

async function openMedia(m: RouteMedia, auto = false) {
  lastStopId = m.id
  const url = await mediaFileUrl(m.id) // instant when cached; null = blob not stored
  mediaStop.value = { media: m, url, auto }
  // Photos hold then resume; videos resume on their `ended` event; a missing
  // blob just holds for the default so playback doesn't stall.
  if (auto && (m.kind === "photo" || !url)) armAutoResume(m.pauseSec)
}

function armAutoResume(sec: number) {
  clearTimeout(mediaTimer)
  pauseBarKey.value++
  mediaTimer = setTimeout(() => dismissMedia(true), sec * 1000)
}

function dismissMedia(resume = true) {
  mediaStop.value = null
  if (resume && playback.timeSec < playEnd.value) playback.playing = true
}

// Any way the overlay closes (scrub, play, Escape…) cancels a pending resume.
watch(mediaStop, (v) => {
  if (!v) clearTimeout(mediaTimer)
})

/** Per-photo hold length; re-arms the running countdown so the change previews. */
function setPause(sec: number) {
  const stop = mediaStop.value
  if (!stop) return
  stop.media.pauseSec = sec // same object as in `media` — autosaved from there
  if (stop.auto) armAutoResume(sec)
}

// A finished video always hands back to the timeline (auto stop or tapped open).
function onMediaEnded() {
  if (mediaStop.value) dismissMedia(true)
}

// A video that can't load must not stall the flyover — hold, then move on.
function onMediaError() {
  if (mediaStop.value?.auto) armAutoResume(mediaStop.value.media.pauseSec)
}

// Autoplay with sound is blocked without a fresh gesture; force playback so
// `ended` always arrives, retrying muted if the browser refuses.
const videoEl = ref<HTMLVideoElement>()
watch(videoEl, (el) => {
  if (!el) return
  el.play().catch(() => {
    el.muted = true
    el.play().catch(() => {
      // still blocked — controls stay visible; `ended` resumes once it's watched
    })
  })
})

// Starting playback any other way (play button, space, marker) drops the overlay.
watch(
  () => playback.playing,
  (p) => {
    if (p) mediaStop.value = null
  },
)

/** Media without a route position (no GPS/timestamp) — placeable at the playhead. */
const unplaced = computed(() => media.value.filter((m) => m.progress === null))

function placeAtPlayhead(m: RouteMedia) {
  const rd = routeDurationSec.value
  placeMedia(m.id, rd > 0 ? Math.min(playback.timeSec / rd, 1) : 0)
}

/** Media rail (desktop): tapping a placed item = seek to its stop + open it,
 * exactly like tapping its map marker or timeline dot. */
function onRailSelect(m: RouteMedia) {
  const s = mediaStops.value.find((x) => x.m.id === m.id)
  if (!s) return
  playback.playing = false
  playback.timeSec = s.t
  openMedia(s.m)
}

// Map markers for placed media (tap = seek there + open it), kept in sync with
// the list so drag-replacing a dot moves its marker live.
function syncMediaMarkers() {
  if (!map) return
  for (const s of mediaStops.value) {
    const pos = routePointAt(s.m.progress!)
    if (!pos) continue
    const existing = mediaMarkers.get(s.m.id)
    if (existing) {
      existing.setLngLat(pos)
      continue
    }
    // Pin-shaped marker: photo chip + white tail; anchored bottom so the tail
    // tip sits exactly on the route point.
    const mEl = document.createElement("div")
    mEl.className = "flex cursor-pointer flex-col items-center"
    mEl.title = s.m.name
    const chip = document.createElement("div")
    chip.className = "relative z-10 size-12 overflow-hidden rounded-[10px] border-2 border-white bg-white text-primary shadow-md"
    // Glyph placeholder until the file loads; then the shot itself is the marker.
    chip.innerHTML = `<div class="flex size-full items-center justify-center">${s.m.kind === "video" ? VIDEO_GLYPH : PHOTO_GLYPH}</div>`
    const tail = document.createElement("div")
    tail.className = "-mt-[7px] size-3 rotate-45 bg-white shadow-md"
    mEl.append(chip, tail)
    const kind = s.m.kind
    mediaFileUrl(s.m.id).then((url) => {
      if (!url) return // blob not stored — keep the glyph
      chip.innerHTML =
        kind === "video"
          ? `<div class="relative size-full"><video src="${url}" muted playsinline preload="metadata" class="size-full object-cover"></video>` +
            `<div class="absolute inset-0 flex items-center justify-center text-white drop-shadow">${PLAY_BADGE}</div></div>`
          : `<img src="${url}" alt="" class="size-full object-cover">`
    })
    mEl.addEventListener("click", (ev) => {
      ev.stopPropagation()
      const now = mediaStops.value.find((x) => x.m.id === s.m.id)
      if (!now) return
      playback.playing = false
      playback.timeSec = now.t
      openMedia(now.m)
    })
    mediaMarkers.set(s.m.id, new maplibregl.Marker({ element: mEl, anchor: "bottom" }).setLngLat(pos).addTo(map))
  }
}
watch(mediaStops, syncMediaMarkers)

// ---- Media dot drag on the filmstrip: tap = open, drag = re-place ----------
let dragMedia: { id: number; startX: number; started: boolean } | null = null

function mediaPointerDown(e: PointerEvent, id: number) {
  dragMedia = { id, startX: e.clientX, started: false }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
function mediaPointerMove(e: PointerEvent) {
  if (!dragMedia) return
  if (!dragMedia.started) {
    if (Math.abs(e.clientX - dragMedia.startX) < 4) return
    dragMedia.started = true
    playback.playing = false
    mediaStop.value = null
  }
  const rect = trackEl.value!.getBoundingClientRect()
  const f = Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1)
  placeMedia(dragMedia.id, (f * timelineSec.value) / routeDurationSec.value)
}
function mediaPointerUp() {
  if (!dragMedia) return
  if (!dragMedia.started) {
    const s = mediaStops.value.find((x) => x.m.id === dragMedia!.id)
    if (s) {
      playback.playing = false
      playback.timeSec = s.t
      openMedia(s.m)
    }
  }
  dragMedia = null
}

function onKeydown(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null
  if (t?.closest("video")) return // native video controls own the keys
  if (mediaStop.value && (e.code === "Space" || e.key === "Escape")) {
    e.preventDefault()
    dismissMedia(e.code === "Space")
    return
  }
  // Leave keys alone when an interactive element owns them (incl. the map canvas).
  if (t?.closest("input, textarea, select, button, [contenteditable], .maplibregl-canvas, [role=menu]")) return
  if (e.code === "Space") {
    e.preventDefault()
    togglePlay()
  } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    e.preventDefault()
    seekBy(e.key === "ArrowLeft" ? -5 : 5)
  } else if (e.key === "[" || e.key === "]") {
    e.preventDefault()
    goNeighborKeyframe(e.key === "[" ? -1 : 1)
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
    e.preventDefault()
    if (e.shiftKey) redo()
    else undo()
  }
}

const displayTime = (sec: number) => fmtTime(sec / playbackRate.value)

function tick(ts: number) {
  raf = requestAnimationFrame(tick)
  const dt = lastTs ? Math.min((ts - lastTs) / 1000, 0.1) : 0
  lastTs = ts
  if (!map) return

  if (playback.playing) {
    const prev = playback.timeSec
    playback.timeSec += dt * playbackRate.value
    if (playback.timeSec >= playEnd.value) {
      playback.timeSec = playEnd.value
      playback.playing = false
    }
    checkMediaStop(prev, playback.timeSec)
  }

  // Only steer the camera during playback or a scrub — otherwise the map is
  // free for the user to frame the next keyframe.
  if ((playback.playing || scrubbing) && keyframes.value.length > 0) {
    const cam = cameraAt(keyframes.value, playback.timeSec)
    if (cam) map.jumpTo({ center: [cam.lng, cam.lat], zoom: cam.zoom, bearing: cam.bearing, pitch: cam.pitch })
  }

  // Route dot: our own div, projected each frame (terrain-aware) — NOT a
  // maplibre Marker, whose internal terrain positioning is deferred during
  // camera motion and visibly slides off the trail at compressed playback
  // speeds (it only snapped back on pause). Hidden when the position falls
  // behind the tilted camera (project() would give a mirrored phantom).
  const pos = currentRoutePoint.value
  const dot = dotEl.value
  if (pos && dot && map) {
    if (inFrontOfCamera(map, pos)) {
      const p = map.project(pos)
      dot.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -50%)`
      dot.style.display = "block"
    } else {
      dot.style.display = "none"
    }
  }
}

function togglePlay() {
  if (duration.value <= 0) return
  if (!playback.playing && playback.timeSec >= playEnd.value) {
    playback.timeSec = 0
    lastStopId = null // fresh run — media stops fire again
  }
  playback.playing = !playback.playing
  if (playback.playing) selectedKfId.value = null
}

/** Step the playhead to the neighboring keyframe (desktop transport, [ / ] keys).
 * Keyframes stay sorted by t, so the first/last match around the playhead wins. */
function goNeighborKeyframe(dir: -1 | 1) {
  const kfs = keyframes.value
  if (!kfs.length) return
  const t = playback.timeSec
  const target = dir === 1 ? kfs.find((k) => k.t > t + 0.05) : [...kfs].reverse().find((k) => k.t < t - 0.05)
  if (target) goToKeyframe(target)
}

// ---- Keyframe select / retime ----
// Tap a diamond: select it and fly the camera to that shot (the mobile pill or
// the desktop inspector offers Update / Remove). Drag it along the track to
// retime. Tapping again deselects. Selection state lives in useKeyframes.
const selectedKf = computed(() => keyframes.value.find((k) => k.id === selectedKfId.value))
let dragKf: { id: number; startX: number; started: boolean } | null = null

function kfPointerDown(e: PointerEvent, k: Keyframe) {
  dragKf = { id: k.id, startX: e.clientX, started: false }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
function kfPointerMove(e: PointerEvent) {
  if (!dragKf) return
  if (!dragKf.started) {
    if (Math.abs(e.clientX - dragKf.startX) < 4) return
    dragKf.started = true
    beginKeyframeDrag()
    playback.playing = false
    selectedKfId.value = dragKf.id
  }
  const rect = trackEl.value!.getBoundingClientRect()
  const t = Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1) * timelineSec.value
  moveKeyframe(dragKf.id, t)
  playback.timeSec = t
}
/** Tap/Enter on a diamond: toggle selection, flying to the shot on select. */
function tapKeyframe(k: Keyframe) {
  if (selectedKfId.value === k.id) {
    selectedKfId.value = null
  } else {
    selectedKfId.value = k.id
    goToKeyframe(k)
  }
}

function kfPointerUp() {
  if (!dragKf) return
  if (!dragKf.started) {
    const kf = keyframes.value.find((k) => k.id === dragKf!.id)
    if (kf) tapKeyframe(kf)
  }
  dragKf = null
}

// Mark-to-time: the selected keyframe's time in the pill is an input — type an
// exact m:ss (in video time, like every displayed time) and the diamond moves
// there. One undo snapshot per commit; the playhead follows like a drag does.
const kfTimeEditing = ref(false)
const kfTimeInput = ref("")

function startKfTimeEdit(e: FocusEvent) {
  kfTimeEditing.value = true
  kfTimeInput.value = selectedKf.value ? fmtTime(selectedKf.value.t / playbackRate.value) : ""
  ;(e.target as HTMLInputElement).select()
}

function commitKfTime() {
  kfTimeEditing.value = false
  const kf = selectedKf.value
  const sec = parseDuration(kfTimeInput.value.trim())
  if (!kf || sec === null) return // invalid/empty reverts to the shown time
  const t = Math.min(sec * playbackRate.value, timelineSec.value)
  if (Math.abs(t - kf.t) < 0.01) return
  beginKeyframeDrag()
  moveKeyframe(kf.id, t)
  playback.timeSec = t
}

function updateSelected() {
  if (selectedKfId.value !== null) updateKeyframe(selectedKfId.value)
}
function removeSelected() {
  if (selectedKfId.value !== null) removeKeyframe(selectedKfId.value)
  selectedKfId.value = null
}

// ---- Timeline scrub (pointer-captured drag on the track row) ----
function scrubTo(e: PointerEvent) {
  const rect = trackEl.value!.getBoundingClientRect()
  const f = Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1)
  playback.timeSec = f * timelineSec.value
}
function scrubStart(e: PointerEvent) {
  scrubbing = true
  playback.playing = false
  selectedKfId.value = null
  mediaStop.value = null
  lastStopId = null
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  scrubTo(e)
}
function scrubMove(e: PointerEvent) {
  if (scrubbing) scrubTo(e)
}
function scrubEnd() {
  scrubbing = false
}

// Terrain + route line — everything a basemap swap wipes (markers are DOM,
// they survive).
function addSceneLayers(m: maplibregl.Map) {
  addTerrainAndSky(m)
  m.addSource("route", {
    type: "geojson",
    data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: gpxTrack.points.map((p) => [p.lon, p.lat]) } },
  })
  m.addLayer({
    id: "route-line",
    type: "line",
    source: "route",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#c1552e", "line-width": 3, "line-opacity": 0.85 },
  })
}

// Swapping the basemap replaces the whole style — put terrain + route back once
// the new one is in.
watch(basemapKey, (k) => {
  if (!map) return
  map.setTerrain(null) // detach first — a mid-swap render frame referencing the torn-down DEM throws in maplibre
  map.setStyle(basemapStyle(k), { diff: false })
  map.once("style.load", () => {
    if (map) addSceneLayers(map)
  })
})

onMounted(() => {
  initTimeline(preset.value.key)

  map = new maplibregl.Map({
    container: mapContainer.value!,
    style: basemapStyle(basemapKey.value),
    center: [gpxTrack.points[0].lon, gpxTrack.points[0].lat],
    zoom: 13,
    pitch: 60,
    attributionControl: false,
    canvasContextAttributes: { antialias: true },
  })
  mapRef.value = map

  map.on("load", () => {
    if (!map) return
    map.resize()
    addSceneLayers(map)
    syncMediaMarkers()

    const b = gpxTrack.bounds
    map.fitBounds([[b.west, b.south], [b.east, b.north]], { padding: 60, pitch: 60, duration: 1200 })
  })

  // Grabbing the map pauses playback so the user can frame a keyframe.
  for (const ev of ["mousedown", "touchstart", "wheel"] as const) map.on(ev, () => (playback.playing = false))

  const measureViewport = () => {
    const el = viewportEl.value
    if (el) vpSize.value = { w: el.clientWidth, h: el.clientHeight }
    map?.resize()
  }
  // Synchronous first measure — ResizeObserver's initial delivery rides the
  // frame cycle and can lag in a throttled tab, collapsing the letterbox.
  measureViewport()
  resizeObs = new ResizeObserver(measureViewport)
  resizeObs.observe(viewportEl.value!)
  resizeObs.observe(mapContainer.value!)
  window.addEventListener("keydown", onKeydown)
  raf = requestAnimationFrame(tick)
})

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown)
  clearTimeout(mediaTimer)
  cancelAnimationFrame(raf)
  resizeObs?.disconnect()
  for (const mk of mediaMarkers.values()) mk.remove()
  mediaMarkers.clear()
  playback.playing = false
  map?.remove()
  map = undefined
  mapRef.value = undefined
})

function goBack() {
  router.push({ name: "preview" })
}
function exportVideo() {
  router.push({ name: "export" })
}

// ---- Delete project (trash in the top bar, inline confirm) ----
const confirmDelete = ref(false)
async function deleteProject() {
  confirmDelete.value = false
  if (activeProjectId.value) {
    await removeProject(activeProjectId.value) // record + blobs + state reset
  } else {
    resetTimeline()
    resetRoute()
    resetOverlays()
  }
  router.push({ name: "projects" })
}
</script>

<template>
  <div class="relative flex h-screen w-full flex-col overflow-hidden bg-card">
    <!-- Desktop top bar (mobile keeps the floating glass bar over the map) -->
    <header class="hidden h-14 shrink-0 items-center gap-3 border-b border-border bg-card px-4 lg:flex">
      <TooltipProvider :delay-duration="350">
        <Tooltip>
          <TooltipTrigger as-child>
            <button
              class="flex size-8 items-center justify-center rounded-[9px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              aria-label="Back to preview"
              @click="goBack"
            >
              <ChevronLeft :size="17" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Back to preview</TooltipContent>
        </Tooltip>
        <div class="min-w-0">
          <div class="truncate font-serif text-[15px] font-semibold leading-tight text-foreground">{{ projectName || gpxTrack.name }}</div>
          <div class="text-[11px] leading-tight text-muted-foreground">Keyframe editor · {{ preset.name }}{{ preset.key === "manual" ? "" : " preset" }}</div>
        </div>
        <div class="flex-1" />
        <Tooltip>
          <TooltipTrigger as-child>
            <button
              class="flex size-8 items-center justify-center rounded-[9px] bg-muted text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:pointer-events-none disabled:opacity-35"
              :disabled="!canUndo"
              aria-label="Undo"
              @click="undo"
            >
              <Undo2 :size="15" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Undo · ⌘Z</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger as-child>
            <button
              class="flex size-8 items-center justify-center rounded-[9px] bg-muted text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:pointer-events-none disabled:opacity-35"
              :disabled="!canRedo"
              aria-label="Redo"
              @click="redo"
            >
              <Redo2 :size="15" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Redo · ⇧⌘Z</TooltipContent>
        </Tooltip>
        <div class="mx-1 h-6 w-px bg-border" />
        <div v-if="confirmDelete" class="flex items-center gap-1 rounded-full bg-muted py-1 pl-3 pr-1 text-[12px] font-medium text-foreground">
          <span>Remove this route and its edits?</span>
          <button class="rounded-full px-2.5 py-0.5 font-semibold text-destructive" @click="deleteProject">Delete</button>
          <button class="rounded-full px-2.5 py-0.5 text-muted-foreground" @click="confirmDelete = false">Cancel</button>
        </div>
        <Tooltip v-else>
          <TooltipTrigger as-child>
            <button
              class="flex size-8 items-center justify-center rounded-[9px] text-muted-foreground transition-colors hover:bg-muted hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              aria-label="Delete route"
              @click="confirmDelete = true"
            >
              <Trash2 :size="15" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Delete route</TooltipContent>
        </Tooltip>
        <Button variant="primary" size="sm" @click="exportVideo">Export</Button>
      </TooltipProvider>
    </header>

    <!-- Main row: canvas column flanked by the desktop rails -->
    <div class="relative flex min-h-0 flex-1">
      <MediaRail @select="onRailSelect" />
      <!-- Center canvas column -->
      <div class="relative flex min-w-0 flex-1 flex-col">
    <!-- Map viewport (interactive — frame shots by hand), letterboxed to the frame aspect.
         Flex child (not absolute) so desktop side panes can sit next to it. -->
    <div ref="viewportEl" class="relative flex min-h-0 flex-1 items-center justify-center bg-black">
      <div :style="{ width: frameWidth }">
        <AspectRatio :ratio="frameRatio">
          <div ref="mapContainer" class="size-full" />
          <!-- Route dot — positioned per frame in tick() (see comment there) -->
          <div
            ref="dotEl"
            class="pointer-events-none absolute left-0 top-0 h-3.5 w-3.5 rounded-full border-2 border-white bg-orange-500 shadow-md"
            style="will-change: transform; display: none"
          />
          <OverlayLayer />
        </AspectRatio>
      </div>
      <div class="pointer-events-none absolute inset-x-0 top-0 h-[110px] bg-gradient-to-b from-black/50 to-transparent lg:hidden" />

      <!-- Media stop — playback pauses here and the shot fades in -->
      <Transition name="fade">
        <div v-if="mediaStop" class="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-black/80 p-4" @click.self="dismissMedia()">
          <img
            v-if="mediaStop.url && mediaStop.media.kind === 'photo'"
            :src="mediaStop.url"
            alt=""
            class="min-h-0 max-w-full rounded-[14px] object-contain shadow-2xl"
          >
          <video
            v-else-if="mediaStop.url"
            ref="videoEl"
            :src="mediaStop.url"
            controls
            autoplay
            playsinline
            class="min-h-0 max-w-full rounded-[14px] shadow-2xl"
            @ended="onMediaEnded"
            @error="onMediaError"
          />
          <div v-else class="rounded-[14px] border border-[var(--glass-border)] bg-[var(--glass-fill)] px-4 py-3 text-center text-[12px] text-white backdrop-blur">
            This file isn't stored anymore — re-add it on the Upload screen.
          </div>
          <!-- Hold countdown — drains over the photo's pause, then playback resumes -->
          <div v-if="mediaStop.auto && mediaStop.media.kind === 'photo'" class="h-0.5 w-full max-w-md overflow-hidden rounded-full bg-white/20">
            <div :key="pauseBarKey" class="pause-bar h-full rounded-full bg-white/80" :style="{ animationDuration: mediaStop.media.pauseSec + 's' }" />
          </div>
          <div class="flex w-full max-w-md items-center justify-between gap-2">
            <span class="truncate text-[11px] font-medium text-white/80">{{ mediaStop.media.name }}</span>
            <div class="flex shrink-0 items-center gap-1.5">
              <DropdownMenu v-if="mediaStop.media.kind === 'photo'">
                <DropdownMenuTrigger
                  class="flex items-center gap-0.5 rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-semibold tabular-nums text-white"
                  title="How long the video holds on this photo"
                >
                  {{ mediaStop.media.pauseSec }} s
                  <ChevronDown :size="10" class="text-white/70" />
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="end">
                  <DropdownMenuLabel>Hold for</DropdownMenuLabel>
                  <DropdownMenuRadioGroup :model-value="String(mediaStop.media.pauseSec)" @update:model-value="(v) => setPause(Number(v))">
                    <DropdownMenuRadioItem v-for="p in PAUSE_OPTIONS" :key="p" :value="String(p)" class="tabular-nums">{{ p }} s</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <button class="rounded-full bg-white/15 px-3.5 py-1 text-[11px] font-semibold text-white" @click="dismissMedia()">Continue</button>
            </div>
          </div>
        </div>
      </Transition>

      <!-- Time badge (mobile — desktop reads time in the transport) -->
      <div
        v-if="!confirmDelete"
        class="absolute left-1/2 top-[104px] z-20 -translate-x-1/2 rounded-full border border-[var(--glass-border)] bg-[var(--glass-fill)] px-3 py-1 text-[11px] font-medium text-white backdrop-blur lg:hidden"
      >
        {{ displayTime(playback.timeSec) }} / {{ displayTime(playEnd) }}
      </div>

      <!-- Delete confirm (mobile — desktop's inline confirm lives in the header) -->
      <div
        v-else
        class="absolute left-1/2 top-[104px] z-30 flex -translate-x-1/2 items-center gap-1 rounded-full border border-[var(--glass-border)] bg-[var(--glass-fill)] py-1 pl-3 pr-1 text-[11px] font-medium text-white backdrop-blur lg:hidden"
      >
        <span>Remove this route and its edits?</span>
        <button class="rounded-full px-2.5 py-0.5 font-semibold text-red-300" @click="deleteProject">Delete</button>
        <button class="rounded-full px-2.5 py-0.5 text-white/80" @click="confirmDelete = false">Cancel</button>
      </div>

      <!-- Top bar (mobile — desktop uses the solid header) -->
      <div class="absolute inset-x-0 top-0 z-30 pt-4 lg:hidden">
        <div class="flex items-center justify-between px-3.5">
          <TooltipProvider :delay-duration="350">
            <Tooltip>
              <TooltipTrigger as-child>
                <button
                  class="flex size-8 items-center justify-center rounded-full border border-[var(--glass-border)] bg-[var(--glass-fill)] text-white backdrop-blur"
                  aria-label="Back to preview"
                  @click="goBack"
                >
                  <ChevronLeft :size="16" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">Back to preview</TooltipContent>
            </Tooltip>
            <div class="flex items-center gap-1.5">
              <Tooltip>
                <TooltipTrigger as-child>
                  <button
                    class="flex size-8 items-center justify-center rounded-full border border-[var(--glass-border)] bg-[var(--glass-fill)] text-white backdrop-blur"
                    aria-label="Delete route"
                    @click="confirmDelete = !confirmDelete"
                  >
                    <Trash2 :size="15" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">Delete route</TooltipContent>
              </Tooltip>
              <Button variant="primary" size="sm" @click="exportVideo">Export</Button>
            </div>
          </TooltipProvider>
        </div>
        <div class="pt-1 pb-2 text-center text-[11px] font-medium text-white/80">
          Keyframe editor · {{ preset.name }}{{ preset.key === "manual" ? "" : " preset" }}
        </div>
      </div>

      <!-- Selected keyframe actions (mobile pill — desktop edits in the inspector) -->
      <div
        v-if="selectedKf"
        class="absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-full border border-[var(--glass-border)] bg-[var(--glass-fill)] py-1 pl-3 pr-1 text-[11px] font-medium text-white backdrop-blur lg:hidden"
      >
        <span>Keyframe ·</span>
        <input
          :value="kfTimeEditing ? kfTimeInput : displayTime(selectedKf.t)"
          type="text"
          inputmode="numeric"
          autocomplete="off"
          spellcheck="false"
          aria-label="Keyframe time"
          title="Type m:ss to move this keyframe"
          class="w-11 rounded-full bg-white/15 px-1.5 py-0.5 text-center text-[11px] font-semibold tabular-nums text-white outline-none transition-shadow focus:ring-2 focus:ring-white/40"
          @input="kfTimeInput = ($event.target as HTMLInputElement).value"
          @focus="startKfTimeEdit"
          @blur="commitKfTime"
          @keydown.enter="($event.target as HTMLInputElement).blur()"
        >
        <button class="rounded-full px-2.5 py-0.5 font-semibold" title="Replace with the current view" @click="updateSelected">Update</button>
        <button class="rounded-full px-2.5 py-0.5 text-red-300" @click="removeSelected">Remove</button>
        <button class="flex size-5 items-center justify-center rounded-full text-white/70" aria-label="Deselect" @click="selectedKfId = null">
          <X :size="12" />
        </button>
      </div>
    </div>

        <!-- Desktop transport — under the canvas, inside the center column -->
        <div class="hidden h-12 shrink-0 items-center justify-center gap-2 border-t border-border bg-card px-4 lg:flex">
          <TooltipProvider :delay-duration="350">
            <span class="w-12 text-right text-[12px] font-semibold tabular-nums text-muted-foreground">{{ displayTime(playback.timeSec) }}</span>
            <Tooltip>
              <TooltipTrigger as-child>
                <button
                  class="flex size-8 items-center justify-center rounded-[9px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                  aria-label="Previous keyframe"
                  @click="goNeighborKeyframe(-1)"
                >
                  <SkipBack :size="14" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">Previous keyframe · [</TooltipContent>
            </Tooltip>
            <button
              class="flex size-9 items-center justify-center rounded-full bg-foreground text-background transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:opacity-40"
              :disabled="duration <= 0"
              :aria-label="playback.playing ? 'Pause' : 'Play'"
              @click="togglePlay"
            >
              <Pause v-if="playback.playing" :size="14" />
              <Play v-else :size="15" class="ml-0.5" />
            </button>
            <Tooltip>
              <TooltipTrigger as-child>
                <button
                  class="flex size-8 items-center justify-center rounded-[9px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                  aria-label="Next keyframe"
                  @click="goNeighborKeyframe(1)"
                >
                  <SkipForward :size="14" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">Next keyframe · ]</TooltipContent>
            </Tooltip>
            <span class="w-12 text-[12px] font-semibold tabular-nums text-muted-foreground">{{ displayTime(playEnd) }}</span>
          </TooltipProvider>
        </div>
      </div>
      <InspectorPanel />
    </div>

    <!-- Dock — multi-track timeline (design: timeline-variations §A) -->
    <div class="flex h-[248px] shrink-0 flex-col border-t border-border bg-card px-4 pt-3 lg:h-auto lg:px-5 lg:pb-3">
      <div class="mx-auto flex w-full max-w-3xl flex-1 flex-col lg:max-w-none">
      <!-- Toolbar (mobile — desktop splits these controls into the inspector + timeline bar) -->
      <div class="flex items-center gap-2 lg:hidden">
        <TooltipProvider :delay-duration="350">
          <Tooltip>
            <TooltipTrigger as-child>
              <button
                class="flex size-[30px] items-center justify-center rounded-[9px] bg-muted text-foreground transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-35"
                :disabled="!canUndo"
                aria-label="Undo"
                @click="undo"
              >
                <Undo2 :size="15" />
              </button>
            </TooltipTrigger>
            <TooltipContent>Undo · ⌘Z</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger as-child>
              <button
                class="flex size-[30px] items-center justify-center rounded-[9px] bg-muted text-foreground transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-35"
                :disabled="!canRedo"
                aria-label="Redo"
                @click="redo"
              >
                <Redo2 :size="15" />
              </button>
            </TooltipTrigger>
            <TooltipContent>Redo · ⇧⌘Z</TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <DropdownMenu>
          <DropdownMenuTrigger
            class="flex h-[30px] items-center gap-1 rounded-[9px] bg-muted px-2.5 text-[12px] font-semibold tabular-nums text-foreground transition-colors hover:bg-accent"
            title="Frame aspect ratio"
          >
            {{ aspect.label }}
            <ChevronDown :size="12" class="text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start">
            <DropdownMenuLabel>Frame</DropdownMenuLabel>
            <DropdownMenuRadioGroup :model-value="aspectKey" @update:model-value="(v) => (aspectKey = v as AspectKey)">
              <DropdownMenuRadioItem v-for="a in ASPECTS" :key="a.key" :value="a.key">
                <span class="w-9 tabular-nums">{{ a.label }}</span>
                <span class="text-muted-foreground">{{ a.name }}</span>
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <!-- Basemap: shared with preview + export -->
        <DropdownMenu>
          <DropdownMenuTrigger
            class="flex h-[30px] items-center gap-1 rounded-[9px] bg-muted px-2.5 text-[12px] font-semibold text-foreground transition-colors hover:bg-accent"
            title="Map style"
          >
            Map
            <ChevronDown :size="12" class="text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start">
            <DropdownMenuLabel>Map style</DropdownMenuLabel>
            <DropdownMenuRadioGroup :model-value="basemapKey" @update:model-value="(v) => (basemapKey = v as BasemapKey)">
              <DropdownMenuRadioItem v-for="b in BASEMAPS" :key="b.key" :value="b.key">
                {{ b.name }}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <!-- Data overlays: toggle the widgets baked into the frame (and the export) -->
        <DropdownMenu>
          <DropdownMenuTrigger
            class="flex h-[30px] items-center gap-1 rounded-[9px] bg-muted px-2.5 text-[12px] font-semibold text-foreground transition-colors hover:bg-accent"
            title="Data overlays on the video"
          >
            Data
            <ChevronDown :size="12" class="text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start">
            <DropdownMenuLabel>Data on video</DropdownMenuLabel>
            <DropdownMenuCheckboxItem
              v-for="w in widgets"
              :key="w.kind"
              :model-value="w.visible"
              :disabled="WIDGET_META[w.kind].requiresTime && !hasTime"
              @select.prevent
              @update:model-value="toggleWidget(w.kind as WidgetKind)"
            >
              {{ WIDGET_META[w.kind].label }}
              <span v-if="WIDGET_META[w.kind].requiresTime && !hasTime" class="text-muted-foreground">no timestamps</span>
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <!-- Video duration — type m:ss or seconds; empty = real time -->
        <input
          :value="durationEditing ? durationInput : videoSec ? fmtTime(videoSec) : ''"
          type="text"
          inputmode="numeric"
          autocomplete="off"
          spellcheck="false"
          :placeholder="fmtTime(playEnd)"
          aria-label="Video duration"
          :title="videoSec ? `Video runs ${fmtTime(videoSec)} — ${fmtRate(playbackRate)} route speed` : 'Video runs the route in real time — type m:ss to compress it'"
          class="h-[30px] w-14 rounded-[9px] bg-muted px-2 text-center text-[12px] font-semibold tabular-nums text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:ring-2 focus:ring-primary/40"
          @input="durationInput = ($event.target as HTMLInputElement).value"
          @focus="startDurationEdit"
          @blur="commitDuration"
          @keydown.enter="($event.target as HTMLInputElement).blur()"
        >
        <div v-if="mediaDwellSec > 0" class="ml-1 flex items-center text-[12px] font-medium text-muted-foreground whitespace-nowrap">
          + {{ fmtTime(mediaDwellSec) }} media = <span class="ml-1 font-bold text-foreground">{{ fmtTime((videoSec || playEnd) + mediaDwellSec) }} total</span>
        </div>
        <!-- Unplaced media (no GPS/timestamp): scrub to the spot, then place -->
        <DropdownMenu v-if="unplaced.length">
          <DropdownMenuTrigger
            class="flex h-[30px] items-center gap-1 rounded-[9px] bg-muted px-2.5 text-[12px] font-semibold tabular-nums text-foreground transition-colors hover:bg-accent"
            :title="`${unplaced.length} media without a place on the route`"
          >
            <ImageIcon :size="13" />
            {{ unplaced.length }}
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" class="max-w-60">
            <DropdownMenuLabel>Place at playhead · {{ displayTime(playback.timeSec) }}</DropdownMenuLabel>
            <DropdownMenuItem v-for="m in unplaced" :key="m.id" @click="placeAtPlayhead(m)">
              <VideoIcon v-if="m.kind === 'video'" :size="13" class="shrink-0 text-muted-foreground" />
              <ImageIcon v-else :size="13" class="shrink-0 text-muted-foreground" />
              <span class="truncate">{{ m.name }}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <!-- Keyframe density: sparse = calmer camera, dense = more shot changes -->
        <div v-if="preset.key !== 'manual'" class="flex w-full min-w-0 max-w-56 items-center gap-2 px-1.5">
          <span class="hidden text-[10px] text-muted-foreground sm:block">calm</span>
          <Slider
            :model-value="[density]"
            :min="0.1 "
            :max="1.5"
            :step="0.25"
            class="min-w-0 flex-1"
            aria-label="Keyframe density"
            @update:model-value="(v) => (density = v?.[0] ?? density)"
            @value-commit="regenerate(preset.key)"
          />
          <span class="hidden text-[10px] text-muted-foreground sm:block">detail</span>
        </div>
        <div class="flex-1" />
        <Button variant="inverse" size="sm" @click="addKeyframe">
          <Plus :size="13" />
          Keyframe
        </Button>
      </div>

      <!-- Timeline toolbar (desktop — frame/map/data/duration/density live in the inspector) -->
      <div class="hidden items-center gap-2.5 lg:flex">
        <Button variant="inverse" size="sm" @click="addKeyframe">
          <Plus :size="13" />
          Keyframe
        </Button>
        <DropdownMenu v-if="unplaced.length">
          <DropdownMenuTrigger
            class="flex h-[30px] items-center gap-1.5 rounded-[9px] bg-muted px-2.5 text-[12px] font-semibold tabular-nums text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            :title="`${unplaced.length} media without a place on the route`"
          >
            <ImageIcon :size="13" />
            {{ unplaced.length }} to place
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" class="max-w-60">
            <DropdownMenuLabel>Place at playhead · {{ displayTime(playback.timeSec) }}</DropdownMenuLabel>
            <DropdownMenuItem v-for="m in unplaced" :key="m.id" @click="placeAtPlayhead(m)">
              <VideoIcon v-if="m.kind === 'video'" :size="13" class="shrink-0 text-muted-foreground" />
              <ImageIcon v-else :size="13" class="shrink-0 text-muted-foreground" />
              <span class="truncate">{{ m.name }}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <span class="text-[12px] tabular-nums text-muted-foreground">
          {{ keyframes.length }} {{ keyframes.length === 1 ? "keyframe" : "keyframes" }} · {{ displayTime(playEnd) }}
          <template v-if="mediaDwellSec > 0"> · +{{ fmtTime(mediaDwellSec) }} media = {{ fmtTime((videoSec || playEnd) + mediaDwellSec) }} total</template>
        </span>
      </div>

      <!-- Multi-track timeline: ruler + camera/speed lanes + filmstrip, one playhead -->
      <div
        ref="trackEl"
        class="relative mt-4 cursor-ew-resize touch-none"
        @pointerdown="scrubStart"
        @pointermove="scrubMove"
        @pointerup="scrubEnd"
        @pointercancel="scrubEnd"
      >
        <!-- Ruler -->
        <div class="relative mb-0.5 h-[14px]">
          <div
            v-for="tk in ruler"
            :key="tk.t"
            class="absolute top-0 flex -translate-x-1/2 flex-col items-center"
            :style="{ left: (tk.t / timelineSec) * 100 + '%' }"
          >
            <div class="w-px bg-border" :class="tk.tall ? 'h-2' : 'h-1'" />
            <span v-if="tk.label" class="mt-px text-[8px] leading-none text-muted-foreground">{{ displayTime(tk.t) }}</span>
          </div>
        </div>

        <!-- Camera lane — diamonds: tap = select + fly to the shot, drag = retime -->
        <div class="relative mb-2 h-[22px] rounded-[6px] bg-muted">
          <span class="pointer-events-none absolute left-1.5 top-1/2 -translate-y-1/2 text-[8px] font-semibold uppercase tracking-[0.08em] text-muted-foreground mix-blend-multiply">Camera</span>
          <div
            v-for="k in keyframes"
            :key="k.id"
            role="button"
            tabindex="0"
            class="group absolute top-1/2 flex size-7 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 active:cursor-grabbing"
            :style="{ left: (k.t / timelineSec) * 100 + '%' }"
            :title="displayTime(k.t)"
            :aria-label="`Keyframe at ${displayTime(k.t)}`"
            :aria-pressed="k.id === selectedKfId"
            @pointerdown.stop="kfPointerDown($event, k)"
            @pointermove="kfPointerMove"
            @pointerup="kfPointerUp"
            @pointercancel="kfPointerUp"
            @keydown.enter.prevent="tapKeyframe(k)"
          >
            <div
              class="size-2.5 rotate-45 border-2 border-primary transition-transform group-hover:scale-125"
              :class="k.id === selectedKfId ? 'scale-125 bg-primary' : 'bg-primary-foreground'"
            />
          </div>
        </div>

        <!-- Filmstrip — static-map thumbnails along the route, media stops as dots -->
        <div class="relative">
          <div class="flex h-[30px] gap-0.5 overflow-hidden rounded-[6px] bg-muted">
            <div
              v-for="i in FILMSTRIP_TILES"
              :key="i"
              class="pointer-events-none h-full min-w-0 flex-1 bg-gradient-to-br from-[#2e4a3a] to-[#0f231a]"
            />
          </div>
          <!-- Media dots: tap = open the shot, drag = re-place it on the route -->
          <div
            v-for="s in mediaStops"
            :key="s.m.id"
            role="button"
            tabindex="0"
            class="group absolute top-1/2 flex size-6 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 active:cursor-grabbing"
            :style="{ left: (s.t / timelineSec) * 100 + '%' }"
            :title="s.m.name"
            :aria-label="`${s.m.name} at ${displayTime(s.t)}`"
            @pointerdown.stop="mediaPointerDown($event, s.m.id)"
            @pointermove="mediaPointerMove"
            @pointerup="mediaPointerUp"
            @pointercancel="mediaPointerUp"
            @keydown.enter.prevent="onRailSelect(s.m)"
          >
            <div class="size-2 rounded-full border border-white bg-orange-500 shadow-sm transition-transform group-hover:scale-125" />
          </div>
        </div>

        <!-- Playhead crossing all lanes -->
        <div class="pointer-events-none absolute inset-x-0 bottom-0 top-[14px]">
          <div class="absolute bottom-0 top-0 w-0.5 -translate-x-1/2 bg-foreground" :style="{ left: progressPct + '%' }">
            <div class="absolute -top-1 left-1/2 size-3 -translate-x-1/2 rounded-full bg-foreground shadow-[0_1px_4px_rgba(0,0,0,0.25)] lg:hidden" />
            <!-- Desktop: the head carries the time, like an NLE -->
            <div class="absolute -top-[18px] left-1/2 hidden -translate-x-1/2 whitespace-nowrap rounded-[5px] bg-foreground px-1.5 py-0.5 text-[9px] font-bold tabular-nums leading-none text-background shadow-[0_1px_4px_rgba(0,0,0,0.25)] lg:block">
              {{ displayTime(playback.timeSec) }}
            </div>
          </div>
        </div>
      </div>

      <!-- Transport (mobile — desktop's lives under the canvas) -->
      <div class="mt-auto flex items-center justify-center gap-4 pb-[18px] pt-2.5 lg:hidden">
        <span class="w-10 text-[12px] font-semibold tabular-nums text-muted-foreground">{{ displayTime(playback.timeSec) }}</span>
        <button
          class="flex size-[42px] items-center justify-center rounded-full bg-foreground text-background transition-opacity disabled:opacity-40"
          :disabled="duration <= 0"
          :aria-label="playback.playing ? 'Pause' : 'Play'"
          @click="togglePlay"
        >
          <Pause v-if="playback.playing" :size="15" />
          <Play v-else :size="16" class="ml-0.5" />
        </button>
        <span class="w-10 text-right text-[12px] font-semibold tabular-nums text-muted-foreground">{{ displayTime(playEnd) }}</span>
      </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.35s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
.pause-bar {
  animation: pause-drain linear forwards;
}
@keyframes pause-drain {
  from {
    width: 100%;
  }
  to {
    width: 0%;
  }
}
</style>
