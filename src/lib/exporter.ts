import type { Map as MapLibreMap } from "maplibre-gl"
import { ArrayBufferTarget, Muxer } from "mp4-muxer"
import { cameraAt, type Keyframe } from "./keyframes"
import { inFrontOfCamera } from "./mapView"
import type { RouteMedia } from "@/composables/useRoute"

// Offline MP4 renderer: walks a precomputed frame schedule, drives a dedicated
// (preserveDrawingBuffer) Mapbox map with jumpTo + idle waits, composites map +
// route dot + data overlays + media dwells onto an output canvas, and encodes
// through WebCodecs into mp4-muxer. Deterministic — no wall clock, no timers
// deciding content. Vue-free; ExportPage owns the map, DOM and state.

export interface ExportSettings {
  width: number
  height: number
  fps: number
  codec: string
  bitrate: number
}

export interface ExportInputs {
  keyframes: Keyframe[]
  playEnd: number // route-time seconds (camera + marker finish)
  playbackRate: number // route seconds per output second (videoSec compression)
  routeDurationSec: number
  media: RouteMedia[]
  getMediaUrl(id: number): Promise<string | null>
  routePointAt(progress: number): [number, number] | null
  /** Composites the data-overlay widgets; wired by ExportPage from drawOverlays(). */
  drawOverlays?: (ctx: CanvasRenderingContext2D, w: number, h: number, routeSec: number) => void
}

export type Segment =
  | { kind: "flyover"; fromSec: number; toSec: number; frames: number } // route-time span
  | { kind: "photo"; atSec: number; frames: number; bitmap: ImageBitmap }
  | { kind: "video"; atSec: number; frames: number; el: HTMLVideoElement }

export interface ExportPlan {
  segments: Segment[]
  totalFrames: number
  totalSec: number // output seconds incl. dwells
}

// ---- Capability -------------------------------------------------------------

export function webCodecsAvailable(): boolean {
  return typeof VideoEncoder !== "undefined" && typeof VideoFrame !== "undefined"
}

/** Best supported H.264 config for the output size: High → Main → Baseline,
 * level 4.0 for 1080-class frames, 3.1 for 720. Null = can't export here. */
export async function pickCodec(w: number, h: number, fps: number): Promise<{ codec: string; bitrate: number } | null> {
  if (!webCodecsAvailable()) return null
  const level = w * h > 1280 * 720 ? "28" : "1f"
  const bitrate = Math.min(16_000_000, Math.max(4_000_000, Math.round(w * h * fps * 0.15)))
  for (const codec of [`avc1.6400${level}`, `avc1.4d00${level}`, `avc1.4200${level}`]) {
    const support = await VideoEncoder.isConfigSupported({ codec, width: w, height: h, bitrate, framerate: fps }).catch(
      () => null,
    )
    if (support?.supported) return { codec, bitrate }
  }
  return null
}

// ---- Schedule ---------------------------------------------------------------

interface PreparedStop {
  routeSec: number
  dwellSec: number
  content: { kind: "photo"; bitmap: ImageBitmap } | { kind: "video"; el: HTMLVideoElement }
}

async function prepareStop(m: RouteMedia, routeSec: number, url: string): Promise<PreparedStop | null> {
  try {
    if (m.kind === "photo") {
      const blob = await (await fetch(url)).blob()
      // EXIF orientation applied explicitly; some Safaris reject the option bag.
      const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" }).catch(() => createImageBitmap(blob))
      return { routeSec, dwellSec: m.pauseSec, content: { kind: "photo", bitmap } }
    }
    const el = document.createElement("video")
    el.muted = true
    el.playsInline = true
    el.preload = "auto"
    el.src = url
    await new Promise<void>((resolve, reject) => {
      el.onloadedmetadata = () => resolve()
      el.onerror = () => reject(new Error("video failed to load"))
    })
    if (!Number.isFinite(el.duration) || el.duration <= 0) return null
    return { routeSec, dwellSec: el.duration, content: { kind: "video", el } }
  } catch {
    return null // unplayable/missing media never stalls the export — the flyover just doesn't dwell
  }
}

/** Flyover time compressed by playbackRate, interleaved with media dwells at
 * their route positions. Frame counts come from cumulative output-time
 * boundaries (round(b·fps) deltas) so rounding never drifts the timeline. */
