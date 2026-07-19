<script setup lang="ts">
// Export — Screen 4. Renders the flyover to an MP4 (WebCodecs + mp4-muxer) at
// the frame aspect chosen in the editor, media stops and visible data overlays
// included. Settings-first: renders take minutes and fire a lot of tile
// requests, so nothing starts until "Render video". The design mock for this
// screen is unreachable — built from the app's established glass/frosted
// language (PreviewPage sheet + EditorPage letterbox frame).
import { computed, onBeforeUnmount, onMounted, ref } from "vue"
import { useRouter } from "vue-router"
import maplibregl from "maplibre-gl"
import "maplibre-gl/dist/maplibre-gl.css"
import { ChevronDown, ChevronLeft, Mountain } from "@lucide/vue"
import { AspectRatio } from "@/components/ui/aspect-ratio"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  buildExportPlan,
  estimateTotalSec,
  pickCodec,
  renderExport,
  webCodecsAvailable,
  type ExportInputs,
} from "@/lib/exporter"
import { addTerrainAndSky, basemapStyle } from "@/lib/basemap"
import { drawOverlays as drawOverlayWidgets } from "@/lib/overlayWidgets"
import { telemetryForTrack } from "@/lib/telemetry"
import { formatDuration } from "@/lib/routeAnalysis"
import { basemapKey, media, mediaFileUrl, track } from "@/composables/useRoute"
import { keyframes, playbackRate, playEnd, routeDurationSec, routePointAt } from "@/composables/useKeyframes"
import { ASPECTS, aspectKey, fitRatio, widgets } from "@/composables/useOverlays"
import { projectName } from "@/composables/usePersistence"

const router = useRouter()
const gpxTrack = track.value! // guaranteed by the router guard

const FPS_OPTIONS = [
  { key: "30", label: "30 fps", value: 30 },
  { key: "24", label: "24 fps", value: 24 },
  { key: "15", label: "15 fps (faster)", value: 15 },
] as const
const fpsKey = ref<"30" | "24" | "15">("30")
const fps = computed(() => FPS_OPTIONS.find((f) => f.key === fpsKey.value)?.value ?? 30)

const MODES = [
  { key: "fast", label: "Fast (Real-time)" },
  { key: "perfect", label: "High Quality (Slow)" },
] as const
const modeKey = ref<"fast" | "perfect">("fast")
const mode = computed(() => MODES.find((m) => m.key === modeKey.value) ?? MODES[0])

type Phase = "unsupported" | "settings" | "rendering" | "done" | "error"
const phase = ref<Phase>("settings")
const errorMsg = ref("")

// ---- Frame geometry (EditorPage letterbox pattern) --------------------------
const aspect = computed(() => ASPECTS.find((a) => a.key === aspectKey.value) ?? ASPECTS[0])
const viewportEl = ref<HTMLDivElement>()
const vpSize = ref({ w: 0, h: 0 })
let resizeObs: ResizeObserver | undefined
// "Fit" resolves to the ratio the EDITOR frame had while framing (persisted);
// only if that never got measured does this page's own viewport stand in.
const resolvedRatio = computed(
  () => aspect.value.ratio ?? fitRatio.value ?? (vpSize.value.h > 0 ? vpSize.value.w / vpSize.value.h : 9 / 16),
)
const frameWidth = computed(() => {
  const { w, h } = vpSize.value
  return w && h ? `${Math.min(w, h * resolvedRatio.value)}px` : "100%"
})

// ---- Settings ----------------------------------------------------------------
const QUALITIES = [
  { key: "1080", label: "1080p", shortSide: 1080 },
  { key: "720", label: "720p", shortSide: 720 },
] as const
const qualityKey = ref<"1080" | "720">("1080")
const quality = computed(() => QUALITIES.find((q) => q.key === qualityKey.value) ?? QUALITIES[0])

/** Even-dimension output size for the chosen aspect (H.264 requires even). */
function outputDims(ratio: number, shortSide: number): { w: number; h: number } {
  const w = ratio >= 1 ? Math.round(shortSide * ratio) : shortSide
  const h = ratio >= 1 ? shortSide : Math.round(shortSide / ratio)
  return { w: w & ~1, h: h & ~1 }
}
const dims = computed(() => outputDims(resolvedRatio.value, quality.value.shortSide))

