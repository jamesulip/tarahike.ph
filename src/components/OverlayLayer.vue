<script setup lang="ts">
// Live data-overlay layer for the editor frame. One canvas draws every widget
// through the SAME drawOverlays() the export compositor uses (WYSIWYG by
// construction); invisible DOM proxies over each widget provide drag / resize /
// selection chrome and never render widget pixels. Mounts inside the editor's
// AspectRatio box — its bounds ARE the exported frame.
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from "vue"
import { X } from "@lucide/vue"
import { drawOverlays, pxRect, WIDGET_META, type OverlayWidget } from "@/lib/overlayWidgets"
import { telemetryForTrack } from "@/lib/telemetry"
import { selectedKind, widgets } from "@/composables/useOverlays"
import { playback, playbackRate, playEnd, routeDurationSec } from "@/composables/useKeyframes"
import { track } from "@/composables/useRoute"

const rootEl = ref<HTMLDivElement>()
const canvasEl = ref<HTMLCanvasElement>()
const frameSize = ref({ w: 0, h: 0 })
let resizeObs: ResizeObserver | undefined

const tele = computed(() => (track.value ? telemetryForTrack(track.value) : null))

const visibleWidgets = computed(() =>
  widgets.value.filter((w) => w.visible && (!WIDGET_META[w.kind].requiresTime || tele.value?.hasTime)),
)