export async function buildExportPlan(inputs: ExportInputs, fps: number, signal?: AbortSignal): Promise<ExportPlan> {
  const rate = inputs.playbackRate
  const stops: PreparedStop[] = []
  const placed = inputs.media
    .filter((m) => m.progress !== null)
    .map((m) => ({ m, routeSec: m.progress! * inputs.routeDurationSec }))
    .sort((a, b) => a.routeSec - b.routeSec)
  for (const { m, routeSec } of placed) {
    if (signal?.aborted) throw new DOMException("Export cancelled", "AbortError")
    const url = await inputs.getMediaUrl(m.id)
    if (!url) continue
    const stop = await prepareStop(m, routeSec, url)
    if (stop) stops.push(stop)
  }

  const segments: Segment[] = []
  let outSec = 0
  let framesSoFar = 0
  let prevRouteSec = 0
  const framesUpTo = (boundarySec: number) => {
    const f = Math.max(0, Math.round(boundarySec * fps) - framesSoFar)
    framesSoFar += f
    return f
  }

  for (const stop of stops) {
    if (stop.routeSec > prevRouteSec) {
      outSec += (stop.routeSec - prevRouteSec) / rate
      const frames = framesUpTo(outSec)
      if (frames > 0) segments.push({ kind: "flyover", fromSec: prevRouteSec, toSec: stop.routeSec, frames })
      prevRouteSec = stop.routeSec
    }
    outSec += stop.dwellSec
    const frames = framesUpTo(outSec)
    if (frames > 0)
      segments.push(
        stop.content.kind === "photo"
          ? { kind: "photo", atSec: stop.routeSec, frames, bitmap: stop.content.bitmap }
          : { kind: "video", atSec: stop.routeSec, frames, el: stop.content.el },
      )
  }
  if (inputs.playEnd > prevRouteSec) {
    outSec += (inputs.playEnd - prevRouteSec) / rate
    const frames = framesUpTo(outSec)
    if (frames > 0) segments.push({ kind: "flyover", fromSec: prevRouteSec, toSec: inputs.playEnd, frames })
  }

  return { segments, totalFrames: framesSoFar, totalSec: outSec }
}

/** Output length (sec) without loading any media — for the settings card.
 * Video dwells are unknown before their blobs load; estimated at 8 s each. */
export function estimateTotalSec(inputs: Pick<ExportInputs, "media" | "playEnd" | "playbackRate">): number {
  const dwells = inputs.media
    .filter((m) => m.progress !== null)
    .reduce((sum, m) => sum + (m.kind === "photo" ? m.pauseSec : 8), 0)
  return inputs.playEnd / inputs.playbackRate + dwells
}

// ---- Render loop ------------------------------------------------------------

function mapSettled(map: MapLibreMap, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      map.off("idle", done)
      signal?.removeEventListener("abort", done)
      resolve()
    }
    // A stalled tile source must degrade one frame, never hang the export; a
    // cancel must not sit out the timeout (the caller throws right after).
    const timer = setTimeout(done, timeoutMs)
    map.once("idle", done)
    signal?.addEventListener("abort", done, { once: true })
  })
}

/** Mapbox renders on rAF, which browsers pause in hidden tabs — capturing
 * there would bake stale frames into the video. Hold until visible again. */
function whenVisible(signal: AbortSignal): Promise<void> {
  if (typeof document === "undefined" || !document.hidden) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      if (document.hidden && !signal.aborted) return
      document.removeEventListener("visibilitychange", done)
      signal.removeEventListener("abort", done)
      resolve()
    }
    document.addEventListener("visibilitychange", done)
    signal.addEventListener("abort", done, { once: true })
  })
}

function waitDequeue(encoder: VideoEncoder): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 100) // poll fallback — Safari's dequeue event is unreliable
    encoder.addEventListener(
      "dequeue",
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })
}

async function seekVideo(el: HTMLVideoElement, sec: number): Promise<void> {
  const target = Math.min(sec, Math.max(0, el.duration - 0.001))
  if (Math.abs(el.currentTime - target) < 1 / 240) return // setting the same time never fires `seeked`
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      el.removeEventListener("seeked", done)
      resolve()
    }
    const timer = setTimeout(done, 1000)
    el.addEventListener("seeked", done, { once: true })
    el.currentTime = target
  })
  // Where supported, wait for the seeked frame to actually be presentable.
  if ("requestVideoFrameCallback" in el) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 100)
      ;(el as HTMLVideoElement & { requestVideoFrameCallback(cb: () => void): void }).requestVideoFrameCallback(() => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.arcTo(x + w, y, x + w, y + h, rr)
  ctx.arcTo(x + w, y + h, x, y + h, rr)
  ctx.arcTo(x, y + h, x, y, rr)
  ctx.arcTo(x, y, x + w, y, rr)
  ctx.closePath()
}

