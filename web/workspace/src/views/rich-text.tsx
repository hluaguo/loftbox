import { Dynamic } from "@solidjs/web"
import { createMemo, For, Match, Show, Switch } from "solid-js"

type Inline = { readonly kind: "text" | "strong" | "code"; readonly value: string }
type HeadingLevel = 2 | 3 | 4
type Block =
  | { readonly kind: "p"; readonly lines: readonly string[] }
  | { readonly kind: "ul"; readonly items: readonly string[] }
  | { readonly kind: "h"; readonly level: HeadingLevel; readonly text: string }

export function parseInline(source: string): Inline[] {
  const out: Inline[] = []
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g
  let last = 0
  for (const match of source.matchAll(pattern)) {
    const at = match.index ?? 0
    if (at > last) out.push({ kind: "text", value: source.slice(last, at) })
    const token = match[0]
    out.push(token.startsWith("**") ? { kind: "strong", value: token.slice(2, -2) } : { kind: "code", value: token.slice(1, -1) })
    last = at + token.length
  }
  if (last < source.length) out.push({ kind: "text", value: source.slice(last) })
  return out
}

export function parseBlocks(source: string): Block[] {
  const blocks: Block[] = []
  for (const chunk of source.split(/\n{2,}/)) {
    const lines = chunk.split("\n").filter((line) => line.trim() !== "")
    if (lines.length === 0) continue
    const heading = lines.length === 1 ? /^(#{1,3}) /.exec(lines[0] ?? "") : null
    if (lines.every((line) => /^\s*[-*] /.test(line))) blocks.push({ kind: "ul", items: lines.map((line) => line.replace(/^\s*[-*] /, "")) })
    else if (heading) blocks.push({ kind: "h", level: ((heading[1]?.length ?? 1) + 1) as HeadingLevel, text: (lines[0] ?? "").replace(/^#{1,3} /, "") })
    else blocks.push({ kind: "p", lines })
  }
  return blocks
}

function only<T extends { readonly kind: string }, K extends T["kind"]>(value: T, kind: K): Extract<T, { kind: K }> | false {
  return value.kind === kind ? (value as Extract<T, { kind: K }>) : false
}

function Inlines(props: { source: string }) {
  return (
    <For each={parseInline(props.source)} keyed={false}>
      {(part) => (
        <Switch fallback={part().value}>
          <Match when={part().kind === "strong"}>
            <strong class="font-semibold text-ink">{part().value}</strong>
          </Match>
          <Match when={part().kind === "code"}>
            <code class="rounded-md bg-chip px-1 py-0.5 font-mono text-[0.85em]">{part().value}</code>
          </Match>
        </Switch>
      )}
    </For>
  )
}

export function RichText(props: { source: string }) {
  // A blank line closes a Markdown block. While streaming, only the open
  // block can still change between a paragraph, a list, and a heading.
  let prefix = ""
  let completed: Block[] = []
  const blocks = createMemo(() => {
    const source = props.source
    if (!source.startsWith(prefix)) {
      prefix = ""
      completed = []
    }
    let tail = source.slice(prefix.length)
    const boundary = tail.lastIndexOf("\n\n")
    if (boundary >= 0) {
      completed = completed.concat(parseBlocks(tail.slice(0, boundary)))
      prefix = source.slice(0, prefix.length + boundary + 2)
      tail = tail.slice(boundary + 2)
    }
    return tail ? completed.concat(parseBlocks(tail)) : completed
  })
  return (
    <div class="flex flex-col gap-3 text-[15px]/6 text-ink">
      <For each={blocks()} keyed={false}>
        {(block) => (
          <Switch>
            <Match when={only(block(), "h")}>
              {(b) => (
                <Dynamic component={`h${b().level}`} class="pt-2 text-base font-semibold first:pt-0">
                  {b().text}
                </Dynamic>
              )}
            </Match>
            <Match when={only(block(), "ul")}>
              {(b) => (
                <ul class="flex list-disc flex-col gap-1 ps-5 marker:text-ink-subtle">
                  <For each={b().items} keyed={false}>
                    {(item) => (
                      <li>
                        <Inlines source={item()} />
                      </li>
                    )}
                  </For>
                </ul>
              )}
            </Match>
            <Match when={only(block(), "p")}>
              {(b) => (
                <p>
                  <For each={b().lines} keyed={false}>
                    {(line, i) => (
                      <>
                        <Show when={i > 0}>
                          <br />
                        </Show>
                        <Inlines source={line()} />
                      </>
                    )}
                  </For>
                </p>
              )}
            </Match>
          </Switch>
        )}
      </For>
    </div>
  )
}
