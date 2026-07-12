<script setup lang="ts">
// Projects home — Screen 0. Every saved route video project as a card (static-map
// thumb, name, stats, last-saved date); tap to reopen (editor if a timeline
// exists, else preview), trash with inline confirm. "New project" starts a
// draft and heads to the upload flow.
import { onMounted, ref } from "vue"
import { useRouter } from "vue-router"
import { Mountain, Plus, Route as RouteIcon, Trash2 } from "@lucide/vue"
import { Button } from "@/components/ui/button"
import { deleteProject, openProject, projects, refreshProjects, startDraft } from "@/composables/usePersistence"
import type { StoredProject } from "@/lib/projectStore"

const router = useRouter()
const confirmId = ref<string | null>(null)

onMounted(refreshProjects)

function newProject() {
  startDraft()
  router.push({ name: "upload" })
}

async function open(p: StoredProject) {
  if (await openProject(p.id)) router.push({ name: p.timelineKey ? "editor" : "preview" })
}

async function remove(id: string) {
  confirmId.value = null
  await deleteProject(id)
}

const km = (m: number) => `${(m / 1000).toFixed(1)} km`
const when = (ts: number) => new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" })
const thumb = (s: NonNullable<StoredProject["summary"]>) =>
  `https://api.mapbox.com/styles/v1/mapbox/satellite-streets-v12/static/` +
  `${s.lon.toFixed(4)},${s.lat.toFixed(4)},11,0/112x112` +
  `?access_token=${import.meta.env.VITE_MAPBOX_TOKEN}&attribution=false&logo=false`
function hideImg(e: Event) {
  ;(e.target as HTMLElement).style.display = "none"
}
</script>

<template>
  <div class="flex min-h-screen w-full flex-col bg-background">
    <div class="mx-auto flex w-full max-w-lg flex-1 flex-col px-5">
      <!-- Header -->
      <div class="flex items-end justify-between pb-4 pt-6">
        <div>
          <div class="font-serif text-[20px] font-bold text-foreground">Projects</div>
          <div class="mt-0.5 text-[12px] text-muted-foreground">
            {{ projects.length ? `${projects.length} ${projects.length === 1 ? "route" : "routes"}` : "GPX in, flyover out" }}
          </div>
        </div>
        <Button variant="primary" size="sm" @click="newProject">
          <Plus :size="14" />
          New project
        </Button>
      </div>

      <!-- Empty state -->
      <div v-if="!projects.length" class="flex flex-1 flex-col items-center justify-center gap-3 pb-24 text-center">
        <div class="flex size-12 items-center justify-center rounded-full bg-muted text-primary">
          <Mountain :size="22" />
        </div>
        <div>
          <div class="text-[13px] font-semibold text-foreground">No projects yet</div>
          <div class="mt-0.5 text-[12px] text-muted-foreground">Load a GPX track and turn the hike into a flyover.</div>
        </div>
        <Button variant="secondary" size="sm" @click="newProject">Start your first project</Button>
      </div>

      <!-- Project list -->
      <div v-else class="flex flex-col gap-2 pb-8">
        <div
          v-for="p in projects"
          :key="p.id"
          class="flex cursor-pointer items-center gap-3 rounded-[14px] border border-border bg-card p-2.5 transition-colors hover:bg-muted/50"
          @click="open(p)"
        >
          <div class="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-[10px] bg-muted text-muted-foreground">
            <img v-if="p.summary" :src="thumb(p.summary)" alt="" class="size-full object-cover" @error="hideImg">
            <RouteIcon v-else :size="20" />
          </div>
          <div class="min-w-0 flex-1">
            <div class="truncate text-[13px] font-semibold text-foreground">{{ p.name }}</div>
            <div class="mt-0.5 text-[11px] text-muted-foreground">
              <template v-if="p.summary">{{ km(p.summary.distanceM) }} · +{{ Math.round(p.summary.ascentM) }} m · </template>{{ p.media.length }} media
            </div>
            <div class="text-[10px] text-muted-foreground/80">Updated {{ when(p.savedAt) }}</div>
          </div>
          <button
            v-if="confirmId !== p.id"
            class="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            :aria-label="`Delete ${p.name}`"
            @click.stop="confirmId = p.id"
          >
            <Trash2 :size="15" />
          </button>
          <button
            v-else
            class="shrink-0 rounded-full bg-destructive/10 px-3 py-1.5 text-[11px] font-semibold text-destructive"
            @click.stop="remove(p.id)"
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