/** The DOM route marker isn't in the GL canvas — redraw it (orange-500 dot,
 * white ring) at the projected route position. */
function drawRouteDot(ctx: CanvasRenderingContext2D, map: MapLibreMap, inputs: ExportInputs, routeSec: number, W: number, H: number) {
  const pos = inputs.routePointAt(Math.min(routeSec / inputs.routeDurationSec, 1))
  if (!pos) return
  // A free-framed keyframe can point the camera away from the marker; points
  // behind the tilted camera still "project" — to mirrored, nonsense screen
  // positions. Skip the dot rather than stamp it somewhere off the trail.
  if (!inFrontOfCamera(map, pos)) return
  const p = map.project(pos)
  const cw = map.getContainer().clientWidth
  const k = cw > 0 ? W / cw : 1 // 1 under the DPR override; defensive otherwise
  const scale = Math.min(W, H) / 390
  ctx.save()
  ctx.shadowColor = "rgba(0,0,0,0.35)"
  ctx.shadowBlur = 4 * scale
  ctx.beginPath()
  ctx.arc(p.x * k, p.y * k, 7 * scale, 0, Math.PI * 2)
  ctx.fillStyle = "#f97316"
  ctx.fill()
  ctx.shadowBlur = 0
  ctx.strokeStyle = "#ffffff"
  ctx.lineWidth = 2 * scale
  ctx.stroke()
  ctx.restore()
}

/** Draw the media thumbnails as DOM-style map markers at their route positions. */
function drawMediaMarkers(ctx: CanvasRenderingContext2D, map: MapLibreMap, inputs: ExportInputs, plan: ExportPlan, W: number, H: number) {
  const cw = map.getContainer().clientWidth
  const k = cw > 0 ? W / cw : 1
  const scale = Math.min(W, H) / 390
  const chipSize = 48 * scale
  const r = 10 * scale
  const tailSize = 12 * scale
  const tailDiag = tailSize * Math.SQRT2
  const tailOffset = 7 * scale

  ctx.save()
  for (const seg of plan.segments) {
    if (seg.kind === "flyover") continue
    
    const progress = inputs.routeDurationSec > 0 ? seg.atSec / inputs.routeDurationSec : 0
    const pos = inputs.routePointAt(Math.min(progress, 1))
    if (!pos) continue
    // Points behind the tilted camera still "project" — to mirrored, nonsense
    // screen positions. Also skip markers far outside the frame (nothing to draw).
    if (!inFrontOfCamera(map, pos)) continue
    const p = map.project(pos)

    const mx = p.x * k
    const my = p.y * k
    if (mx < -chipSize || mx > W + chipSize || my < -chipSize || my > H + chipSize * 2) continue
    
    const chipY = my - chipSize + tailOffset - tailDiag
    const chipX = mx - chipSize / 2
    const tailCenterY = chipY + chipSize - tailOffset + tailDiag / 2

    // Shadow
    ctx.shadowColor = "rgba(0,0,0,0.15)"
    ctx.shadowBlur = 6 * scale
    ctx.shadowOffsetY = 2 * scale
    
    // Tail
    ctx.save()
    ctx.translate(mx, tailCenterY)
    ctx.rotate(Math.PI / 4)
    ctx.fillStyle = "#ffffff"
    ctx.fillRect(-tailSize / 2, -tailSize / 2, tailSize, tailSize)
    ctx.restore()

    // Chip bg (for shadow)
    ctx.fillStyle = "#ffffff"
    roundRectPath(ctx, chipX, chipY, chipSize, chipSize, r)
    ctx.fill()
    
    ctx.shadowColor = "transparent"
    
    // Clip and draw image
    ctx.save()
    roundRectPath(ctx, chipX, chipY, chipSize, chipSize, r)
    ctx.clip()
    
    let srcW = 0, srcH = 0
    let src: CanvasImageSource | null = null
    if (seg.kind === "photo") {
      src = seg.bitmap
      srcW = seg.bitmap.width
      srcH = seg.bitmap.height
    } else {
      src = seg.el
      srcW = seg.el.videoWidth
      srcH = seg.el.videoHeight
    }
    
    if (src && srcW > 0 && srcH > 0) {
      const fit = Math.max(chipSize / srcW, chipSize / srcH)
      const dw = srcW * fit
      const dh = srcH * fit
      const dx = chipX + (chipSize - dw) / 2
      const dy = chipY + (chipSize - dh) / 2
      ctx.drawImage(src, dx, dy, dw, dh)
    }
    ctx.restore()
    
    // Border
    ctx.lineWidth = 2 * scale
    ctx.strokeStyle = "#ffffff"
    ctx.stroke()
  }
  ctx.restore()
}

