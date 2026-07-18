<script setup lang="ts">
// Preview — Screen 2 (grid-picker variant). Full-bleed Mapbox 3D-terrain flyover
// that plays the selected camera preset along the route. "Change style" opens a
// 2-column grid of the presets. Media aligned on upload appear as pins on the
// live map. Frosted stats sheet + Continue.
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue"
import { useRouter } from "vue-router"
import maplibregl from "maplibre-gl"
import "maplibre-gl/dist/maplibre-gl.css"
import {
  ArrowRight,
  ChevronLeft,
  Image as ImageIcon,
  LayoutGrid,
  MoreHorizontal,
  Pause,
  Play,
  Route as RouteIcon,
  Settings,
  Upload,
  Video,
  X,
  Check,
} from "@lucide/vue"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Drawer, DrawerClose, DrawerContent, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { CAMERA_PRESETS, MANUAL_PRESET } from "@/lib/presets"
import { analyzeRoute, formatDistanceKm, formatDuration, formatElevation, sampleRouteAtT } from "@/lib/routeAnalysis"
import { cameraAt, generateKeyframes, type CinematicPreset, type Keyframe } from "@/lib/keyframes"
import { PRESET_ICON } from "@/lib/presetIcons"
import { BASEMAPS, addTerrainAndSky, basemapStyle } from "@/lib/basemap"
import { basemapKey, media, presetIdx, track } from "@/composables/useRoute"

const router = useRouter()

// Grid shows the generated presets + Manual (blank timeline, editor-only).
const GRID_PRESETS = [...CAMERA_PRESETS, MANUAL_PRESET]
const idx = ref(presetIdx.value)
const preset = computed(() => GRID_PRESETS[idx.value] ?? GRID_PRESETS[0])
const playing = ref(true)
const gridOpen = ref(false)
const showToggle = ref(false)
const selMedia = ref<number | null>(null)
const pinPx = ref<Record<number, { x: number; y: number }>>({})

const mapContainer = ref<HTMLDivElement>()
const map = shallowRef<maplibregl.Map>()
let marker: maplibregl.Marker | undefined
let raf = 0
let startTs = 0
let ready = false
let toggleTimer: ReturnType<typeof setTimeout> | undefined
let resizeObs: ResizeObserver | undefined

const gpxTrack = track.value! // guaranteed by the router guard
const { route, meta } = analyzeRoute(gpxTrack) // stats + enriched points for pins

// Keyframe camera (gpx-route-test approach): generate keyframes per preset,
// interpolate the full Mapbox camera along the timeline with a Catmull-Rom spline.
// Manual has nothing to generate — the map just frames the route.
const genKfs = (key: string): Keyframe[] => (key === "manual" ? [] : generateKeyframes(gpxTrack, key as CinematicPreset))
let kfs: Keyframe[] = genKfs(preset.value.key)
// Reactive: switching preset in the grid regenerates kfs and must retime the
// loop (mounting on Manual starts at 0 — a const would freeze every preset after).
const videoDurationSec = ref(kfs.length ? kfs[kfs.length - 1].t : 0)
// ponytail: compress the (minutes-long) real timeline into a watchable preview
// loop; the stat still shows the true video length. Widen if it feels too fast.
const previewLoopSec = computed(() => Math.max(20, Math.min(videoDurationSec.value, 45)))

const stats = computed(() => ({
  distance: formatDistanceKm(meta.distanceKm),
  elev: formatElevation(meta.elevationGainM),
  duration: formatDuration(videoDurationSec.value),
}))

// Placed media with a fixed [lng, lat] on the route (from their aligned progress).
const mediaPoints = computed(() =>
  media.value
    .filter((m) => m.progress !== null)
    .map((m) => {
      const p = sampleRouteAtT(route, m.progress!)
      return {
        id: m.id,
        kind: m.kind,
        time: m.time,
        km: (m.distanceM! / 1000).toFixed(1),
        lngLat: [p.lng, p.lat] as [number, number],
      }
    }),
)

function fmtTime(epoch: number) {
  return new Date(epoch).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
}

// Playback: walk the keyframe timeline (compressed to previewLoopSec wall-clock),
// jump the Mapbox camera to the spline-interpolated state, project pins.
let progressT = 0
function tick(ts: number) {
  raf = requestAnimationFrame(tick)
  if (!ready || !map.value) return
  const loopMs = previewLoopSec.value * 1000
  if (playing.value) {
    if (!startTs) startTs = ts - progressT * loopMs // resume from current position
    progressT = ((ts - startTs) % loopMs) / loopMs
  } else {
    startTs = 0
  }
  const cam = cameraAt(kfs, progressT * videoDurationSec.value)
  if (cam) map.value.jumpTo({ center: [cam.lng, cam.lat], zoom: cam.zoom, bearing: cam.bearing, pitch: cam.pitch })
  const pos = sampleRouteAtT(route, progressT)
  marker?.setLngLat([pos.lng, pos.lat])
  projectPins()
}

