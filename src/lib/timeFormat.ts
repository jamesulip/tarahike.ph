// m:ss time helpers shared by the editor page and its desktop panels.

/** Seconds → "m:ss" (rounded, floored at 0). */
export function fmtTime(sec: number) {
  const s = Math.max(0, Math.round(sec))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
}

/** "m:ss" or plain seconds → whole seconds (≥ 0), null when unparseable. */
export function parseDuration(text: string): number | null {
  const m = text.match(/^(\d+):([0-5]?\d)$/)
  const sec = m ? Number(m[1]) * 60 + Number(m[2]) : Number(text)
  return Number.isFinite(sec) && sec >= 0 ? Math.round(sec) : null
}