/** Media stop framing: dim the map, draw the shot object-contain centered with
 * rounded corners; `alpha` drives the editor-matching fade in/out. */
function drawMediaFrame(
  ctx: CanvasRenderingContext2D,
  src: CanvasImageSource,
  srcW: number,
  srcH: number,
  W: number,
  H: number,
  alpha: number,
) {
  if (srcW <= 0 || srcH <= 0 || alpha <= 0) return
  const scale = Math.min(W, H) / 390
  const margin = 0.05 * Math.min(W, H)
  const fit = Math.min((W - margin * 2) / srcW, (H - margin * 2) / srcH)
  const dw = srcW * fit
  const dh = srcH * fit
  const dx = (W - dw) / 2
  const dy = (H - dh) / 2
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.fillStyle = "rgba(0, 0, 0, 0.8)"
  ctx.fillRect(0, 0, W, H)
  roundRectPath(ctx, dx, dy, dw, dh, 14 * scale)
  ctx.clip()
  ctx.drawImage(src, dx, dy, dw, dh)
  ctx.restore()
}

/** Pre-load every tile the encode loop will touch so rendering doesn't stall on
 * the network (and so Fast mode's single-frame capture isn't soft): fly the whole
 * camera path once at a coarse stride, await idle, discard output. Warms both
 * MapLibre's in-memory tile cache and the browser HTTP cache. Adjacent samples
 * overlap heavily (a tile footprint dwarfs the camera step), so ~200 samples
 * cover the route regardless of frame count. */
async function prewarmTiles(
  map: MapLibreMap,
  plan: ExportPlan,
  inputs: ExportInputs,
  signal: AbortSignal,
  onProgress?: (done: number, total: number) => void,
): Promise<void> {
  const stride = Math.max(1, Math.ceil(plan.totalFrames / 200))
  const times: number[] = []
  for (const seg of plan.segments) {
    if (seg.kind === "flyover") {
      for (let f = 0; f < seg.frames; f += stride) times.push(seg.fromSec + ((seg.toSec - seg.fromSec) * f) / seg.frames)
    } else {
      times.push(seg.atSec) // the dwell's framed view
    }
  }
  for (let i = 0; i < times.length; i++) {
    if (signal.aborted) throw new DOMException("Export cancelled", "AbortError")
    const cam = cameraAt(inputs.keyframes, times[i])
    if (cam) {
      map.jumpTo({ center: [cam.lng, cam.lat], zoom: cam.zoom, bearing: cam.bearing, pitch: cam.pitch })
      await mapSettled(map, 8_000, signal) // idle = tiles for this view are in; timeout keeps a stalled tile from hanging
    }
    onProgress?.(i + 1, times.length)
  }
}