const estimatedSec = computed(() =>
  estimateTotalSec({ media: media.value, playEnd: playEnd.value, playbackRate: playbackRate.value }),
)

// ---- Rendering ----------------------------------------------------------------
const mapContainer = ref<HTMLDivElement>()
const previewCanvas = ref<HTMLCanvasElement>()
const progress = ref({ done: 0, total: 1 })
const cacheProgress = ref<{ done: number; total: number } | null>(null)
const etaSec = ref<number | null>(null)
let abort: AbortController | undefined
let renderStart = 0

const result = ref<{ url: string; sizeMb: string; w: number; h: number; sec: number; filename?: string } | null>(null)
let resultBlob: Blob | null = null
const canShareResult = ref(false)

const filename = computed(() => {
  const base = (projectName.value || gpxTrack.name || "flyover")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
  return `${base || "flyover"}.mp4`
})

/** We don't pass a maplibre `pixelRatio`; its canvas backing = container CSS px
 * × devicePixelRatio. Pin DPR to 1 for the render so the GL canvas is exactly
 * the output size. Restored (idempotently) in render()'s finally AND on unmount
 * — a navigation mid-render must not leave the editor's map at 1× on Hi-DPI. */
let restoreDprFn: (() => void) | null = null
function withDpr1() {
  const desc = Object.getOwnPropertyDescriptor(window, "devicePixelRatio")
  try {
    Object.defineProperty(window, "devicePixelRatio", { get: () => 1, configurable: true })
  } catch {
    return // non-configurable — drawImage scaling normalizes instead
  }
  restoreDprFn = () => {
    restoreDprFn = null
    if (desc) Object.defineProperty(window, "devicePixelRatio", desc)
    else delete (window as { devicePixelRatio?: number }).devicePixelRatio
  }
}
function restoreDpr() {
  restoreDprFn?.()
}

// Big overlay percentage on the preview frame — caching % until tiles are warm,
// then the frame-render %.
const renderPct = computed(() => {
  const p = cacheProgress.value ?? progress.value
  return Math.round((p.done / Math.max(1, p.total)) * 100)
})

function onProgress(done: number, total: number) {
  progress.value = { done, total }
  const elapsed = (performance.now() - renderStart) / 1000
  etaSec.value = done > 4 && elapsed > 1 ? ((total - done) * elapsed) / done : null
}

function onFrame(out: HTMLCanvasElement) {
  const canvas = previewCanvas.value
  if (!canvas) return
  const dpr = window.devicePixelRatio || 1
  const w = Math.round(canvas.clientWidth * dpr)
  const h = Math.round(canvas.clientHeight * dpr)
  if (w <= 0 || h <= 0) return
  if (canvas.width !== w) canvas.width = w
  if (canvas.height !== h) canvas.height = h
  const ctx = canvas.getContext("2d")
  if (!ctx) return
  // Contain-fit, never stretch: if the preview box's aspect drifts from the
  // output's (mid-relayout, stale measurements), letterbox instead of lying
  // about what the encoded frame looks like.
  const fit = Math.min(w / out.width, h / out.height)
  const dw = Math.round(out.width * fit)
  const dh = Math.round(out.height * fit)
  ctx.fillStyle = "#000"
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(out, Math.round((w - dw) / 2), Math.round((h - dh) / 2), dw, dh)
}

