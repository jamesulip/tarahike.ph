<script setup lang="ts">
// Keyframe editor — Screen 3. Interactive map on top (frame the shot by hand),
// solid cream dock below: undo/redo, add-keyframe, scrubbable timeline with
// keyframe diamonds (tap to remove), play/pause. Presets pre-fill the timeline;
// Manual starts it empty. Camera only follows the spline during playback or a
// scrub — otherwise the map is free for the user to set up the next keyframe.
import { computed, onBeforeUnmount, onMounted, ref } from "vue"
import { useRouter } from "vue-router"
import mapboxgl from "mapbox-gl"
import "mapbox-gl/dist/mapbox-gl.css"
import { ChevronLeft, Pause, Play, Plus, Redo2, Undo2 } from "@lucide/vue"
import { Button } from "@/components/ui/button"
import { cameraAt } from "@/lib/keyframes"
import { CAMERA_PRESETS, MANUAL_PRESET } from "@/lib/presets"
import {
  addKeyframe,
  canRedo,
  canUndo,
  currentRoutePoint,
  density,
  duration,
  initTimeline,
  keyframes,
  mapRef,
  playback,
  playEnd,
  redo,
  regenerate,
  removeKeyframe,
  timelineSec,
  undo,
} from "@/composables/useKeyframes"
import { presetIdx, track } from "@/composables/useRoute"

const router = useRouter()
const gpxTrack = track.value! // guaranteed by the router guard
const preset = computed(() => CAMERA_PRESETS[presetIdx.value] ?? MANUAL_PRESET)

const mapContainer = ref<HTMLDivElement>()
const trackEl = ref<HTMLDivElement>()
let map: mapboxgl.Map | undefined
let marker: mapboxgl.Marker | undefined
let resizeObs: ResizeObserver | undefined
let raf = 0
let lastTs = 0
let scrubbing = false

const progressPct = computed(() => (playback.timeSec / timelineSec.value) * 100)

// Speed control: playback.rate scales the whole clock (camera + marker advance
// together), so the resulting video duration = timeline / rate. All visible
// times divide by rate — what you read is what the video will run.
const RATES = [0.5, 1, 1.5, 2]
function cycleRate() {
  playback.rate = RATES[(RATES.indexOf(playback.rate) + 1) % RATES.length]
}

function fmtTime(sec: number) {
  const s = Math.max(0, Math.round(sec))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
}
const displayTime = (sec: number) => fmtTime(sec / playback.rate)

function tick(ts: number) {
  raf = requestAnimationFrame(tick)
  const dt = lastTs ? Math.min((ts - lastTs) / 1000, 0.1) : 0
  lastTs = ts
  if (!map) return

  if (playback.playing) {
    playback.timeSec += dt * playback.rate
    if (playback.timeSec >= playEnd.value) {
      playback.timeSec = playEnd.value
      playback.playing = false
    }
  }

  // Only steer the camera during playback or a scrub — otherwise the map is
  // free for the user to frame the next keyframe.
  if ((playback.playing || scrubbing) && keyframes.value.length > 0) {
    const cam = cameraAt(keyframes.value, playback.timeSec)
    if (cam) map.jumpTo({ center: [cam.lng, cam.lat], zoom: cam.zoom, bearing: cam.bearing, pitch: cam.pitch })
  }

  const pos = currentRoutePoint.value
  if (pos) marker?.setLngLat(pos)
}

function togglePlay() {
  if (duration.value <= 0) return
  if (!playback.playing && playback.timeSec >= playEnd.value) playback.timeSec = 0
  playback.playing = !playback.playing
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
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  scrubTo(e)
}
function scrubMove(e: PointerEvent) {
  if (scrubbing) scrubTo(e)
}
function scrubEnd() {
  scrubbing = false
}

