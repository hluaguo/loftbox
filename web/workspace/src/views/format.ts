export function relativeTime(iso: string, now = Date.now()): string {
  const minutes = Math.round((now - Date.parse(iso)) / 60_000)
  if (minutes < 1) return "now"
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.round(hours / 24)
  if (days === 1) return "Yesterday"
  if (days < 7) return `${days}d`
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

export function isToday(iso: string, now = new Date()): boolean {
  return new Date(iso).toDateString() === now.toDateString()
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}

export function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return seconds % 60 === 0 ? `${minutes}m` : `${minutes}m ${seconds % 60}s`
  const hours = Math.floor(minutes / 60)
  return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`
}

const formats: Record<string, readonly [string, string]> = {
  md: ["MD", "Markdown"],
  txt: ["TXT", "Text"],
  csv: ["CSV", "Spreadsheet"],
  xlsx: ["XLS", "Excel"],
  docx: ["DOC", "Word"],
  pptx: ["PPT", "PowerPoint"],
  pdf: ["PDF", "PDF"],
  html: ["HTML", "Web page"],
  json: ["JSON", "Data"],
  png: ["PNG", "Image"],
  jpg: ["JPG", "Image"],
  jpeg: ["JPG", "Image"],
  svg: ["SVG", "Image"],
}

export function fileFormat(path: string): { readonly tag: string; readonly kind: string } {
  const ext = path.split(".").at(-1)?.toLowerCase() ?? ""
  const known = formats[ext]
  return known ? { tag: known[0], kind: known[1] } : { tag: ext.slice(0, 4).toUpperCase() || "FILE", kind: "File" }
}

export function fileName(path: string): string {
  return path.split("/").at(-1) ?? path
}

const shellTitles = new Set(["shell", "terminal", "bash", "sh", "zsh", "run command"])

export function toolCommand(call: { readonly kind?: string | null; readonly title?: string | null; readonly rawInput?: unknown }): string | null {
  if (typeof call.rawInput !== "object" || call.rawInput === null) return null
  const command = Reflect.get(call.rawInput, "command")
  if (typeof command !== "string" || command.trim() === "") return null
  const shell = call.kind === "execute" || shellTitles.has((call.title ?? "").trim().toLowerCase())
  return shell ? command.trim() : null
}


export function connectedTool(call: { readonly rawInput?: unknown }): { server: string; tool: string; args: Record<string, unknown> } | null {
  const raw = call.rawInput
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const server = Reflect.get(raw, "server")
  const tool = Reflect.get(raw, "tool")
  const args = Reflect.get(raw, "arguments")
  if (typeof server !== "string" || typeof tool !== "string" || typeof args !== "object" || args === null || Array.isArray(args)) return null
  return { server, tool, args: args as Record<string, unknown> }
}