function proxyStyle(w: OverlayWidget) {
  const { w: fw, h: fh } = frameSize.value
  if (!fw || !fh) return { display: "none" }
  const r = pxRect(w.rect, fw, fh)
  return { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` }
}

// ---- Canvas redraw — one per rAF: tick() writes playback.timeSec once per
// frame and Vue's post-flush batches every dependency into a single run.
watchEffect(
  () => {
    const canvas = canvasEl.value
    const t = tele.value
    const { w, h } = frameSize.value
    if (!canvas || !t || !w || !h) return
    const dpr = window.devicePixelRatio || 1
    const bw = Math.round(w * dpr)
    const bh = Math.round(h * dpr)
    if (canvas.width !== bw) canvas.width = bw
    if (canvas.height !== bh) canvas.height = bh
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    drawOverlays(ctx, widgets.value, w, h, {
      progress: routeDurationSec.value > 0 ? Math.min(playback.timeSec / routeDurationSec.value, 1) : 0,
      elapsedSec: playback.timeSec / playbackRate.value,
      totalSec: playEnd.value / playbackRate.value,
      tele: t,
    })
  },
  { flush: "post" },
)

// Starting playback drops the selection chrome (same convention as keyframes).
watch(
  () => playback.playing,
  (p) => {
    if (p) selectedKind.value = null
  },
)

/** Write the RENDERED (clamped) rect back into the stored one before a drag or
 * resize starts. After an aspect switch the stored origin can sit outside the
 * frame while pxRect draws it clamped — doing math from the stale origin makes
 * the widget jump (and resize limits go negative) on the first pointer move. */
function normalizeRect(w: OverlayWidget) {
  const { w: fw, h: fh } = frameSize.value
  if (!fw || !fh) return
  const s = Math.min(fw, fh)
  const r = pxRect(w.rect, fw, fh)
  w.rect = { x: r.x / fw, y: r.y / fh, w: r.w / s, h: r.h / s }
}

// ---- Drag to move / tap to select (pointer capture + 4 px threshold) --------
let drag: { widget: OverlayWidget; startX: number; startY: number; rect: { x: number; y: number }; started: boolean } | null = null
const draggingKind = ref<string | null>(null) // reactive mirror for the cursor class

function proxyPointerDown(e: PointerEvent, w: OverlayWidget) {
  normalizeRect(w)
  drag = { widget: w, startX: e.clientX, startY: e.clientY, rect: { x: w.rect.x, y: w.rect.y }, started: false }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
function proxyPointerMove(e: PointerEvent) {
  if (!drag) return
  if (!drag.started) {
    if (Math.abs(e.clientX - drag.startX) < 4 && Math.abs(e.clientY - drag.startY) < 4) return
    drag.started = true
    draggingKind.value = drag.widget.kind
    selectedKind.value = drag.widget.kind
  }
  const { w: fw, h: fh } = frameSize.value
  if (!fw || !fh) return
  const s = Math.min(fw, fh)
  const r = drag.widget.rect
  r.x = clamp(drag.rect.x + (e.clientX - drag.startX) / fw, 0, Math.max(0, 1 - (r.w * s) / fw))
  r.y = clamp(drag.rect.y + (e.clientY - drag.startY) / fh, 0, Math.max(0, 1 - (r.h * s) / fh))
}
function proxyPointerUp() {
  if (!drag) return
  if (!drag.started) selectedKind.value = selectedKind.value === drag.widget.kind ? null : drag.widget.kind
  drag = null
  draggingKind.value = null
}

// ---- Corner resize (own capture; tiles keep their aspect) -------------------
let resize: { widget: OverlayWidget; startX: number; startY: number; w: number; h: number } | null = null

function handlePointerDown(e: PointerEvent, w: OverlayWidget) {
  normalizeRect(w)
  resize = { widget: w, startX: e.clientX, startY: e.clientY, w: w.rect.w, h: w.rect.h }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
function handlePointerMove(e: PointerEvent) {
  if (!resize) return
  const { w: fw, h: fh } = frameSize.value
  if (!fw || !fh) return
  const s = Math.min(fw, fh)
  const meta = WIDGET_META[resize.widget.kind]
  const r = resize.widget.rect
  // ceilings can't drop below the minimums or clamp() would invert
  const maxW = Math.max(meta.minW, Math.min((1 - r.x) * (fw / s), fw / s))
  const maxH = Math.max(meta.minH, Math.min((1 - r.y) * (fh / s), fh / s))
  let w = clamp(resize.w + (e.clientX - resize.startX) / s, meta.minW, maxW)
  if (meta.tileAspect) {
    let h = w / meta.tileAspect
    if (h > maxH) {
      h = maxH
      w = h * meta.tileAspect
    }
    r.w = w
    r.h = h
  } else {
    r.w = w
    r.h = clamp(resize.h + (e.clientY - resize.startY) / s, meta.minH, maxH)
  }
}
function handlePointerUp() {
  resize = null
}

function hideWidget(w: OverlayWidget) {
  w.visible = false
  if (selectedKind.value === w.kind) selectedKind.value = null
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)

onMounted(() => {
  resizeObs = new ResizeObserver(() => {
    const el = rootEl.value
    if (el) frameSize.value = { w: el.clientWidth, h: el.clientHeight }
  })
  resizeObs.observe(rootEl.value!)
})

onBeforeUnmount(() => {
  resizeObs?.disconnect()
})
</script>

<template>
  <div ref="rootEl" class="pointer-events-none absolute inset-0">
    <canvas ref="canvasEl" class="absolute inset-0 size-full" />
    <!-- Interaction proxies: drag to move, tap to select, corner to resize -->
    <div
      v-for="w in visibleWidgets"
      :key="w.kind"
      class="pointer-events-auto absolute touch-none"
      :class="draggingKind === w.kind ? 'cursor-grabbing' : 'cursor-grab'"
      :style="proxyStyle(w)"
      @pointerdown.stop="proxyPointerDown($event, w)"
      @pointermove="proxyPointerMove"
      @pointerup="proxyPointerUp"
      @pointercancel="proxyPointerUp"
    >
      <template v-if="selectedKind === w.kind">
        <div class="pointer-events-none absolute -inset-px rounded-[12px] outline-2 outline-dashed outline-white/80" />
        <button
          class="absolute -right-2 -top-2 flex size-5 items-center justify-center rounded-full border border-[var(--glass-border)] bg-black/60 text-white"
          aria-label="Hide widget"
          @pointerdown.stop
          @click.stop="hideWidget(w)"
        >
          <X :size="10" />
        </button>
        <div
          class="absolute -bottom-1.5 -right-1.5 size-4 cursor-nwse-resize rounded-[4px] border border-white/80 bg-black/60 touch-none"
          aria-label="Resize widget"
          @pointerdown.stop="handlePointerDown($event, w)"
          @pointermove="handlePointerMove"
          @pointerup="handlePointerUp"
          @pointercancel="handlePointerUp"
        />
      </template>
    </div>
  </div>
</template>
