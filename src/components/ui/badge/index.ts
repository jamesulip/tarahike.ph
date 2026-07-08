import type { VariantProps } from "class-variance-authority"
import { cva } from "class-variance-authority"

export { default as Badge } from "./Badge.vue"

// Small uppercase pill label. `glass` over map imagery, `muted`/`accent` on light UI.
export const badgeVariants = cva(
  "inline-flex items-center rounded-full px-[9px] py-1 text-[10px] font-semibold uppercase leading-none tracking-[0.04em]",
  {
    variants: {
      tone: {
        glass: "bg-[var(--glass-fill)] text-[var(--on-map-dim)]",
        muted: "bg-muted text-muted-foreground",
        accent: "bg-primary text-primary-foreground",
      },
    },
    defaultVariants: { tone: "glass" },
  },
)
export type BadgeVariants = VariantProps<typeof badgeVariants>
