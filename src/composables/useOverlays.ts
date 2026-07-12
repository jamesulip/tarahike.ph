import { ref } from "vue"
import { defaultOverlayLayout, type OverlayWidget, type WidgetKind } from "@/lib/overlayWidgets"

// Shared overlay-widget state + the frame aspect selection (lifted out of the
// editor so the Export screen renders at the same frame). Module singletons,
// same pattern as useKeyframes; persisted per project via usePersistence.

export type AspectKey = "fit" | "9:16" | "1:1" | "16:9"

export interface AspectOption {
  key: AspectKey
  label: string
  name: string
  ratio: number | null // null = Fit (the viewport's own ratio)
}

export const ASPECTS: AspectOption[] = [
  { key: "fit", label: "Fit", name: "Screen", ratio: null },
  { key: "9:16", label: "9:16", name: "Portrait", ratio: 9 / 16 },
  { key: "1:1", label: "1:1", name: "Square", ratio: 1 },
  { key: "16:9", label: "16:9", name: "Landscape", ratio: 16 / 9 },
]

/** Persisted as a stable string key — never an index (the presetIdx lesson). */
export const aspectKey = ref<AspectKey>("fit")

/** The editor frame's measured ratio — what "Fit" actually meant when the user
 * framed their shots. Persisted so the export renders that exact frame instead
 * of re-measuring its own (differently-chromed) viewport. */
export const fitRatio = ref<number | null>(null)

export const widgets = ref<OverlayWidget[]>(defaultOverlayLayout())

/** Editor-local selection (ring + resize chrome); not persisted. */
export const selectedKind = ref<WidgetKind | null>(null)

export function toggleWidget(kind: WidgetKind) {
  const w = widgets.value.find((x) => x.kind === kind)
  if (!w) return
  w.visible = !w.visible
  if (w.visible) selectedKind.value = kind
  else if (selectedKind.value === kind) selectedKind.value = null
}

/** Persistable view (usePersistence autosaves this). */
export function overlaySnapshot() {
  return {
    overlays: widgets.value.map((w) => ({ ...w, rect: { ...w.rect } })),
    aspectKey: aspectKey.value,
    fitRatio: fitRatio.value,
  }
}

/** Rebuild from a persisted project. Saved entries merge over the defaults by
 * kind — old records (undefined) get pure defaults, unknown kinds drop, and
 * widgets added in later versions appear with their defaults. */
export function hydrateOverlays(saved?: OverlayWidget[], aspect?: string, savedFitRatio?: number | null) {
  const base = defaultOverlayLayout()
  for (const s of saved ?? []) {
    const target = base.find((b) => b.kind === s.kind)
    if (target && s.rect) {
      target.visible = !!s.visible
      target.rect = { ...target.rect, ...s.rect }
    }
  }
  widgets.value = base
  aspectKey.value = ASPECTS.some((a) => a.key === aspect) ? (aspect as AspectKey) : "fit"
  fitRatio.value = typeof savedFitRatio === "number" && Number.isFinite(savedFitRatio) && savedFitRatio > 0 ? savedFitRatio : null
  selectedKind.value = null
}

export function resetOverlays() {
  widgets.value = defaultOverlayLayout()
  aspectKey.value = "fit"
  fitRatio.value = null
  selectedKind.value = null
}
