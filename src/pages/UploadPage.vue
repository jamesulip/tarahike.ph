<script setup lang="ts">
import { computed, ref } from "vue"
import {
  ArrowRight,
  Eye,
  Film,
  Image as ImageIcon,
  Maximize,
  Mountain,
  Navigation,
  Orbit,
  Plane,
  Route,
  Video,
} from "@lucide/vue"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dropzone } from "@/components/ui/dropzone"
import { PresetChip } from "@/components/ui/preset-chip"

const PRESETS = [
  { name: "Follow", icon: Navigation },
  { name: "First Person", icon: Eye },
  { name: "Fly Along", icon: Plane },
  { name: "Orbit", icon: Orbit },
  { name: "Reveal", icon: Maximize },
  { name: "Scenic", icon: Mountain },
  { name: "Documentary", icon: Film },
]

type Media = { id: number; name: string; kind: "video" | "photo" }

const gpx = ref<string | null>(null)
const media = ref<Media[]>([])
const dragging = ref(false)
const status = ref<string | null>(null)
const gpxInput = ref<HTMLInputElement>()
const mediaInput = ref<HTMLInputElement>()
let seq = 0

const placed = computed(() => media.value.length)

function loadGpx(name: string) {
  gpx.value = name
  status.value = `Loaded ${name}`
}
function trySample() {
  loadGpx("ridge_loop.gpx")
}
function onDrop(e: DragEvent) {
  dragging.value = false
  const f = e.dataTransfer?.files[0]
  if (f) loadGpx(f.name)
}
function addFiles(files: FileList | null) {
  if (!files) return
  // ponytail: EXIF GPS read + snap-to-route resolution is a later step; list files as-is.
  for (const f of Array.from(files))
    media.value.push({ id: seq++, name: f.name, kind: f.type.startsWith("video") ? "video" : "photo" })
}
function reset() {
  gpx.value = null
  media.value = []
  status.value = null
}
</script>

<template>
  <div class="mx-auto flex min-h-screen w-full max-w-md flex-col bg-background">
    <!-- Title -->
    <div class="shrink-0 px-5 pt-4 pb-3.5 text-center">
      <div class="font-serif text-[18px] font-bold text-foreground">New route</div>
      <div class="mt-0.5 text-[12px] text-muted-foreground">
        {{ gpx ? "Step 2 of 2 — add photos and videos" : "Step 1 of 2 — load a GPX file" }}
      </div>
    </div>

    <div class="flex flex-1 flex-col px-5 pt-1">
      <!-- Step 1: load GPX -->
      <template v-if="!gpx">
        <Dropzone
          :dragging="dragging"
          @click="gpxInput?.click()"
          @dragover.prevent="dragging = true"
          @dragleave.prevent="dragging = false"
          @drop.prevent="onDrop"
        />
        <input
          ref="gpxInput"
          type="file"
          accept=".gpx"
          class="hidden"
          @change="(e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) loadGpx(f.name) }"
        >

        <div class="my-[18px] flex items-center gap-2.5 text-[11px] text-muted-foreground">
          <div class="h-px flex-1 bg-border" />
          <span>or</span>
          <div class="h-px flex-1 bg-border" />
        </div>

        <Button variant="secondary" class="w-full" @click="trySample">
          <Mountain :size="15" />
          Try sample route
        </Button>

        <div
          class="mt-3.5 min-h-4 text-center text-[11.5px]"
          :class="status ? 'font-semibold text-primary' : 'text-muted-foreground'"
        >
          {{ status && !gpx ? status : "" }}
        </div>

        <div class="mt-auto py-5">
          <div class="mb-3 text-center text-[11px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
            7 camera presets you'll get to choose
          </div>
          <div class="grid grid-cols-7 gap-1.5">
            <PresetChip v-for="p in PRESETS" :key="p.name" :icon="p.icon" :label="p.name" />
          </div>
        </div>
      </template>

      <!-- Step 2: loaded GPX + media -->
      <template v-else>
        <div class="flex items-center gap-2.5 rounded-[10px] border border-border bg-muted px-3.5 py-3">
          <div class="flex size-[34px] shrink-0 items-center justify-center rounded-full bg-background text-primary">
            <Route :size="17" />
          </div>
          <div class="min-w-0 flex-1">
            <div class="text-[12px] font-semibold text-foreground">{{ gpx }}</div>
            <div class="text-[11px] text-muted-foreground">9.4 km · +660 m · track loaded</div>
          </div>
          <button class="text-[11.5px] font-semibold text-primary" @click="reset">Change</button>
        </div>

        <div class="mt-4">
          <div class="mb-2 flex items-baseline justify-between">
            <div class="font-serif text-[15px] font-bold text-foreground">Photos &amp; videos</div>
            <Badge v-if="media.length" tone="muted">{{ placed }} placed</Badge>
          </div>
          <div
            class="flex cursor-pointer items-center justify-center gap-2.5 rounded-[10px] border-[1.5px] border-dashed border-border px-4 py-4 text-center text-foreground"
            @click="mediaInput?.click()"
          >
            <ImageIcon :size="18" />
            <div class="text-left">
              <div class="text-[12px] font-semibold">Add photos &amp; videos</div>
              <div class="text-[11px] text-muted-foreground">optional — we place them along your route</div>
            </div>
          </div>
          <input
            ref="mediaInput"
            type="file"
            accept="image/*,video/*"
            multiple
            class="hidden"
            @change="(e) => { const t = e.target as HTMLInputElement; addFiles(t.files); t.value = '' }"
          >
        </div>

        <div v-if="media.length" class="mt-2.5">
          <div v-for="m in media" :key="m.id" class="flex items-center gap-2.5 py-1.5">
            <div class="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
              <Video v-if="m.kind === 'video'" :size="16" />
              <ImageIcon v-else :size="16" />
            </div>
            <div class="min-w-0 flex-1 truncate text-[12px] font-semibold text-foreground">{{ m.name }}</div>
          </div>
        </div>

        <div class="mt-auto py-5">
          <Button variant="primary" class="w-full">
            {{ media.length ? "Continue" : "Continue without media" }}
            <ArrowRight :size="15" />
          </Button>
        </div>
      </template>
    </div>
  </div>
</template>