export async function renderExport(opts: {
  map: MapLibreMap
  plan: ExportPlan
  settings: ExportSettings
  inputs: ExportInputs
  signal: AbortSignal
  fastMode?: boolean
  onFrame?: (canvas: HTMLCanvasElement) => void
  onProgress?: (done: number, total: number) => void
  onPrewarm?: (done: number, total: number) => void
}): Promise<Blob> {
  const { map, plan, settings, inputs, signal } = opts
  const { width: W, height: H, fps } = settings
  if (plan.totalFrames <= 0) throw new Error("Nothing to render.")

  const out = document.createElement("canvas")
  out.width = W
  out.height = H
  const ctx = out.getContext("2d", { alpha: false })!

  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: "avc", width: W, height: H },
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
  })
  let encoderError: unknown = null
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => {
      encoderError = e
    },
  })
  encoder.configure({
    codec: settings.codec,
    width: W,
    height: H,
    bitrate: settings.bitrate,
    framerate: fps,
    latencyMode: "quality",
  })

  let frameIndex = 0
  let firstMapFrame = true

  const checkAborted = () => {
    if (encoderError) throw encoderError
    if (signal.aborted) throw new DOMException("Export cancelled", "AbortError")
  }

  const submit = async () => {
    checkAborted()
    while (encoder.encodeQueueSize > 8) await waitDequeue(encoder) // backpressure: don't outrun the encoder
    const frame = new VideoFrame(out, {
      timestamp: Math.round((frameIndex * 1e6) / fps),
      duration: Math.round(1e6 / fps),
    })
    encoder.encode(frame, { keyFrame: frameIndex % (fps * 2) === 0 })
    frame.close()
    frameIndex++
    opts.onProgress?.(frameIndex, plan.totalFrames)
    opts.onFrame?.(out)
  }

  const settleAt = async (routeSec: number) => {
    await whenVisible(signal) // hidden tabs pause Mapbox's rAF — don't capture stale frames
    checkAborted()
    const cam = cameraAt(inputs.keyframes, routeSec)
    if (cam) map.jumpTo({ center: [cam.lng, cam.lat], zoom: cam.zoom, bearing: cam.bearing, pitch: cam.pitch })
    // No camera (Manual with an empty timeline) → jumpTo never runs, the map
    // stays dormant and 'idle' never re-fires — settle once, then skip the
    // wait or every remaining frame burns the full timeout.
    if (cam || firstMapFrame) {
      // Always wait for this view's tiles to finish before capturing — pre-warm
      // makes 'idle' fire almost immediately, so this stays fast while never
      // baking a half-loaded (blurry over-zoomed) tile into a frame. Fast mode
      // just uses a shorter ceiling before giving up on a genuinely stalled tile.
      await mapSettled(map, firstMapFrame ? 15_000 : opts.fastMode ? 1_500 : 3_000, signal)
    }
    firstMapFrame = false
  }

  try {
    // Warm the tile caches before encoding so the frame loop reads from cache
    // instead of the network — the whole render runs faster and stays sharp.
    await prewarmTiles(map, plan, inputs, signal, opts.onPrewarm)

    for (const seg of plan.segments) {
      if (seg.kind === "flyover") {
        for (let f = 0; f < seg.frames; f++) {
          checkAborted()
          const routeSec = seg.fromSec + ((seg.toSec - seg.fromSec) * f) / seg.frames
          await settleAt(routeSec)
          ctx.drawImage(map.getCanvas(), 0, 0, W, H)
          drawMediaMarkers(ctx, map, inputs, plan, W, H)
          drawRouteDot(ctx, map, inputs, routeSec, W, H)
          inputs.drawOverlays?.(ctx, W, H, routeSec)
          await submit()
        }
      } else {
        // Dwell: freeze the settled map once, then composite media over it.
        await settleAt(seg.atSec)
        const mapBg = await createImageBitmap(map.getCanvas())
        const fadeFrames = Math.max(1, Math.round(0.3 * fps))
        try {
          for (let f = 0; f < seg.frames; f++) {
            checkAborted()
            const alpha = Math.min(1, (f + 1) / fadeFrames, (seg.frames - f) / fadeFrames)
            ctx.drawImage(mapBg, 0, 0, W, H)
            drawMediaMarkers(ctx, map, inputs, plan, W, H)
            drawRouteDot(ctx, map, inputs, seg.atSec, W, H)
            inputs.drawOverlays?.(ctx, W, H, seg.atSec)
            if (seg.kind === "photo") {
              drawMediaFrame(ctx, seg.bitmap, seg.bitmap.width, seg.bitmap.height, W, H, alpha)
            } else {
              await seekVideo(seg.el, f / fps)
              drawMediaFrame(ctx, seg.el, seg.el.videoWidth, seg.el.videoHeight, W, H, alpha)
            }
            await submit()
          }
        } finally {
          mapBg.close()
        }
      }
    }

    await encoder.flush()
    muxer.finalize()
    return new Blob([muxer.target.buffer], { type: "video/mp4" })
  } finally {
    if (encoder.state !== "closed") encoder.close()
    for (const seg of plan.segments) {
      if (seg.kind === "photo") seg.bitmap.close()
      else if (seg.kind === "video") seg.el.removeAttribute("src")
    }
  }
}