async function render() {
  const { w, h } = dims.value
  const outFps = fps.value
  const codec = await pickCodec(w, h, outFps)
  if (!codec) {
    phase.value = "unsupported"
    return
  }
  phase.value = "rendering"
  progress.value = { done: 0, total: 1 }
  cacheProgress.value = { done: 0, total: 1 } // pre-warm runs first
  etaSec.value = null
  renderStart = performance.now()
  abort = new AbortController()
  withDpr1()
  let map: maplibregl.Map | undefined
  try {
    const container = mapContainer.value!
    container.style.width = `${w}px`
    container.style.height = `${h}px`
    map = new maplibregl.Map({
      container,
      style: basemapStyle(basemapKey.value),
      center: [gpxTrack.points[0].lon, gpxTrack.points[0].lat],
      zoom: 13,
      pitch: 60,
      interactive: false,
      attributionControl: false,
      // preserveDrawingBuffer required to read pixels off the GL canvas for export
      canvasContextAttributes: { antialias: true, preserveDrawingBuffer: true },
      fadeDuration: 0, // no raster cross-fade — deterministic frames, faster idle
      maxTileCacheSize: 1000, // hold pre-warmed tiles in memory through the whole render (tune vs RAM)
    })
    // 'load' never fires when the style fetch fails (offline, bad token) — a
    // bare await would hang the render forever with DPR still pinned. Race it
    // against the map's error event and the cancel signal.
    await new Promise<void>((resolve, reject) => {
      const signal = abort!.signal
      const cleanup = () => {
        map!.off("load", onLoad)
        map!.off("error", onError)
        signal.removeEventListener("abort", onAbort)
      }
      const onLoad = () => {
        cleanup()
        resolve()
      }
      const onError = (e: { error?: Error }) => {
        cleanup()
        reject(e.error ?? new Error("The map failed to load."))
      }
      const onAbort = () => {
        cleanup()
        reject(new DOMException("Export cancelled", "AbortError"))
      }
      map!.once("load", onLoad)
      map!.once("error", onError)
      signal.addEventListener("abort", onAbort, { once: true })
    })
    addTerrainAndSky(map)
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

    const tele = telemetryForTrack(gpxTrack)
    const anyOverlays = widgets.value.some((x) => x.visible)
    const inputs: ExportInputs = {
      keyframes: keyframes.value,
      playEnd: playEnd.value,
      playbackRate: playbackRate.value,
      routeDurationSec: routeDurationSec.value,
      media: media.value,
      getMediaUrl: mediaFileUrl,
      routePointAt,
      drawOverlays: anyOverlays
        ? (ctx, cw, ch, routeSec) =>
            drawOverlayWidgets(ctx, widgets.value, cw, ch, {
              progress: routeDurationSec.value > 0 ? Math.min(routeSec / routeDurationSec.value, 1) : 0,
              elapsedSec: routeSec / playbackRate.value,
              totalSec: playEnd.value / playbackRate.value,
              tele,
            })
        : undefined,
    }
    const plan = await buildExportPlan(inputs, outFps, abort.signal)
    const blob = await renderExport({
      map,
      plan,
      settings: { width: w, height: h, fps: outFps, codec: codec.codec, bitrate: codec.bitrate },
      inputs,
      signal: abort.signal,
      fastMode: modeKey.value === "fast",
      onFrame,
      onProgress,
      onPrewarm: (done, total) => {
        cacheProgress.value = done < total ? { done, total } : null
        if (done >= total) renderStart = performance.now() // start the ETA clock at the first real frame, not the cache pass
      },
    })

    if (result.value) URL.revokeObjectURL(result.value.url)
    resultBlob = blob
    // Result is always MP4 with VideoEncoder + mp4-muxer
    const finalFilename = filename.value
    result.value = { url: URL.createObjectURL(blob), sizeMb: (blob.size / 1e6).toFixed(1), w, h, sec: plan.totalSec, filename: finalFilename }
    const file = new File([blob], finalFilename, { type: blob.type })
    canShareResult.value = !!navigator.canShare?.({ files: [file] })
    phase.value = "done"
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      phase.value = "settings"
    } else {
      errorMsg.value = e instanceof Error ? e.message : "Export failed."
      phase.value = "error"
    }
  } finally {
    map?.remove()
    restoreDpr()
    cacheProgress.value = null
  }
}

function cancel() {
  abort?.abort()
}

async function save() {
  if (!result.value) return
  const a = document.createElement("a")
  a.href = result.value.url
  // Use the actual filename which may have .webm extension
  a.download = result.value.filename || filename.value
  a.click()
}

async function share() {
  if (!resultBlob || !result.value) return
  const file = new File([resultBlob], result.value.filename || filename.value, { type: resultBlob.type })
  await navigator.share({ files: [file] }).catch(() => {
    // user dismissed the sheet — nothing to do
  })
}

function goBack() {
  router.push({ name: "editor" })
}