onMounted(() => {
  initTimeline(preset.value.key)

  mapboxgl.accessToken = import.meta.env.VITE_MAPBOX_TOKEN
  map = new mapboxgl.Map({
    container: mapContainer.value!,
    style: "mapbox://styles/mapbox/satellite-streets-v12",
    center: [gpxTrack.points[0].lon, gpxTrack.points[0].lat],
    zoom: 13,
    pitch: 60,
    attributionControl: false,
    antialias: true,
  })
  mapRef.value = map

  map.on("load", () => {
    if (!map) return
    map.resize()
    map.addSource("dem", { type: "raster-dem", url: "mapbox://mapbox.mapbox-terrain-dem-v1", tileSize: 512, maxzoom: 14 })
    map.setTerrain({ source: "dem", exaggeration: 1.2 })
    map.setFog({ range: [0.5, 10], color: "#dce8df", "horizon-blend": 0.3 })
    map.addSource("route", {
      type: "geojson",
      data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: gpxTrack.points.map((p) => [p.lon, p.lat]) } },
    })
    map.addLayer({
      id: "route-line",
      type: "line",
      source: "route",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#c1552e", "line-width": 3, "line-opacity": 0.85 },
    })

    // Route position marker (same as gpx-route-test).
    const el = document.createElement("div")
    el.className = "h-3.5 w-3.5 rounded-full border-2 border-white bg-orange-500 shadow-md"
    marker = new mapboxgl.Marker({ element: el }).setLngLat([gpxTrack.points[0].lon, gpxTrack.points[0].lat]).addTo(map)

    const b = gpxTrack.bounds
    map.fitBounds([[b.west, b.south], [b.east, b.north]], { padding: 60, pitch: 60, duration: 1200 })
  })

  // Grabbing the map pauses playback so the user can frame a keyframe.
  for (const ev of ["mousedown", "touchstart", "wheel"] as const) map.on(ev, () => (playback.playing = false))

  resizeObs = new ResizeObserver(() => map?.resize())
  resizeObs.observe(mapContainer.value!)
  raf = requestAnimationFrame(tick)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  resizeObs?.disconnect()
  marker?.remove()
  marker = undefined
  playback.playing = false
  map?.remove()
  map = undefined
  mapRef.value = undefined
})

function goBack() {
  router.push({ name: "preview" })
}
function exportVideo() {
  // ponytail: export screen (§4) not built yet — Export lands here until it exists.
}
</script>

