import type { JSX } from "@solidjs/web"
import { cls } from "./cls.tsx"

export type Tone = "neutral" | "outline" | "accent" | "success" | "warning" | "danger"
export type BadgeSize = "xs" | "sm" | "md"

const tones: Record<Tone, string> = {
  neutral: "bg-chip text-ink-muted",
  outline: "border border-line text-ink-muted",
  accent: "bg-accent-soft text-accent-ink",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
}

const sizes: Record<BadgeSize, string> = {
  xs: "gap-0.5 px-2 text-[10px] leading-[1.4]",
  sm: "gap-1 px-2 text-[11px] leading-[1.45]",
  md: "gap-1 px-2 text-xs leading-[1.5]",
}

const paddingY: Record<BadgeSize, { readonly filled: string; readonly outline: string }> = {
  xs: { filled: "py-px", outline: "py-0" },
  sm: { filled: "py-px", outline: "py-0" },
  md: { filled: "py-0.5", outline: "py-px" },
}

export function Badge(props: { tone?: Tone; size?: BadgeSize; class?: string; children: JSX.Element }) {
  const tone = () => props.tone ?? "neutral"
  const size = () => props.size ?? "sm"
  return (
    <span
      class={cls(
        "inline-flex shrink-0 items-center rounded-full font-medium select-none",
        sizes[size()],
        tone() === "outline" ? paddingY[size()].outline : paddingY[size()].filled,
        tones[tone()],
        props.class,
      )}
    >
      {props.children}
    </span>
  )
}

export function StatusDot(props: { tone: Exclude<Tone, "outline">; pulse?: boolean; class?: string }) {
  const fill: Record<Exclude<Tone, "outline">, string> = {
    neutral: "bg-ink-subtle",
    accent: "bg-accent",
    success: "bg-success",
    warning: "bg-warning",
    danger: "bg-danger",
  }
  return (
    <span
      aria-hidden="true"
      class={cls(
        "inline-block size-2 shrink-0 rounded-full",
        fill[props.tone],
        props.pulse && "animate-pulse motion-reduce:animate-none",
        props.class,
      )}
    />
  )
}
