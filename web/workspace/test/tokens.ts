import { readFileSync } from "node:fs"

export type Oklch = readonly [number, number, number]
export type Palette = Record<string, Oklch>
export type Mode = "light" | "dark"

const css = readFileSync("test/../../shared/src/theme/theme.css", "utf8")

const [lightSource = "", darkSource = ""] = css.split("@media (prefers-color-scheme: dark)")

export function palette(source: string): Palette {
  const found: Palette = {}
  for (const match of source.matchAll(/--color-([a-z-]+):\s*oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)/g)) {
    const [, name, l, c, h] = match
    if (!name || !l || !c || !h) continue
    found[name] = [Number(l), Number(c), Number(h)]
  }
  return found
}

export const palettes: Record<Mode, Palette> = { light: palette(lightSource), dark: palette(darkSource) }

export const modes: readonly Mode[] = ["light", "dark"]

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

export function luminance(token: Oklch): number {
  const [r, g, b] = linear(token)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function token(colors: Palette, name: string): Oklch {
  const found = colors[name]
  if (!found) throw new Error(`missing token ${name}`)
  return found
}

export function ratioOf(colors: Palette, foreground: string, background: string): number {
  const front = luminance(token(colors, foreground))
  const back = luminance(token(colors, background))
  const light = Math.max(front, back)
  const dark = Math.min(front, back)
  return (light + 0.05) / (dark + 0.05)
}

export function contrast(mode: Mode, foreground: string, background: string): number {
  return ratioOf(palettes[mode], foreground, background)
}

export function classList(element: Element | null | undefined): readonly string[] {
  return (element?.getAttribute("class") ?? "").split(/\s+/).filter(Boolean)
}

export function textInk(element: Element | null | undefined): string {
  const names = new Set(Object.keys(palettes.light))
  for (const name of classList(element)) {
    const match = /^text-([a-z-]+)$/.exec(name)
    if (match?.[1] && names.has(match[1])) return match[1]
  }
  throw new Error(`no text colour token on <${element?.tagName.toLowerCase() ?? "nothing"}>: ${classList(element).join(" ")}`)
}
