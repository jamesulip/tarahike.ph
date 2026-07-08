<script setup lang="ts">
import type { Component } from "vue"
import { Upload } from "@lucide/vue"

withDefaults(
  defineProps<{
    title?: string
    subtitle?: string
    icon?: Component
    dragging?: boolean
  }>(),
  {
    title: "Drop a GPX file",
    subtitle: "or tap to browse your device",
    icon: () => Upload,
    dragging: false,
  },
)
</script>

<template>
  <div
    :class="[
      'cursor-pointer rounded-[18px] border-[1.5px] border-dashed px-5 py-[34px] text-center transition-colors',
      dragging ? 'border-primary bg-[var(--accent-tint)]' : 'border-border bg-transparent',
    ]"
  >
    <div class="mx-auto mb-3.5 flex size-[52px] items-center justify-center rounded-full bg-muted text-foreground">
      <component :is="icon" :size="22" />
    </div>
    <div class="font-serif text-[15px] font-bold text-foreground">{{ title }}</div>
    <div class="mt-1 text-[12px] text-muted-foreground">{{ subtitle }}</div>
  </div>
</template>
