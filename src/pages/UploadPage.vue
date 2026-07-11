<script setup lang="ts">
import { computed, ref } from "vue"
import { useRouter } from "vue-router"
import { ArrowRight, Image as ImageIcon, Mountain, Route, Video, X } from "@lucide/vue"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dropzone } from "@/components/ui/dropzone"
import { PresetChip } from "@/components/ui/preset-chip"
import { trackStats } from "@/lib/gpx"
import { CAMERA_PRESETS } from "@/lib/presets"
import { PRESET_ICON } from "@/lib/presetIcons"
import { addMedia, gpxError, importGpx, media, mediaUrl, removeMedia, resetRoute, track } from "@/composables/useRoute"

const router = useRouter()
const dragging = ref(false)
const gpxInput = ref<HTMLInputElement>()
const mediaInput = ref<HTMLInputElement>()

const placed = computed(() => media.value.filter((m) => m.distanceM !== null).length)

const stats = computed(() => {
  if (!track.value) return ""
  const { distanceM, ascentM } = trackStats(track.value)
  return `${(distanceM / 1000).toFixed(1)} km · +${Math.round(ascentM)} m · track loaded`
})

async function trySample() {
  const res = await fetch("/ridge_loop.gpx")
  await importGpx(new File([await res.text()], "ridge_loop.gpx"))
}
function onDrop(e: DragEvent) {
  dragging.value = false
  const f = e.dataTransfer?.files[0]
  if (f) importGpx(f)
}
function km(m: number) {
  return `at ${(m / 1000).toFixed(1)} km`
}
function goPreview() {
  router.push({ name: "preview" })
}
</script>

<template>
  <div class="flex min-h-screen w-full flex-col bg-background">
    <!-- Title -->
    <div class="shrink-0 px-5 pt-4 pb-3.5 text-center">
      <div class="font-serif text-[18px] font-bold text-foreground">New route</div>
      <div class="mt-0.5 text-[12px] text-muted-foreground">
        {{ track ? "Step 2 of 2 — add photos and videos" : "Step 1 of 2 — load a GPX file" }}
      </div>
    </div>

    <div class="mx-auto flex w-full max-w-lg flex-1 flex-col px-5 pt-1">
      <!-- Step 1: load GPX -->
      <template v-if="!track">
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
          @change="(e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) importGpx(f) }"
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

        <div class="mt-3.5 min-h-4 text-center text-[11.5px] font-semibold text-destructive">
          {{ gpxError ?? "" }}
        </div>

        <div class="mt-auto py-5">
          <div class="mb-3 text-center text-[11px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
            7 camera presets you'll get to choose
          </div>
          <div class="grid grid-cols-7 gap-1.5">
            <PresetChip v-for="p in CAMERA_PRESETS" :key="p.key" :icon="PRESET_ICON[p.key]" :label="p.name" />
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
            <div class="text-[12px] font-semibold text-foreground">{{ track.name }}</div>
            <div class="text-[11px] text-muted-foreground">{{ stats }}</div>
          </div>
          <button class="text-[11.5px] font-semibold text-primary transition-colors hover:text-primary/80 active:scale-[0.96]" @click="resetRoute">Change</button>
        </div>

        <div class="mt-4">
          <div class="mb-2 flex items-baseline justify-between">
            <div class="font-serif text-[15px] font-bold text-foreground">Photos &amp; videos</div>
            <Badge v-if="media.length" tone="muted">{{ placed }} placed</Badge>
          </div>
          <div
            class="flex cursor-pointer items-center justify-center gap-2.5 rounded-[10px] border-[1.5px] border-dashed border-border px-4 py-4 text-center text-foreground transition-all hover:bg-muted/50 active:scale-[0.99]"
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
            @change="(e) => { const el = e.target as HTMLInputElement; if (el.files) addMedia(el.files); el.value = '' }"
          >
        </div>

        <div v-if="media.length" class="mt-2.5">
          <div v-for="m in media" :key="m.id" class="group flex items-center gap-2.5 py-1.5">
            <div class="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground">
              <img v-if="m.kind === 'photo' && mediaUrl(m.id)" :src="mediaUrl(m.id)" alt="" class="size-full object-cover">
              <video v-else-if="m.kind === 'video' && mediaUrl(m.id)" :src="mediaUrl(m.id)" muted playsinline preload="metadata" class="size-full object-cover" />
              <Video v-else-if="m.kind === 'video'" :size="16" />
              <ImageIcon v-else :size="16" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="truncate text-[12px] font-semibold text-foreground">{{ m.name }}</div>
              <div class="text-[11px]" :class="m.distanceM !== null ? 'text-primary' : 'text-muted-foreground'">
                {{ m.distanceM !== null ? km(m.distanceM) : "couldn't place — set it in the editor" }}
              </div>
            </div>
            <button
              class="flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              :aria-label="`Remove ${m.name}`"
              @click="removeMedia(m.id)"
            >
              <X :size="14" />
            </button>
          </div>
        </div>

        <div class="mt-auto py-5">
          <Button variant="primary" class="w-full" @click="goPreview">
            {{ media.length ? "Continue" : "Continue without media" }}
            <ArrowRight :size="15" />
          </Button>
        </div>
      </template>
    </div>
  </div>
</template>
