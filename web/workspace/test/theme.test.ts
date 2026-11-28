import { readFileSync } from "node:fs"
import { expect, test } from "vitest"

const css = readFileSync("test/../../shared/src/theme/theme.css", "utf8")

type Oklch = readonly [number, number, number]
type Palette = Record<string, Oklch>

const [lightSource = "", darkSource = ""] = css.split("@media (prefers-color-scheme: dark)")
const layers = ["canvas", "surface", "sunken", "raised", "chip", "hover", "pressed"] as const
const edges = ["line-strong", "line-focus"] as const

function palette(source: string): Palette {
  const found: Palette = {}
  for (const match of source.matchAll(/--color-([a-z-]+):\s*oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)/g)) {
    const [, name, l, c, h] = match
    if (!name || !l || !c || !h) continue
    found[name] = [Number(l), Number(c), Number(h)]
  }
  return found
}

function linear([l, c, h]: Oklch): readonly [number, number, number] {
  const radians = (h * Math.PI) / 180
  const a = c * Math.cos(radians)
  const b = c * Math.sin(radians)
  const long = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const medium = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const short = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short,
    -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
    -0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short,
  ]
}

function luminance(token: Oklch): number {
  const [r, g, b] = linear(token)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function token(colors: Palette, name: string): Oklch {
  const found = colors[name]
  if (!found) throw new Error(`missing token ${name}`)
  return found
}

function ratio(colors: Palette, foreground: string, background: string): number {
  const front = luminance(token(colors, foreground))
  const back = luminance(token(colors, background))
  const light = Math.max(front, back)
  const dark = Math.min(front, back)
  return (light + 0.05) / (dark + 0.05)
}

for (const mode of ["light", "dark"] as const) {
  const colors = palette(mode === "light" ? lightSource : darkSource)

  test(`every ${mode} control edge reaches 3:1 on every layer it sits on`, () => {
    for (const edge of edges) {
      for (const layer of layers) {
        expect(ratio(colors, edge, layer), `${edge} on ${layer}, ${mode}`).toBeGreaterThanOrEqual(3)
      }
    }
  })

  test(`the ${mode} structural hairline stays quieter than a control edge`, () => {
    expect(ratio(colors, "line", "surface")).toBeLessThan(2)
    expect(ratio(colors, "line-focus", "raised")).toBeGreaterThan(ratio(colors, "line-strong", "raised"))
  })
}