function projectPins() {
  if (!map.value) return
  const next: Record<number, { x: number; y: number }> = {}
  for (const p of mediaPoints.value) {
    const pt = map.value.project(p.lngLat)
    next[p.id] = { x: pt.x, y: pt.y }
  }
  pinPx.value = next
}

// Terrain + route line — everything a basemap swap wipes (markers are DOM, they survive).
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

onMounted(() => {
  const m = new maplibregl.Map({
    container: mapContainer.value!,
    style: basemapStyle(basemapKey.value),
    center: [gpxTrack.points[0].lon, gpxTrack.points[0].lat],
    zoom: 14,
    pitch: 60,
    interactive: false,
    attributionControl: false,
    canvasContextAttributes: { antialias: true },
  })
  map.value = m
  // The container often finishes layout after the map is constructed; keep the
  // GL canvas matched to it or it renders into a stale (tiny) size and looks blank.
  resizeObs = new ResizeObserver(() => m.resize())
  resizeObs.observe(mapContainer.value!)
  m.on("load", () => {
    m.resize()
    addSceneLayers(m)
    // Route position marker (same as gpx-route-test).
    const el = document.createElement("div")
    el.className = "h-3.5 w-3.5 rounded-full border-2 border-white bg-orange-500 shadow-md"
    marker = new maplibregl.Marker({ element: el }).setLngLat([gpxTrack.points[0].lon, gpxTrack.points[0].lat]).addTo(m)
    if (preset.value.key === "manual") fitRoute()
    ready = true
  })
  raf = requestAnimationFrame(tick)
})

// Swapping the basemap replaces the whole style — put terrain + route back once
// the new one is in.
watch(basemapKey, (k) => {
  const m = map.value
  if (!m) return
  m.setTerrain(null) // detach first — a mid-swap render frame referencing the torn-down DEM throws in maplibre
  m.setStyle(basemapStyle(k), { diff: false })
  m.once("style.load", () => addSceneLayers(m))
})

// Switching preset regenerates the keyframe timeline for that shot style;
// Manual clears it and settles on a framed overview of the whole route.
watch(idx, (i) => {
  kfs = genKfs(GRID_PRESETS[i].key)
  videoDurationSec.value = kfs.length ? kfs[kfs.length - 1].t : 0
  if (!kfs.length) fitRoute()
})

function fitRoute() {
  const b = gpxTrack.bounds
  map.value?.fitBounds([[b.west, b.south], [b.east, b.north]], { padding: 60, pitch: 60, duration: 1200 })
}

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  resizeObs?.disconnect()
  marker?.remove()
  marker = undefined
  map.value?.remove()
})

function togglePlay() {
  playing.value = !playing.value
}
function flashToggle() {
  showToggle.value = true
  clearTimeout(toggleTimer)
  toggleTimer = setTimeout(() => (showToggle.value = false), 1500)
}
function pickPreset(i: number) {
  idx.value = i
  presetIdx.value = i
  playing.value = true
  gridOpen.value = false
}
function toggleSel(id: number) {
  selMedia.value = selMedia.value === id ? null : id
}
function goBack() {
  router.push({ name: "upload" })
}
function continueFlow() {
  presetIdx.value = idx.value
  router.push({ name: "editor" })
}
</script>

