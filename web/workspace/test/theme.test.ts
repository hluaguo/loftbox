import { expect, test } from "vitest"
import { modes, palettes, ratioOf } from "./tokens.ts"

const layers = ["canvas", "surface", "sunken", "raised", "chip", "hover", "pressed"] as const
const edges = ["line-strong", "line-focus"] as const

for (const mode of modes) {
  const colors = palettes[mode]

  test(`every ${mode} control edge reaches 3:1 on every layer it sits on`, () => {
    for (const edge of edges) {
      for (const layer of layers) {
        expect(ratioOf(colors, edge, layer), `${edge} on ${layer}, ${mode}`).toBeGreaterThanOrEqual(3)
      }
    }
  })

  test(`the ${mode} structural hairline stays quieter than a control edge`, () => {
    expect(ratioOf(colors, "line", "surface")).toBeLessThan(2)
    expect(ratioOf(colors, "line-focus", "raised")).toBeGreaterThan(ratioOf(colors, "line-strong", "raised"))
  })
}
