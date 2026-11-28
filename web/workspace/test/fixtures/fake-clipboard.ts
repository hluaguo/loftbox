import type { Clipboard } from "@loftbox/shared/ui/clipboard"

export type FakeClipboard = Clipboard & {
  readonly written: readonly string[]
  readText(): Promise<string>
  refuse(error: Error): void
}

export function createFakeClipboard(): FakeClipboard {
  const written: string[] = []
  let refusal: Error | null = null
  return {
    written,
    refuse(error) {
      refusal = error
    },
    async writeText(text) {
      if (refusal) throw refusal
      written.push(text)
    },
    async readText() {
      return written.at(-1) ?? ""
    },
  }
}
