import { Button as BaseButton } from "@ui-sdk/solid/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/solid/tooltip"
import type { JSX } from "@solidjs/web"
import { Show } from "solid-js"
import { cls } from "./cls.tsx"
import { Icon, type IconName } from "./icon.tsx"

export type ButtonVariant = "primary" | "secondary" | "subtle" | "ghost" | "danger"
export type ButtonSize = "xs" | "sm" | "md" | "lg"
export type ButtonShape = "rounded" | "round"

const variants: Record<ButtonVariant, string> = {
  primary: "ui-btn-primary",
  secondary: "ui-btn-secondary",
  subtle: "ui-btn-subtle",
  ghost: "ui-btn-ghost",
  danger: "ui-btn-danger",
}

const sizes: Record<ButtonSize, string> = {
  xs: "h-6 px-2 text-xs gap-1",
  sm: "h-7 px-3 text-[13px] gap-1",
  md: "h-8 px-3 text-[13px] gap-1",
  lg: "h-9 px-4 text-[13px] gap-2",
}

const iconSizes: Record<ButtonSize, string> = {
  xs: "size-6",
  sm: "size-7",
  md: "size-8",
  lg: "size-9",
}

function radius(shape: ButtonShape | undefined): string {
  return shape === "round" ? "rounded-full" : "rounded-lg"
}

const base =
  "ui-button-frame inline-flex items-center justify-center select-none whitespace-nowrap disabled:opacity-55 disabled:cursor-default aria-disabled:opacity-55 aria-disabled:cursor-default data-disabled:opacity-55 data-disabled:cursor-default data-pending:opacity-70"

export type ButtonProps = {
  variant?: ButtonVariant
  size?: ButtonSize
  shape?: ButtonShape
  icon?: IconName
  disabled?: boolean
  class?: string
  "aria-label"?: string
  ref?: (element: HTMLButtonElement) => void
  onClick?: () => unknown
  children?: JSX.Element
}

export function Button(props: ButtonProps) {
  const hasFontWeight = () => Boolean(props.class && /\bfont-/.test(props.class))
  return (
    <BaseButton
      class={cls(
        base,
        !hasFontWeight() && "font-medium",
        variants[props.variant ?? "secondary"],
        sizes[props.size ?? "md"],
        radius(props.shape),
        props.class,
      )}
      disabled={props.disabled}
      aria-label={props["aria-label"]}
      ref={props.ref}
      onClick={() => props.onClick?.()}
    >
      <Show when={props.icon}>{(name) => <Icon name={name()} />}</Show>
      {props.children}
    </BaseButton>
  )
}

export function IconButton(props: {
  icon: IconName
  label: string
  visibleLabel?: string
  variant?: ButtonVariant
  size?: ButtonSize
  shape?: ButtonShape
  disabled?: boolean
  class?: string
  ref?: (element: HTMLButtonElement) => void
  onClick?: () => unknown
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        class={cls(
          base,
          "font-medium",
          variants[props.variant ?? "ghost"],
          iconSizes[props.size ?? "md"],
        "shrink-0",
        props.visibleLabel && "@min-[500px]/header:w-auto @min-[500px]/header:gap-2 @min-[500px]/header:px-2",
          radius(props.shape),
          props.class,
        )}
        aria-disabled={props.disabled ? "true" : undefined}
        aria-label={props.label}
        ref={props.ref}
        onClick={() => {
          if (!props.disabled) props.onClick?.()
        }}
      >
        <Icon name={props.icon} />
        <Show when={props.visibleLabel}>{(label) => <span class="hidden text-[13px] @min-[500px]/header:inline">{label()}</span>}</Show>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        sideOffset={6}
        class="ui-tooltip-motion rounded-lg bg-ink px-2 py-1 text-xs leading-snug text-canvas select-none shadow-pop"
      >
        {props.label}
      </TooltipContent>
    </Tooltip>
  )
}
