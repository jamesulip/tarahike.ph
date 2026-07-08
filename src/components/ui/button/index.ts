import type { VariantProps } from "class-variance-authority"
import { cva } from "class-variance-authority"

export { default as Button } from "./Button.vue"

export const buttonVariants = cva(
  'inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[10px] font-semibold whitespace-nowrap transition-all outline-none select-none active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40 [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-primary text-primary-foreground hover:brightness-95',
        secondary: 'bg-secondary text-secondary-foreground hover:brightness-95',
        inverse: 'bg-foreground text-background hover:brightness-125',
        ghost: 'bg-transparent text-muted-foreground hover:text-foreground',
      },
      size: {
        sm: 'h-[34px] gap-1 px-3.5 text-[12.5px]',
        md: 'h-11 px-4 text-[13.5px]',
      },
    },
    defaultVariants: {
      variant: "primary",
      size: "md",
    },
  },
)
export type ButtonVariants = VariantProps<typeof buttonVariants>
