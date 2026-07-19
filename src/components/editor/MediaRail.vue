<script setup lang="ts">
// Editor media rail — the desktop (lg+) left rail. Every photo/video with its
// placement status; tapping a placed item seeks the playhead there and opens
// the media stop (the page owns that overlay, so it's the one emitted event).
// Unplaced items place at the playhead; X removes (same no-confirm behavior as
// the Upload screen). Add pushes through the existing EXIF/time alignment.
import { computed, ref } from "vue"
import { Image as ImageIcon, Plus, Video as VideoIcon, X } from "@lucide/vue"
import { addMedia, media, mediaUrl, placeMedia, removeMedia, type RouteMedia } from "@/composables/useRoute"
import { playback, routeDurationSec } from "@/composables/useKeyframes"

const emit = defineEmits<{ select: [m: RouteMedia] }>()

const photos = computed(() => media.value.filter((m) => m.kind === "photo").length)
const videos = computed(() => media.value.filter((m) => m.kind === "video").length)
const counts = computed(() => {
  const parts = []
  if (photos.value) parts.push(`${photos.value} ${photos.value === 1 ? "photo" : "photos"}`)
  if (videos.value) parts.push(`${videos.value} ${videos.value === 1 ? "video" : "videos"}`)
  return parts.join(" · ") || "No media yet"
})

const km = (m: number) => `${(m / 1000).toFixed(1)} km`

function placeAtPlayhead(m: RouteMedia) {
  const rd = routeDurationSec.value
  placeMedia(m.id, rd > 0 ? Math.min(playback.timeSec / rd, 1) : 0)
}

const fileInput = ref<HTMLInputElement>()
async function onAddFiles(e: Event) {
  const input = e.target as HTMLInputElement
  if (input.files?.length) await addMedia(input.files)
  input.value = "" // re-selecting the same file must fire change again
}
</script>

<template>
  <aside class="hidden w-[264px] shrink-0 flex-col border-r border-border bg-card lg:flex" aria-label="Media">
    <div class="flex items-center justify-between border-b border-border px-4 py-3">
      <div>
        <h3 class="font-serif text-[13.5px] font-semibold text-foreground">Media</h3>
        <div class="text-[11px] text-muted-foreground">{{ counts }}</div>
      </div>
      <button
        class="flex items-center gap-1 rounded-[9px] bg-muted px-2.5 py-1.5 text-[12px] font-semibold text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        @click="fileInput?.click()"
      >
        <Plus :size="13" />
        Add
      </button>
      <input ref="fileInput" type="file" accept="image/*,video/*" multiple class="hidden" tabindex="-1" aria-hidden="true" @change="onAddFiles">
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto p-2">
      <div v-if="!media.length" class="px-3 py-8 text-center">
        <div class="mx-auto mb-2.5 flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <ImageIcon :size="17" />
        </div>
        <div class="text-[12.5px] font-semibold text-foreground">No photos or videos</div>
        <div class="mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground">Add shots from the hike and they pause the flyover where they were taken.</div>
      </div>

      <div
        v-for="m in media"
        :key="m.id"
        class="group flex items-center gap-2.5 rounded-[10px] p-2 transition-colors"
        :class="m.progress !== null ? 'cursor-pointer hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50' : 'opacity-90'"
        :role="m.progress !== null ? 'button' : undefined"
        :tabindex="m.progress !== null ? 0 : undefined"
        :aria-label="m.progress !== null ? `Open ${m.name}` : undefined"
        @click="m.progress !== null && emit('select', m)"
        @keydown.enter="m.progress !== null && emit('select', m)"
      >
        <div class="relative size-11 shrink-0 overflow-hidden rounded-[8px] bg-gradient-to-br from-[#2e4a3a] to-[#0f231a]">
          <img v-if="m.kind === 'photo' && mediaUrl(m.id)" :src="mediaUrl(m.id)" alt="" class="size-full object-cover">
          <video
            v-else-if="m.kind === 'video' && mediaUrl(m.id)"
            :src="mediaUrl(m.id)"
            muted
            playsinline
            preload="metadata"
            class="size-full object-cover"
          />
          <div v-else class="flex size-full items-center justify-center text-white/70">
            <VideoIcon v-if="m.kind === 'video'" :size="15" />
            <ImageIcon v-else :size="15" />
          </div>
          <span v-if="m.kind === 'video'" class="absolute bottom-0.5 right-0.5 rounded-[4px] bg-black/60 p-0.5 text-white">
            <VideoIcon :size="8" />
          </span>
        </div>

        <div class="min-w-0 flex-1">
          <div class="truncate text-[12px] font-semibold text-foreground">{{ m.name }}</div>
          <div v-if="m.distanceM !== null" class="text-[11px] font-medium text-primary">at {{ km(m.distanceM) }}</div>
          <div v-else class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <span class="size-1.5 rounded-full bg-destructive" />
            couldn't place
          </div>
        </div>

        <button
          v-if="m.progress === null"
          class="shrink-0 rounded-full bg-primary/10 px-2.5 py-1 text-[11px] font-semibold text-primary transition-colors hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          title="Place this on the route at the playhead"
          @click.stop="placeAtPlayhead(m)"
        >
          Place
        </button>
        <button
          class="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground opacity-0 transition-[opacity,background-color,color] hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 group-hover:opacity-100"
          :aria-label="`Remove ${m.name}`"
          @click.stop="removeMedia(m.id)"
        >
          <X :size="13" />
        </button>
      </div>
    </div>

    <div class="border-t border-border px-4 py-2.5 text-[10.5px] leading-relaxed text-muted-foreground">
      JPG places by EXIF GPS, else capture time. Drag a dot on the timeline to move one.
    </div>
  </aside>
</template>
