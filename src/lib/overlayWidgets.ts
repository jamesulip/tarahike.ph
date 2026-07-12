import { formatDistanceKm, formatDuration } from "./routeAnalysis"
import { telemetryAt, type Telemetry } from "./telemetry"

// Data overlay widgets drawn onto the flyover frame. ONE canvas-2D draw path is
// shared by the live editor layer (OverlayLayer.vue) and the export compositor
// (exporter.ts) so what you frame is what the video contains — DOM only ever
// supplies drag/resize chrome, never widget pixels. Pure — no Vue.
//
// Panels use a flat glass recipe (scrim + hairline) instead of backdrop-blur:
// canvas can't sample the WebGL map behind it, and parity between editor and
// export matters more than the blur.

export type WidgetKind = "elevation" | "speed" | "altitude" | "distance" | "time" | "grade"

/** x,y = top-left as fractions of frame width/height; w,h = fractions of the
 * frame's SHORT side, so widgets keep their physical proportions across
 * 9:16 / 1:1 / 16:9 and any export resolution. */
export interface NormRect {
  x: number
  y: number
  w: number
  h: number
}

export interface OverlayWidget {
  kind: WidgetKind
  visible: boolean
  rect: NormRect
}

export interface WidgetMeta {
  label: string // Data dropdown row
  tileAspect: number | null // w/h lock for tiles; null = free resize (elevation)
  minW: number // short-side fractions
  minH: number
  requiresTime: boolean // needs GPX timestamps (speed)
}

export const WIDGET_META: Record<WidgetKind, WidgetMeta> = {
  elevation: { label: "Elevation profile", tileAspect: null, minW: 0.35, minH: 0.1, requiresTime: false },
  distance: { label: "Distance", tileAspect: 2.3, minW: 0.14, minH: 0, requiresTime: false },
  altitude: { label: "Altitude", tileAspect: 2.3, minW: 0.14, minH: 0, requiresTime: false },
  speed: { label: "Speed", tileAspect: 2.3, minW: 0.14, minH: 0, requiresTime: true },
  time: { label: "Time", tileAspect: 3.4, minW: 0.18, minH: 0, requiresTime: false },
  grade: { label: "Grade", tileAspect: 2.3, minW: 0.14, minH: 0, requiresTime: false },
}

/** All hidden by default — projects opt in via the editor's Data dropdown; the
 * rects are a sensible landing spot when a widget is first toggled on. */
export function defaultOverlayLayout(): OverlayWidget[] {
  const tile = (kind: WidgetKind, y: number, w = 0.2): OverlayWidget => ({
    kind,
    visible: false,
    rect: { x: 0.04, y, w, h: w / (WIDGET_META[kind].tileAspect ?? 1) },
  })
  return [
    { kind: "elevation", visible: false, rect: { x: 0.04, y: 0.8, w: 0.92, h: 0.14 } },
    tile("distance", 0.14),
    tile("altitude", 0.22),
    tile("speed", 0.3),
    tile("grade", 0.38),
    tile("time", 0.46, 0.26),
  ]
}

export interface PxRect {
  x: number
  y: number
  w: number
  h: number
}

/** Normalized rect → frame pixels, clamped fully inside the frame. */
export function pxRect(r: NormRect, frameW: number, frameH: number): PxRect {
  const s = Math.min(frameW, frameH)
  const w = Math.min(r.w * s, frameW)
  const h = Math.min(r.h * s, frameH)
  const x = Math.min(Math.max(r.x, 0), 1 - w / frameW) * frameW
  const y = Math.min(Math.max(r.y, 0), 1 - h / frameH) * frameH
  return { x, y, w, h }
}

export interface OverlayFrameData {
  progress: number // route distance fraction 0–1 (the marker's position)
  elapsedSec: number // VIDEO seconds (route time ÷ playbackRate)
  totalSec: number // VIDEO seconds
  tele: Telemetry
}

// Palette (style.css on-map tokens + the route terracotta).
const TERRACOTTA = "#c1552e"
const PANEL_SCRIM = "rgba(20, 24, 20, 0.32)"
const PANEL_FILL = "rgba(255, 255, 255, 0.08)"
const PANEL_BORDER = "rgba(255, 255, 255, 0.22)"
const LABEL_COLOR = "rgba(255, 255, 255, 0.75)" // --on-map-dim
const VALUE_COLOR = "#ffffff"

// Mirror style.css font stacks exactly (Work Sans/Bitter fall back to system
// faces today — canvas and DOM resolve the same stack, so parity holds).
export const FONT_SANS = "'Work Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
export const FONT_SERIF = "'Bitter', Georgia, 'Times New Roman', serif"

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

function panel(ctx: CanvasRenderingContext2D, r: PxRect, scale: number) {
  roundRectPath(ctx, r.x, r.y, r.w, r.h, 12 * scale)
  ctx.fillStyle = PANEL_SCRIM
  ctx.fill()
  ctx.fillStyle = PANEL_FILL
  ctx.fill()
  ctx.strokeStyle = PANEL_BORDER
  ctx.lineWidth = Math.max(1, scale)
  ctx.stroke()
}

/** Draw text with a fixed advance for digits so ticking values don't wobble
 * (serif fallbacks have proportional digits). */