<template>
  <div class="relative h-screen w-full overflow-hidden bg-[var(--surface-inverse)]">
    <!-- Live map flyover. size-full (not just inset-0): maplibre-gl.css forces the
         container to position:relative, which cancels inset-0's stretch. -->
    <div ref="mapContainer" class="absolute inset-0 size-full" @click="flashToggle" />

    <!-- Scrims -->
    <div class="pointer-events-none absolute inset-x-0 top-0 h-[150px] bg-gradient-to-b from-black/55 to-transparent" />
    <div class="pointer-events-none absolute inset-x-0 bottom-0 h-[300px] bg-gradient-to-t from-black/60 to-transparent" />

    <!-- Center play/pause -->
    <button
      class="absolute left-1/2 top-[44%] z-20 flex size-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-[var(--glass-border)] bg-white/12 text-[var(--on-map)] backdrop-blur-md transition-opacity"
      :class="showToggle || !playing ? 'opacity-100' : 'opacity-0'"
      @click.stop="togglePlay"
    >
      <Pause v-if="playing" :size="20" />
      <Play v-else :size="22" />
    </button>

    <!-- Media pins projected onto the map -->
    <div class="pointer-events-none absolute inset-0 z-10">
      <div
        v-for="p in mediaPoints"
        v-show="pinPx[p.id]"
        :key="p.id"
        class="pointer-events-auto absolute -translate-x-1/2 -translate-y-full"
        :style="{ left: (pinPx[p.id]?.x ?? 0) + 'px', top: (pinPx[p.id]?.y ?? 0) + 'px' }"
      >
        <div
          v-if="selMedia === p.id"
          class="absolute bottom-[calc(100%+5px)] left-1/2 -translate-x-1/2 whitespace-nowrap rounded-[7px] bg-[rgba(20,32,26,0.85)] px-2 py-[3px] text-[11px] font-semibold text-white backdrop-blur"
        >
          {{ fmtTime(p.time) }} · {{ p.km }} km
        </div>
        <button
          class="relative flex size-[30px] items-center justify-center rounded-[9px] border-2 bg-gradient-to-br from-[#5a7a52] to-[#1f3d2b] text-white shadow-[0_2px_6px_rgba(0,0,0,0.4)] transition-transform hover:scale-110 active:scale-95"
          :class="selMedia === p.id ? 'scale-110 border-[#e2673c]' : 'border-white'"
          @click="toggleSel(p.id)"
        >
          <Video v-if="p.kind === 'video'" :size="12" />
          <ImageIcon v-else :size="12" />
        </button>
      </div>
    </div>

    <!-- Top bar -->
    <div class="absolute inset-x-0 top-0 z-30 flex items-center justify-between px-3.5 pb-2.5 pt-4">
      <button
        class="flex size-[34px] items-center justify-center rounded-full border border-[var(--glass-border)] bg-[var(--glass-fill)] text-white backdrop-blur transition-all hover:bg-white/20 active:scale-90"
        @click="goBack"
      >
        <ChevronLeft :size="18" />
      </button>
      <div class="text-center">
        <div class="font-serif text-[15px] font-bold text-white drop-shadow">Route preview</div>
        <div class="mt-px text-[11px] text-white/75">{{ gpxTrack.name }}</div>
      </div>
      <button class="flex size-[34px] items-center justify-center rounded-full border border-[var(--glass-border)] bg-[var(--glass-fill)] text-white backdrop-blur transition-all hover:bg-white/20 active:scale-90">
        <MoreHorizontal :size="18" />
      </button>
    </div>

    <!-- Preset badge -->
    <div class="absolute left-3.5 top-[74px] z-20 flex items-center gap-1.5 rounded-full border border-[var(--glass-border)] bg-[var(--glass-fill)] py-[5px] pl-[5px] pr-3 text-white backdrop-blur">
      <span class="flex size-6 items-center justify-center rounded-full bg-primary">
        <component :is="PRESET_ICON[preset.key]" :size="13" />
      </span>
      <span class="text-[12px] font-semibold">{{ preset.name }}</span>
    </div>

    <!-- Live pill -->
    <button
      class="absolute right-3.5 top-[78px] z-20 flex items-center gap-1.5 rounded-full border border-[var(--glass-border)] bg-[var(--glass-fill)] px-2.5 py-[5px] text-[10px] font-semibold text-white backdrop-blur"
      @click="togglePlay"
    >
      <span
        class="size-1.5 rounded-full"
        :class="playing ? 'animate-pulse bg-[#e26a4a]' : 'bg-white/50'"
      />
      {{ playing ? "Playing" : "Paused" }}
    </button>

    <!-- Change style -->
    <button
      class="absolute bottom-[268px] left-1/2 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-white/92 px-[18px] py-[11px] text-[12.5px] font-bold text-foreground shadow-[0_6px_18px_rgba(0,0,0,0.25)] backdrop-blur transition-transform hover:scale-105 active:scale-95"
      @click="gridOpen = true"
    >
      <LayoutGrid :size="13" />
      Change style
    </button>

    <!-- Frosted stats sheet -->
    <!-- inset-x + max-w + mx-auto: full-width sheet on phones, centered HUD card on wider screens -->
    <Card
      class="absolute inset-x-3.5 bottom-[30px] z-20 mx-auto w-auto max-w-md gap-0 rounded-[22px] border-[var(--sheet-border)] bg-[var(--sheet-fill)] p-4 py-4 shadow-[var(--shadow-card)] backdrop-blur-xl sm:w-full"
    >
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <RouteIcon :size="13" />
          <span>Loaded: {{ gpxTrack.name }}</span>
        </div>
        <button class="flex items-center gap-1 py-1 text-[11.5px] font-semibold text-primary" @click="goBack">
          <Upload :size="13" />
          Change
        </button>
      </div>

      <div class="mt-3 grid grid-cols-3 gap-2">
        <div class="rounded-[8px] bg-muted/70 px-2.5 py-2.5">
          <div class="mb-[3px] text-[10px] uppercase tracking-[0.03em] text-muted-foreground">Distance</div>
          <div class="font-serif text-[14.5px] font-bold text-foreground">{{ stats.distance }}</div>
        </div>
        <div class="rounded-[8px] bg-muted/70 px-2.5 py-2.5">
          <div class="mb-[3px] text-[10px] uppercase tracking-[0.03em] text-muted-foreground">Elev gain</div>
          <div class="font-serif text-[14.5px] font-bold text-foreground">{{ stats.elev }}</div>
        </div>
        <div class="rounded-[8px] bg-muted/70 px-2.5 py-2.5">
          <div class="mb-[3px] text-[10px] uppercase tracking-[0.03em] text-muted-foreground">Duration</div>
          <div class="font-serif text-[14.5px] font-bold text-foreground">{{ stats.duration }}</div>
        </div>
      </div>

      <div class="mt-3 flex gap-2">
        <Button variant="primary" class="flex-1" @click="continueFlow">
          Continue
          <ArrowRight :size="15" />
        </Button>
        <Button variant="secondary" size="md" class="w-[46px] px-0">
          <Settings :size="16" />
        </Button>
      </div>
    </Card>

    <!-- Grid picker (shadcn-vue Drawer) -->
    <Drawer v-model:open="gridOpen" :should-scale-background="false">
      <DrawerContent class="mx-auto w-full max-w-md bg-card px-[18px] pb-6 sm:max-w-2xl">
        <DrawerHeader class="gap-0 px-0 pb-3.5 pt-2">
          <div class="flex items-center justify-between">
            <DrawerTitle class="font-serif text-[16px] font-bold text-foreground">Choose style</DrawerTitle>
            <DrawerClose class="flex size-[30px] items-center justify-center rounded-full bg-muted text-foreground">
              <X :size="14" />
            </DrawerClose>
          </div>
        </DrawerHeader>
        <div class="overflow-y-auto pb-2">
          <div class="mb-2 text-[10px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">Camera</div>
          <div class="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
            <Card
              v-for="(p, i) in GRID_PRESETS"
              :key="p.key"
              class="cursor-pointer gap-2 overflow-visible rounded-[14px] border-[1.5px] p-3 py-3 shadow-none ring-0 transition-all hover:scale-[1.03] active:scale-[0.98]"
              :class="i === idx ? 'border-primary bg-[var(--accent-tint)]' : 'border-border bg-background hover:border-primary/50'"
              @click="pickPreset(i)"
            >
              <div class="relative flex h-[84px] w-full items-center justify-center rounded-[8px] bg-gradient-to-br from-[#2e4a3a] to-[#0f231a] text-white">
                <component :is="PRESET_ICON[p.key]" :size="22" class="drop-shadow" />
                <span
                  v-if="i === idx"
                  class="absolute right-1.5 top-1.5 flex size-[18px] items-center justify-center rounded-full bg-primary text-primary-foreground"
                >
                  <Check :size="11" />
                </span>
              </div>
              <div class="text-[12.5px] font-bold text-foreground">{{ p.name }}</div>
              <div class="text-[10.5px] leading-[1.35] text-muted-foreground">{{ p.desc }}</div>
            </Card>
          </div>
          <div class="mb-2 mt-4 text-[10px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">Map</div>
          <div class="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <Card
              v-for="b in BASEMAPS"
              :key="b.key"
              class="cursor-pointer gap-0.5 overflow-visible rounded-[14px] border-[1.5px] p-3 py-3 shadow-none ring-0 transition-all hover:scale-[1.03] active:scale-[0.98]"
              :class="b.key === basemapKey ? 'border-primary bg-[var(--accent-tint)]' : 'border-border bg-background hover:border-primary/50'"
              @click="basemapKey = b.key"
            >
              <div class="flex items-center justify-between">
                <div class="text-[12.5px] font-bold text-foreground">{{ b.name }}</div>
                <span
                  v-if="b.key === basemapKey"
                  class="flex size-[18px] items-center justify-center rounded-full bg-primary text-primary-foreground"
                >
                  <Check :size="11" />
                </span>
              </div>
              <div class="text-[10.5px] leading-[1.35] text-muted-foreground">{{ b.desc }}</div>
            </Card>
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  </div>
</template>
