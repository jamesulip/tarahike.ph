<script setup lang="ts">
// Editor inspector — the desktop (lg+) right rail. Frame aspect, map style,
// data overlays, playback settings, and the selected keyframe's capture-only
// edits. Binds the same module-level composables as the mobile dock controls,
// so both stay in sync with zero props.
import { computed, ref } from "vue"
import { Check, Crop, Diamond, Layers, Map as MapIcon, Timer } from "@lucide/vue"
import { Button } from "@/components/ui/button"
import { Slider } from "@/components/ui/slider"
import { BASEMAPS, type BasemapKey } from "@/lib/basemap"
import { CAMERA_PRESETS, MANUAL_PRESET } from "@/lib/presets"
import { WIDGET_META, type WidgetKind } from "@/lib/overlayWidgets"
import { fmtTime, parseDuration } from "@/lib/timeFormat"
import { telemetryForTrack } from "@/lib/telemetry"
import {
  beginKeyframeDrag,
  density,
  keyframes,
  moveKeyframe,
  playback,
  playbackRate,
  playEnd,
  regenerate,
  removeKeyframe,
  selectedKfId,
  timelineSec,
  updateKeyframe,
  videoSec,
} from "@/composables/useKeyframes"
import { basemapKey, media, presetIdx, track } from "@/composables/useRoute"
import { ASPECTS, aspectKey, toggleWidget, widgets, type AspectKey } from "@/composables/useOverlays"

const gpxTrack = track.value! // guaranteed by the router guard
const preset = computed(() => CAMERA_PRESETS[presetIdx.value] ?? MANUAL_PRESET)
const hasTime = telemetryForTrack(gpxTrack).hasTime // speed widget needs GPX timestamps

const displayTime = (sec: number) => fmtTime(sec / playbackRate.value)

// Same rule as the mobile toolbar hint: photos hold pauseSec, videos ~8 s.
const mediaDwellSec = computed(() =>
  media.value.filter((m) => m.progress !== null).reduce((sum, m) => sum + (m.kind === "photo" ? m.pauseSec : 8), 0),
)

// ---- Video duration (m:ss ↔ videoSec; empty = real time) --------------------
const durationEditing = ref(false)
const durationInput = ref("")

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
  if (sec) videoSec.value = Math.min(sec, 3600)
}

// ---- Selected keyframe (capture-only: retime / update-from-map / remove) ----
const selectedKf = computed(() => keyframes.value.find((k) => k.id === selectedKfId.value))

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
  if (!kf || sec === null) return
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
</script>

