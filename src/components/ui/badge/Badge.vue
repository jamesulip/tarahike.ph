<script setup lang="ts">
import type { HTMLAttributes } from "vue"
import type { BadgeVariants } from "."
import { cn } from "@/lib/utils"
import { badgeVariants } from "."

const props = withDefaults(
  defineProps<{ tone?: BadgeVariants["tone"]; class?: HTMLAttributes["class"] }>(),
  { tone: "glass" },
)
</script>

<template>
  <span :class="cn(badgeVariants({ tone }), props.class)">
    <slot />
  </span>
</template>