<template>
  <div class="relative h-screen w-full overflow-hidden bg-card">
    <!-- Map viewport (interactive — frame shots by hand) -->
    <div class="absolute inset-x-0 top-0 bottom-[224px]">
      <div ref="mapContainer" class="size-full" />
      <div class="pointer-events-none absolute inset-x-0 top-0 h-[110px] bg-gradient-to-b from-black/50 to-transparent" />
    </div>

    <!-- Time badge -->
    <div
      class="absolute left-1/2 top-[104px] z-20 -translate-x-1/2 rounded-full border border-[var(--glass-border)] bg-[var(--glass-fill)] px-3 py-1 text-[11px] font-medium text-white backdrop-blur"
    >
      {{ displayTime(playback.timeSec) }} / {{ displayTime(playEnd) }}
    </div>

    <!-- Top bar -->
    <div class="absolute inset-x-0 top-0 z-30 pt-4">
      <div class="flex items-center justify-between px-3.5">
        <button
          class="flex size-8 items-center justify-center rounded-full border border-[var(--glass-border)] bg-[var(--glass-fill)] text-white backdrop-blur"
          @click="goBack"
        >
          <ChevronLeft :size="16" />
        </button>
        <Button variant="primary" size="sm" @click="exportVideo">Export</Button>
      </div>
      <div class="pt-1 pb-2 text-center text-[11px] font-medium text-white/80">
        Keyframe editor · {{ preset.name }}{{ preset.key === "manual" ? "" : " preset" }}
      </div>
    </div>

    <!-- Dock -->
    <div class="absolute inset-x-0 bottom-0 z-20 flex h-[224px] flex-col border-t border-border bg-card px-4 pt-3">
      <!-- Toolbar -->
      <div class="flex items-center gap-2">
        <button
          class="flex size-[34px] items-center justify-center rounded-[9px] bg-muted text-foreground disabled:pointer-events-none disabled:opacity-35"
          :disabled="!canUndo"
          aria-label="Undo"
          @click="undo"
        >
          <Undo2 :size="16" />
        </button>
        <button
          class="flex size-[34px] items-center justify-center rounded-[9px] bg-muted text-foreground disabled:pointer-events-none disabled:opacity-35"
          :disabled="!canRedo"
          aria-label="Redo"
          @click="redo"
        >
          <Redo2 :size="16" />
        </button>
        <button
          class="h-[34px] rounded-[9px] bg-muted px-2.5 text-[12px] font-semibold tabular-nums text-foreground"
          :title="`Speed ${playback.rate}× — video runs ${displayTime(playEnd)}`"
          @click="cycleRate"
        >
          {{ playback.rate }}×
        </button>
        <!-- Keyframe density: sparse = calmer camera, dense = more shot changes -->
        <div v-if="preset.key !== 'manual'" class="flex w-full min-w-0 max-w-64 items-center gap-1.5 px-1.5">
          <span class="hidden text-[10px] text-muted-foreground sm:block">calm</span>
          <input
            v-model.number="density"
            type="range"
            min="0.5"
            max="1.5"
            step="0.25"
            class="min-w-0 flex-1 accent-primary"
            aria-label="Keyframe density"
            @change="regenerate(preset.key)"
          >
          <span class="hidden text-[10px] text-muted-foreground sm:block">detail</span>
        </div>
        <div class="flex-1" />
        <Button variant="inverse" size="sm" @click="addKeyframe">
          <Plus :size="13" />
          Keyframe
        </Button>
      </div>

      <!-- Timeline -->
      <div class="mt-[22px]">
        <div
          ref="trackEl"
          class="relative h-[26px] cursor-pointer touch-none"
          @pointerdown="scrubStart"
          @pointermove="scrubMove"
          @pointerup="scrubEnd"
          @pointercancel="scrubEnd"
        >
          <div class="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-muted">
            <div class="absolute inset-y-0 left-0 rounded-full bg-primary" :style="{ width: progressPct + '%' }" />
          </div>
          <div
            v-for="k in keyframes"
            :key="k.id"
            class="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 cursor-pointer border-2 border-primary bg-primary-foreground"
            :style="{ left: (k.t / timelineSec) * 100 + '%' }"
            :title="displayTime(k.t)"
            @pointerdown.stop
            @click.stop="removeKeyframe(k.id)"
          />
          <div
            class="pointer-events-none absolute top-1/2 z-10 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground shadow-[0_1px_4px_rgba(0,0,0,0.25)]"
            :style="{ left: progressPct + '%' }"
          />
        </div>
        <div class="mt-1 flex justify-between text-[10px] text-muted-foreground">
          <span>{{ displayTime(playback.timeSec) }}</span>
          <span>{{ displayTime(timelineSec) }}</span>
        </div>
      </div>

      <!-- Playback -->
      <div class="mt-auto flex items-center justify-center gap-4 pb-[22px]">
        <span class="w-10 text-[12px] font-semibold text-muted-foreground">{{ displayTime(playback.timeSec) }}</span>
        <button
          class="flex size-[42px] items-center justify-center rounded-full bg-foreground text-background disabled:opacity-40"
          :disabled="duration <= 0"
          :aria-label="playback.playing ? 'Pause' : 'Play'"
          @click="togglePlay"
        >
          <Pause v-if="playback.playing" :size="15" />
          <Play v-else :size="16" class="ml-0.5" />
        </button>
        <span class="w-10 text-right text-[12px] font-semibold text-muted-foreground">{{ displayTime(playEnd) }}</span>
      </div>
    </div>
  </div>
</template>