<template>
  <aside class="hidden w-[300px] shrink-0 overflow-y-auto overscroll-contain border-l border-border bg-card lg:block" aria-label="Editor settings">
    <!-- Frame aspect -->
    <section class="border-b border-border px-4 py-4">
      <h3 class="mb-3 flex items-center gap-2 font-serif text-[13.5px] font-semibold text-foreground">
        <Crop :size="14" class="text-muted-foreground" />
        Frame
      </h3>
      <div class="flex gap-1 rounded-[9px] bg-muted p-[3px]" role="radiogroup" aria-label="Frame aspect ratio">
        <button
          v-for="a in ASPECTS"
          :key="a.key"
          role="radio"
          :aria-checked="aspectKey === a.key"
          :title="a.name"
          class="flex-1 rounded-[7px] py-1.5 text-[12px] font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          :class="aspectKey === a.key ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'"
          @click="aspectKey = a.key as AspectKey"
        >
          {{ a.label }}
        </button>
      </div>
    </section>

    <!-- Map style -->
    <section class="border-b border-border px-4 py-4">
      <h3 class="mb-3 flex items-center gap-2 font-serif text-[13.5px] font-semibold text-foreground">
        <MapIcon :size="14" class="text-muted-foreground" />
        Map style
      </h3>
      <div class="flex flex-col gap-0.5" role="radiogroup" aria-label="Map style">
        <button
          v-for="b in BASEMAPS"
          :key="b.key"
          role="radio"
          :aria-checked="basemapKey === b.key"
          class="flex items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          :class="basemapKey === b.key ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'"
          @click="basemapKey = b.key as BasemapKey"
        >
          <span class="flex size-4 items-center justify-center">
            <Check v-if="basemapKey === b.key" :size="13" class="text-primary" />
          </span>
          {{ b.name }}
        </button>
      </div>
    </section>

    <!-- Data overlays -->
    <section class="border-b border-border px-4 py-4">
      <h3 class="mb-3 flex items-center gap-2 font-serif text-[13.5px] font-semibold text-foreground">
        <Layers :size="14" class="text-muted-foreground" />
        Data on video
      </h3>
      <div class="flex flex-col gap-0.5">
        <button
          v-for="w in widgets"
          :key="w.kind"
          role="checkbox"
          :aria-checked="w.visible"
          :disabled="WIDGET_META[w.kind].requiresTime && !hasTime"
          class="flex items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[12.5px] font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:pointer-events-none disabled:opacity-45"
          :class="w.visible && 'text-foreground'"
          @click="toggleWidget(w.kind as WidgetKind)"
        >
          <span
            class="flex size-4 items-center justify-center rounded-[4px] border transition-colors"
            :class="w.visible ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card'"
          >
            <Check v-if="w.visible" :size="11" />
          </span>
          {{ WIDGET_META[w.kind].label }}
          <span v-if="WIDGET_META[w.kind].requiresTime && !hasTime" class="ml-auto text-[10.5px]">no timestamps</span>
        </button>
      </div>
    </section>

    <!-- Playback -->
    <section class="border-b border-border px-4 py-4">
      <h3 class="mb-3 flex items-center gap-2 font-serif text-[13.5px] font-semibold text-foreground">
        <Timer :size="14" class="text-muted-foreground" />
        Playback
      </h3>
      <div class="flex items-center justify-between gap-2">
        <label for="insp-duration" class="text-[12px] font-medium text-muted-foreground">Video length</label>
        <input
          id="insp-duration"
          :value="durationEditing ? durationInput : videoSec ? fmtTime(videoSec) : ''"
          type="text"
          inputmode="numeric"
          autocomplete="off"
          spellcheck="false"
          :placeholder="fmtTime(playEnd)"
          :title="videoSec ? `Video runs ${fmtTime(videoSec)}` : 'Video runs the route in real time — type m:ss to compress it'"
          class="h-[30px] w-16 rounded-[9px] bg-muted px-2 text-center text-[12px] font-semibold tabular-nums text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:ring-2 focus:ring-primary/40"
          @input="durationInput = ($event.target as HTMLInputElement).value"
          @focus="startDurationEdit"
          @blur="commitDuration"
          @keydown.enter="($event.target as HTMLInputElement).blur()"
        >
      </div>
      <p v-if="mediaDwellSec > 0" class="mt-1.5 text-right text-[11px] text-muted-foreground">
        + {{ fmtTime(mediaDwellSec) }} media = <span class="font-semibold text-foreground">{{ fmtTime((videoSec || playEnd) + mediaDwellSec) }} total</span>
      </p>
      <div v-if="preset.key !== 'manual'" class="mt-3">
        <div class="mb-1.5 flex items-center justify-between text-[11px] text-muted-foreground">
          <span>calm</span>
          <span class="font-medium">Camera detail</span>
          <span>detail</span>
        </div>
        <Slider
          :model-value="[density]"
          :min="0.1"
          :max="1.5"
          :step="0.25"
          aria-label="Keyframe density"
          @update:model-value="(v) => (density = v?.[0] ?? density)"
          @value-commit="regenerate(preset.key)"
        />
      </div>
    </section>

    <!-- Selected keyframe (capture-only) -->
    <section class="px-4 py-4">
      <h3 class="mb-3 flex items-center gap-2 font-serif text-[13.5px] font-semibold text-foreground">
        <Diamond :size="13" class="text-muted-foreground" />
        Selected keyframe
      </h3>
      <template v-if="selectedKf">
        <div class="flex items-center justify-between gap-2">
          <label for="insp-kf-time" class="text-[12px] font-medium text-muted-foreground">Time</label>
          <input
            id="insp-kf-time"
            :value="kfTimeEditing ? kfTimeInput : displayTime(selectedKf.t)"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            spellcheck="false"
            title="Type m:ss to move this keyframe"
            class="h-[30px] w-16 rounded-[9px] bg-muted px-2 text-center text-[12px] font-semibold tabular-nums text-foreground outline-none transition-colors focus:ring-2 focus:ring-primary/40"
            @input="kfTimeInput = ($event.target as HTMLInputElement).value"
            @focus="startKfTimeEdit"
            @blur="commitKfTime"
            @keydown.enter="($event.target as HTMLInputElement).blur()"
          >
        </div>
        <div class="mt-3 flex flex-col gap-1.5">
          <Button variant="secondary" size="sm" class="w-full" title="Replace this shot with the current map view" @click="updateSelected">
            Update from map view
          </Button>
          <div class="flex gap-1.5">
            <Button variant="ghost" size="sm" class="flex-1" @click="selectedKfId = null">Deselect</Button>
            <Button variant="ghost" size="sm" class="flex-1 text-destructive hover:text-destructive" @click="removeSelected">Remove</Button>
          </div>
        </div>
      </template>
      <p v-else class="text-[12px] leading-relaxed text-muted-foreground">
        Select a diamond on the timeline to retime it, or frame the map and add a new keyframe.
      </p>
    </section>
  </aside>
</template>
