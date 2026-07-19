<script setup lang="ts">
// Strava activity picker — a bottom drawer listing the connected athlete's
// activities (newest first, paged). Tapping one pulls its GPS streams, builds
// GPX, and loads it as the project's route; the upload screen then advances to
// step 2 on its own because `track` becomes set.
import { watch } from "vue"
import { Activity, Bike, Footprints, Loader2, Mountain, Waves } from "@lucide/vue"
import type { Component } from "vue"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import {
  hasMoreActivities,
  importingId,
  importStravaActivity,
  loadingActivities,
  loadStravaActivities,
  stravaActivities,
  stravaAthlete,
  stravaError,
  disconnectStrava,
  type StravaActivity,
} from "@/composables/useStrava"

const open = defineModel<boolean>("open", { required: true })

// First open (or reopen after disconnect) fetches page one.
watch(open, (v) => {
  if (v && !stravaActivities.value.length) loadStravaActivities(true)
})

const SPORT_ICON: Record<string, Component> = {
  Hike: Mountain,
  TrailRun: Footprints,
  Run: Footprints,
  Walk: Footprints,
  Ride: Bike,
  MountainBikeRide: Bike,
  GravelRide: Bike,
  EBikeRide: Bike,
  Swim: Waves,
  Kayaking: Waves,
  Canoeing: Waves,
}

function icon(a: StravaActivity) {
  return SPORT_ICON[a.sportType] ?? Activity
}

function stats(a: StravaActivity) {
  const parts = [when(a), `${(a.distanceM / 1000).toFixed(1)} km`]
  if (a.ascentM > 0) parts.push(`+${Math.round(a.ascentM)} m`)
  return parts.join(" · ")
}

function when(a: StravaActivity) {
  const d = new Date(a.startDate)
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) })
}

async function pick(a: StravaActivity) {
  if (!a.hasGps || importingId.value !== null) return
  if (await importStravaActivity(a)) open.value = false
}

async function disconnect() {
  open.value = false
  await disconnectStrava()
}
</script>

<template>
  <Drawer v-model:open="open">
    <DrawerContent class="mx-auto w-full max-w-lg">
      <DrawerHeader class="flex-row items-start justify-between gap-3 text-left">
        <div>
          <DrawerTitle class="font-serif text-[16px] font-bold">Import from Strava</DrawerTitle>
          <DrawerDescription class="mt-0.5 text-[12px]">
            {{ stravaAthlete ? `Connected as ${stravaAthlete.firstname} ${stravaAthlete.lastname}` : "" }}
          </DrawerDescription>
        </div>
        <button
          class="shrink-0 pt-0.5 text-[11.5px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
          @click="disconnect"
        >
          Disconnect
        </button>
      </DrawerHeader>

      <div class="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
        <div v-if="stravaError" class="mb-2 text-center text-[11.5px] font-semibold text-destructive" aria-live="polite">
          {{ stravaError }}
        </div>

        <div v-if="loadingActivities && !stravaActivities.length" class="flex items-center justify-center gap-2 py-10 text-[12px] text-muted-foreground">
          <Loader2 :size="15" class="animate-spin" /> Loading activities…
        </div>

        <div v-else-if="!stravaActivities.length && !stravaError" class="py-10 text-center text-[12px] text-muted-foreground">
          No activities on this account yet.
        </div>

        <button
          v-for="a in stravaActivities"
          :key="a.id"
          class="group flex w-full items-center gap-2.5 rounded-[10px] px-2 py-2 text-left transition-colors enabled:hover:bg-muted disabled:opacity-45"
          :disabled="!a.hasGps || importingId !== null"
          @click="pick(a)"
        >
          <div class="flex size-[34px] shrink-0 items-center justify-center rounded-full bg-muted text-primary">
            <Loader2 v-if="importingId === a.id" :size="16" class="animate-spin" />
            <component :is="icon(a)" v-else :size="16" />
          </div>
          <div class="min-w-0 flex-1">
            <div class="truncate text-[12.5px] font-semibold text-foreground">{{ a.name }}</div>
            <div class="text-[11px] text-muted-foreground">
              {{ a.hasGps ? stats(a) : `${when(a)} · no GPS track` }}
            </div>
          </div>
        </button>

        <div v-if="stravaActivities.length && hasMoreActivities" class="mt-3">
          <Button variant="secondary" class="w-full" :disabled="loadingActivities" @click="loadStravaActivities()">
            <Loader2 v-if="loadingActivities" :size="14" class="animate-spin" />
            {{ loadingActivities ? "Loading…" : "Load more" }}
          </Button>
        </div>
      </div>
    </DrawerContent>
  </Drawer>
</template>
