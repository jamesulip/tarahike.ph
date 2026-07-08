<script setup lang="ts">
import type { Component } from "vue"

withDefaults(
  defineProps<{ icon: Component; label: string; active?: boolean }>(),
  { active: false },
)
</script>

<template>
  <div class="flex cursor-pointer flex-col items-center gap-1">
    <div
      :class="[
        'flex size-8 items-center justify-center rounded-full transition-colors',
        active ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground',
      ]"
    >
      <component :is="icon" :size="16" />
    </div>
    <div class="text-center text-[8px] font-semibold leading-tight text-muted-foreground">
      {{ label }}
    </div>
  </div>
</template>
