import { Button } from "@loftbox/shared/ui/button"
import { cls } from "@loftbox/shared/ui/cls"
import { Input } from "@ui-sdk/solid/input"
import { createSignal, Show } from "solid-js"

export function InlineAmount(props: {
  label: string
  value: number | null
  unset?: string
  min?: number
  integer?: boolean
  format: (value: number) => string
  onSave: (value: number) => Promise<void>
  errorLabel: string
  align?: "start" | "end"
  size?: "xs" | "sm"
}) {
  const [editing, setEditing] = createSignal(false)
  const [text, setText] = createSignal("")
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const [validation, setValidation] = createSignal<string | null>(null)
  let returnFocus = false

  const shown = () => (props.value === null ? (props.unset ?? "Not set") : props.format(props.value))

  const begin = () => {
    setText(props.value === null ? "" : String(props.value))
    setFailed(false)
    setValidation(null)
    setEditing(true)
  }

  const stop = () => {
    returnFocus = true
    setValidation(null)
    setEditing(false)
  }

  const commit = async () => {
    if (pending()) return
    const raw = text().trim()
    const parsed = Number(raw)
    const minimum = props.min ?? 0
    if (raw === "" || !Number.isFinite(parsed) || parsed < minimum || (props.integer && !Number.isSafeInteger(parsed))) {
      setValidation(`Enter ${props.integer ? "a whole number" : "a number"} of at least ${minimum}.`)
      return
    }
    if (parsed === props.value) {
      stop()
      return
    }
    setPending(true)
    try {
      await props.onSave(parsed)
      stop()
      setFailed(false)
    } catch {
      stop()
      setFailed(true)
    } finally {
      setPending(false)
    }
  }

  return (
    <span class={cls("inline-flex flex-col gap-0.5", props.align === "end" ? "items-end" : "items-start")}>
      <Show
        when={editing()}
        fallback={
          <Button
            size={props.size ?? "xs"}
            variant="ghost"
            aria-label={`${props.label}, ${shown()}`}
            disabled={pending()}
            class={cls("-mx-1.5 px-1.5 tabular-nums", props.align === "end" && "justify-end")}
            onClick={begin}
            ref={(element) => {
              if (returnFocus) {
                returnFocus = false
                element.focus()
              }
            }}
          >
            <Show when={props.value !== null} fallback={<span class="text-ink-subtle">{shown()}</span>}>
              <span class="text-ink">{shown()}</span>
            </Show>
          </Button>
        }
      >
        <Input
          aria-label={props.label}
          disabled={pending()}
          inputmode={props.integer ? "numeric" : "decimal"}
          aria-invalid={validation() !== null ? "true" : undefined}
          value={text()}
          onValueChange={(value) => { setText(value); setValidation(null) }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.isComposing) {
              event.preventDefault()
              void commit()
            }
            if (event.key === "Escape" && !pending()) {
              event.preventDefault()
              event.stopPropagation()
              stop()
            }
          }}
          ref={(element) => {
            element.focus()
            element.select()
          }}
          class={cls(
            "h-6 w-20 rounded-lg border border-line-strong bg-surface px-1.5 text-[13px] tabular-nums text-ink",
            props.align === "end" && "text-end",
          )}
        />
        <span class="flex items-center gap-1">
          <Button size="xs" variant="secondary" aria-label={`Save ${props.label}`} disabled={pending()} onClick={() => void commit()}>Save</Button>
          <Button size="xs" variant="ghost" aria-label={`Cancel ${props.label}`} disabled={pending()} onClick={stop}>Cancel</Button>
        </span>
        <Show when={validation()}>{(message) => <span role="alert" class="text-xs text-danger">{message()}</span>}</Show>
      </Show>
      <Show when={failed()}>
        <span role="alert" class="text-xs text-danger">
          {props.errorLabel}
        </span>
      </Show>
    </span>
  )
}

export function InlineText(props: {
  label: string
  value: string
  placeholder: string
  maxLength: number
  onSave: (value: string) => Promise<void>
  errorLabel: string
}) {
  const [editing, setEditing] = createSignal(false)
  const [text, setText] = createSignal("")
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  let returnFocus = false

  const begin = () => {
    setText(props.value)
    setFailed(false)
    setEditing(true)
  }

  const stop = () => {
    returnFocus = true
    setEditing(false)
  }

  const commit = async () => {
    if (pending()) return
    const next = text().trim()
    if (next === props.value) {
      stop()
      return
    }
    setPending(true)
    try {
      await props.onSave(next)
      stop()
      setFailed(false)
    } catch {
      stop()
      setFailed(true)
    } finally {
      setPending(false)
    }
  }

  return (
    <span class="inline-flex min-w-0 flex-col gap-0.5">
      <Show
        when={editing()}
        fallback={
          <Button
            size="xs"
            variant="ghost"
            aria-label={`${props.label}, ${props.value === "" ? props.placeholder : props.value}`}
            disabled={pending()}
            class="-mx-1.5 justify-start px-1.5"
            onClick={begin}
            ref={(element) => {
              if (returnFocus) {
                returnFocus = false
                element.focus()
              }
            }}
          >
            <Show when={props.value !== ""} fallback={<span class="text-ink-subtle">{props.placeholder}</span>}>
              <span class="truncate text-ink">{props.value}</span>
            </Show>
          </Button>
        }
      >
        <Input
          aria-label={props.label}
          disabled={pending()}
          value={text()}
          maxlength={props.maxLength}
          onValueChange={(value) => setText(value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.isComposing) {
              event.preventDefault()
              void commit()
            }
            if (event.key === "Escape" && !pending()) {
              event.preventDefault()
              event.stopPropagation()
              stop()
            }
          }}
          ref={(element) => {
            element.focus()
            element.select()
          }}
          class="h-6 w-40 rounded-lg border border-line-strong bg-surface px-1.5 text-[13px] text-ink"
        />
        <span class="flex items-center gap-1">
          <Button size="xs" variant="secondary" aria-label={`Save ${props.label}`} disabled={pending()} onClick={() => void commit()}>Save</Button>
          <Button size="xs" variant="ghost" aria-label={`Cancel ${props.label}`} disabled={pending()} onClick={stop}>Cancel</Button>
        </span>
      </Show>
      <Show when={failed()}>
        <span role="alert" class="text-xs text-danger">
          {props.errorLabel}
        </span>
      </Show>
    </span>
  )
}

export function InlineRemove(props: {
  label: string
  question: string
  errorLabel: string
  onRemove: () => Promise<void>
}) {
  const [confirming, setConfirming] = createSignal(false)
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal(false)

  const remove = async () => {
    if (pending()) return
    setPending(true)
    setFailed(false)
    try {
      await props.onRemove()
      setConfirming(false)
    } catch {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }

  return (
    <span class="inline-flex flex-col gap-0.5">
      <Show
        when={confirming()}
        fallback={
          <Button
            size="xs"
            variant="ghost"
            aria-label={props.label}
            onClick={() => {
              setFailed(false)
              setConfirming(true)
            }}
          >
            Remove
          </Button>
        }
      >
        <span class="inline-flex flex-wrap items-center gap-2">
          <span class="text-xs text-ink">{props.question}</span>
          <Button size="xs" variant="ghost" disabled={pending()} onClick={() => setConfirming(false)}>
            Keep
          </Button>
          <Button size="xs" variant="danger" disabled={pending()} onClick={() => void remove()}>
            Remove
          </Button>
        </span>
      </Show>
      <Show when={failed()}>
        <span role="alert" class="text-xs text-danger">
          {props.errorLabel}
        </span>
      </Show>
    </span>
  )
}