onMounted(() => {
  if (!webCodecsAvailable()) phase.value = "unsupported"
  const measure = () => {
    const el = viewportEl.value
    if (el) vpSize.value = { w: el.clientWidth, h: el.clientHeight }
  }
  // Measure synchronously — ResizeObserver's first delivery rides the frame
  // cycle, and a throttled/background tab can delay it indefinitely, leaving
  // frameWidth at its 100% fallback (a giant wrong-aspect frame that also made
  // the live render preview look distorted).
  measure()
  resizeObs = new ResizeObserver(measure)
  resizeObs.observe(viewportEl.value!)
})

onBeforeUnmount(() => {
  abort?.abort()
  restoreDpr() // immediately — the editor's map may be constructed before render()'s finally runs
  resizeObs?.disconnect()
  if (result.value) URL.revokeObjectURL(result.value.url)
})
</script>

<template>
  <div class="relative flex h-screen w-full flex-col overflow-hidden bg-[var(--surface-inverse)]">
    <!-- Offscreen export map — opacity 0 keeps GL rendering; display:none would break it.
         position must be INLINE: maplibre-gl.css forces .maplibregl-map to
         position:relative, which beats the Tailwind `fixed` utility and would
         drop the (output-sized!) container into normal flow, shoving the whole
         page down for the duration of the render. -->
    <div ref="mapContainer" class="pointer-events-none -z-10 opacity-0" style="position: fixed; left: 0; top: 0" />

    <!-- Desktop top bar (mobile keeps the floating glass bar) -->
    <header class="hidden h-14 shrink-0 items-center gap-3 border-b border-border bg-card px-4 lg:flex">
      <button
        class="flex size-8 items-center justify-center rounded-[9px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        aria-label="Back to editor"
        @click="goBack"
      >
        <ChevronLeft :size="17" />
      </button>
      <div class="min-w-0">
        <div class="truncate font-serif text-[15px] font-semibold leading-tight text-foreground">Export video</div>
        <div class="text-[11px] leading-tight text-muted-foreground">{{ projectName || gpxTrack.name }}</div>
      </div>
    </header>

    <!-- Main row: letterboxed frame + desktop settings panel -->
    <div class="relative flex min-h-0 flex-1">
      <div class="relative min-w-0 flex-1">
    <!-- Top bar (mobile — desktop uses the solid header) -->
    <div class="absolute inset-x-0 top-0 z-30 pt-4 lg:hidden">
      <div class="flex items-center px-3.5">
        <button
          class="flex size-8 items-center justify-center rounded-full border border-[var(--glass-border)] bg-[var(--glass-fill)] text-white backdrop-blur"
          aria-label="Back to editor"
          @click="goBack"
        >
          <ChevronLeft :size="16" />
        </button>
      </div>
      <div class="pointer-events-none absolute inset-x-0 top-4 text-center">
        <div class="font-serif text-[15px] font-bold text-white">Export video</div>
        <div class="text-[11px] font-medium text-white/75">{{ projectName || gpxTrack.name }}</div>
      </div>
    </div>

    <!-- Letterboxed frame -->
    <div ref="viewportEl" class="absolute inset-x-4 bottom-[218px] top-[76px] flex items-center justify-center overflow-hidden lg:inset-x-10 lg:bottom-8 lg:top-8">
      <div :style="{ width: frameWidth }">
        <AspectRatio :ratio="resolvedRatio" class="overflow-hidden rounded-[14px] border border-white/10 bg-black shadow-[var(--shadow-card)]">
          <video
            v-if="phase === 'done' && result"
            :src="result.url"
            controls
            playsinline
            class="size-full object-contain"
          />
          <canvas v-else-if="phase === 'rendering'" ref="previewCanvas" class="size-full" />
          <div v-else class="flex size-full items-center justify-center bg-gradient-to-br from-[#2e4a3a] to-[#0f231a] text-white/70">
            <Mountain :size="40" class="drop-shadow" />
          </div>
          <!-- Progress percentage over the live render preview -->
          <div v-if="phase === 'rendering'" class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/30">
            <div class="font-serif text-[34px] font-bold leading-none tabular-nums text-white drop-shadow-lg">{{ renderPct }}%</div>
            <div class="text-[10px] font-semibold uppercase tracking-[0.1em] text-white/80">{{ cacheProgress ? "Caching tiles" : "Rendering" }}</div>
          </div>
        </AspectRatio>
      </div>
    </div>

      </div>

    <!-- Settings — a frosted bottom sheet on mobile, the right panel on desktop (one node, restyled) -->
    <Card
      class="absolute inset-x-3.5 bottom-[30px] z-20 mx-auto w-auto max-w-md gap-0 rounded-[22px] border-[var(--sheet-border)] bg-[var(--sheet-fill)] p-4 shadow-[var(--shadow-card)] backdrop-blur-xl sm:w-full lg:static lg:inset-auto lg:mx-0 lg:h-full lg:w-[360px] lg:max-w-none lg:shrink-0 lg:justify-start lg:overflow-y-auto lg:overscroll-contain lg:rounded-none lg:border-0 lg:border-l lg:border-border lg:bg-card lg:p-5 lg:shadow-none lg:backdrop-blur-none"
    >
      <div class="mb-3 hidden font-serif text-[13.5px] font-semibold text-foreground lg:block">Export settings</div>
      <!-- Unsupported -->
      <template v-if="phase === 'unsupported'">
        <div class="text-[13px] font-medium text-foreground">This browser can't export video.</div>
        <div class="mt-1 text-[12px] text-muted-foreground">Try a recent Chrome, Edge, or Safari.</div>
        <Button variant="ghost" size="sm" class="mt-3 self-start" @click="goBack">Edit again</Button>
      </template>

      <!-- Settings -->
      <template v-else-if="phase === 'settings'">
        <div class="grid grid-cols-2 gap-2">
          <div class="rounded-[8px] bg-muted/70 px-2.5 py-2.5">
            <div class="mb-[3px] text-[10px] uppercase tracking-[0.03em] text-muted-foreground">Length</div>
            <div class="font-serif text-[14.5px] font-bold text-foreground">{{ formatDuration(estimatedSec) }}</div>
          </div>
          <div class="rounded-[8px] bg-muted/70 px-2.5 py-2.5">
            <div class="mb-[3px] text-[10px] uppercase tracking-[0.03em] text-muted-foreground">Frame</div>
            <div class="font-serif text-[14.5px] font-bold text-foreground">{{ aspect.label === "Fit" ? "Fit" : aspect.label }}</div>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger class="col-span-2 rounded-[8px] bg-muted/70 px-2.5 py-2.5 text-left transition-colors hover:bg-muted">
              <div class="mb-[3px] text-[10px] uppercase tracking-[0.03em] text-muted-foreground">Mode</div>
              <div class="flex items-center gap-1 font-serif text-[14.5px] font-bold text-foreground">
                {{ mode.label }}
                <ChevronDown :size="12" class="text-muted-foreground" />
              </div>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" class="w-[200px]">
              <DropdownMenuLabel>Export Mode</DropdownMenuLabel>
              <DropdownMenuRadioGroup :model-value="modeKey" @update:model-value="(v) => (modeKey = v as 'fast' | 'perfect')">
                <DropdownMenuRadioItem v-for="m in MODES" :key="m.key" :value="m.key">{{ m.label }}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger class="rounded-[8px] bg-muted/70 px-2.5 py-2.5 text-left transition-colors hover:bg-muted">
              <div class="mb-[3px] text-[10px] uppercase tracking-[0.03em] text-muted-foreground">Quality</div>
              <div class="flex items-center gap-1 font-serif text-[14.5px] font-bold text-foreground">
                {{ quality.label }}
                <ChevronDown :size="12" class="text-muted-foreground" />
              </div>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="end">
              <DropdownMenuLabel>Quality</DropdownMenuLabel>
              <DropdownMenuRadioGroup :model-value="qualityKey" @update:model-value="(v) => (qualityKey = v as '1080' | '720')">
                <DropdownMenuRadioItem v-for="q in QUALITIES" :key="q.key" :value="q.key">{{ q.label }}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger class="rounded-[8px] bg-muted/70 px-2.5 py-2.5 text-left transition-colors hover:bg-muted">
              <div class="mb-[3px] text-[10px] uppercase tracking-[0.03em] text-muted-foreground">Frame rate</div>
              <div class="flex items-center gap-1 font-serif text-[14.5px] font-bold text-foreground">
                {{ fps }} fps
                <ChevronDown :size="12" class="text-muted-foreground" />
              </div>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="end">
              <DropdownMenuLabel>Frame rate</DropdownMenuLabel>
              <DropdownMenuRadioGroup :model-value="fpsKey" @update:model-value="(v) => (fpsKey = v as '30' | '24' | '15')">
                <DropdownMenuRadioItem v-for="f in FPS_OPTIONS" :key="f.key" :value="f.key">{{ f.label }}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <Button variant="primary" class="mt-3 w-full" @click="render">Render video</Button>
      </template>

      <!-- Rendering -->
      <template v-else-if="phase === 'rendering'">
        <!-- Pre-warm: load the flyover's tiles into cache so the render runs faster -->
        <template v-if="cacheProgress">
          <div class="h-0.5 w-full overflow-hidden rounded-full bg-foreground/15">
            <div class="h-full rounded-full bg-foreground/80 transition-[width]" :style="{ width: (cacheProgress.done / cacheProgress.total) * 100 + '%' }" />
          </div>
          <div class="mt-2.5 text-[12px] font-semibold tabular-nums text-foreground">
            Caching map tiles… {{ Math.round((cacheProgress.done / cacheProgress.total) * 100) }}%
          </div>
          <div class="mt-0.5 text-[11px] text-muted-foreground">Pre-loading imagery so the render runs faster.</div>
        </template>
        <template v-else>
          <div class="h-0.5 w-full overflow-hidden rounded-full bg-foreground/15">
            <div class="h-full rounded-full bg-foreground/80 transition-[width]" :style="{ width: (progress.done / progress.total) * 100 + '%' }" />
          </div>
          <div class="mt-2.5 flex items-baseline justify-between">
            <span class="text-[12px] font-semibold tabular-nums text-foreground">
              Frame {{ progress.done.toLocaleString() }} / {{ progress.total.toLocaleString() }} ·
              {{ Math.round((progress.done / progress.total) * 100) }}%
            </span>
            <span v-if="etaSec !== null" class="text-[11px] tabular-nums text-muted-foreground">~{{ formatDuration(etaSec) }} left</span>
          </div>
          <div class="mt-0.5 text-[11px] text-muted-foreground">Keep this tab open and visible — rendering pauses in the background.</div>
        </template>
        <Button variant="secondary" size="sm" class="mt-3 self-start" @click="cancel">Cancel</Button>
      </template>

      <!-- Done -->
      <template v-else-if="phase === 'done' && result">
        <div class="grid grid-cols-3 gap-2">
          <div class="rounded-[8px] bg-muted/70 px-2.5 py-2.5">
            <div class="mb-[3px] text-[10px] uppercase tracking-[0.03em] text-muted-foreground">Length</div>
            <div class="font-serif text-[14.5px] font-bold text-foreground">{{ formatDuration(result.sec) }}</div>
          </div>
          <div class="rounded-[8px] bg-muted/70 px-2.5 py-2.5">
            <div class="mb-[3px] text-[10px] uppercase tracking-[0.03em] text-muted-foreground">Size</div>
            <div class="font-serif text-[14.5px] font-bold text-foreground">{{ result.sizeMb }} MB</div>
          </div>
          <div class="rounded-[8px] bg-muted/70 px-2.5 py-2.5">
            <div class="mb-[3px] text-[10px] uppercase tracking-[0.03em] text-muted-foreground">Frame</div>
            <div class="font-serif text-[14.5px] font-bold text-foreground">{{ result.w }}×{{ result.h }}</div>
          </div>
        </div>
        <div class="mt-3 flex items-center gap-2">
          <Button variant="primary" class="flex-1" @click="save">Save</Button>
          <Button v-if="canShareResult" variant="secondary" @click="share">Share</Button>
          <Button variant="ghost" @click="goBack">Edit again</Button>
        </div>
      </template>

      <!-- Error -->
      <template v-else-if="phase === 'error'">
        <div class="text-[13px] font-medium text-foreground">Export failed.</div>
        <div class="mt-1 break-words text-[12px] text-muted-foreground">{{ errorMsg }}</div>
        <div class="mt-3 flex items-center gap-2">
          <Button variant="primary" size="sm" @click="phase = 'settings'">Try again</Button>
          <Button variant="ghost" size="sm" @click="goBack">Edit again</Button>
        </div>
      </template>
    </Card>
    </div>
  </div>
</template>