function fixedDigitText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number) {
  const digitW = ctx.measureText("0").width
  let cx = x
  for (const ch of text) {
    if (ch >= "0" && ch <= "9") {
      ctx.fillText(ch, cx + (digitW - ctx.measureText(ch).width) / 2, y)
      cx += digitW
    } else {
      ctx.fillText(ch, cx, y)
      cx += ctx.measureText(ch).width
    }
  }
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number) {
  ctx.font = `600 ${size}px ${FONT_SANS}`
  ctx.fillStyle = LABEL_COLOR
  const canTrack = "letterSpacing" in ctx
  if (canTrack) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${size * 0.08}px`
  ctx.fillText(text.toUpperCase(), x, y)
  if (canTrack) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = "0px"
}

function drawTile(ctx: CanvasRenderingContext2D, r: PxRect, scale: number, name: string, value: string) {
  panel(ctx, r, scale)
  const padX = r.h * 0.16
  ctx.textBaseline = "alphabetic"
  ctx.textAlign = "left"
  label(ctx, name, r.x + padX, r.y + r.h * 0.36, r.h * 0.16)
  ctx.font = `700 ${r.h * 0.32}px ${FONT_SERIF}`
  ctx.fillStyle = VALUE_COLOR
  fixedDigitText(ctx, value, r.x + padX, r.y + r.h * 0.78)
}

function drawElevation(ctx: CanvasRenderingContext2D, r: PxRect, scale: number, frame: OverlayFrameData) {
  panel(ctx, r, scale)
  const { profile, eleMin, eleMax } = frame.tele
  const padX = 12 * scale
  const padTop = r.h * 0.3
  const padBottom = 10 * scale
  const gx = r.x + padX
  const gw = r.w - padX * 2
  const gy = r.y + padTop
  const gh = r.h - padTop - padBottom
  const span = Math.max(eleMax - eleMin, 10) // flat routes still get a visible line
  const px = (t: number) => gx + t * gw
  const py = (ele: number) => gy + (1 - (ele - eleMin) / span) * gh

  ctx.textBaseline = "alphabetic"
  ctx.textAlign = "left"
  label(ctx, "Elevation", r.x + padX, r.y + r.h * 0.2, Math.min(r.h * 0.13, 11 * scale))

  const area = (toT: number) => {
    ctx.beginPath()
    ctx.moveTo(px(0), py(profile[0].ele))
    for (const p of profile) {
      if (p.t > toT) break
      ctx.lineTo(px(p.t), py(p.ele))
    }
    const at = telemetryAt(frame.tele, toT)
    if (toT < 1) ctx.lineTo(px(toT), py(at.ele))
    ctx.lineTo(px(toT), gy + gh)
    ctx.lineTo(px(0), gy + gh)
    ctx.closePath()
  }

  // full profile, dim
  area(1)
  ctx.fillStyle = "rgba(255, 255, 255, 0.12)"
  ctx.fill()
  // progressed portion, terracotta
  area(frame.progress)
  ctx.fillStyle = "rgba(193, 85, 46, 0.55)"
  ctx.fill()
  // profile line on top
  ctx.beginPath()
  ctx.moveTo(px(0), py(profile[0].ele))
  for (const p of profile) ctx.lineTo(px(p.t), py(p.ele))
  ctx.strokeStyle = "rgba(255, 255, 255, 0.45)"
  ctx.lineWidth = 1.5 * scale
  ctx.stroke()
  // playhead dot
  const at = telemetryAt(frame.tele, frame.progress)
  ctx.beginPath()
  ctx.arc(px(frame.progress), py(at.ele), 4 * scale, 0, Math.PI * 2)
  ctx.fillStyle = TERRACOTTA
  ctx.fill()
  ctx.strokeStyle = "#ffffff"
  ctx.lineWidth = 2 * scale
  ctx.stroke()
}

/** THE shared draw path — the live editor layer and the export compositor both
 * call this and nothing else. frameW/frameH in ctx units (CSS px live, output
 * px in export); everything inside scales off the frame's short side. */
export function drawOverlays(
  ctx: CanvasRenderingContext2D,
  widgets: readonly OverlayWidget[],
  frameW: number,
  frameH: number,
  frame: OverlayFrameData,
): void {
  const scale = Math.min(frameW, frameH) / 390
  const at = telemetryAt(frame.tele, frame.progress)
  for (const w of widgets) {
    if (!w.visible || !(w.kind in WIDGET_META)) continue
    if (WIDGET_META[w.kind].requiresTime && !frame.tele.hasTime) continue
    const r = pxRect(w.rect, frameW, frameH)
    switch (w.kind) {
      case "elevation":
        drawElevation(ctx, r, scale, frame)
        break
      case "distance":
        drawTile(ctx, r, scale, "Distance", formatDistanceKm(at.distM / 1000))
        break
      case "altitude":
        drawTile(ctx, r, scale, "Altitude", `${Math.round(at.ele)} m`)
        break
      case "speed":
        drawTile(ctx, r, scale, "Speed", `${(at.speedKmh ?? 0).toFixed(1)} km/h`)
        break
      case "grade":
        drawTile(ctx, r, scale, "Grade", `${at.gradePct >= 0 ? "+" : ""}${Math.round(at.gradePct)}%`)
        break
      case "time":
        drawTile(ctx, r, scale, "Time", `${formatDuration(frame.elapsedSec)} / ${formatDuration(frame.totalSec)}`)
        break
    }
  }
}
