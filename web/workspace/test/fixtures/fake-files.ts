import { HttpError, type FilesApi } from "@loftbox/shared/api"
import type { MemoryFile, MemoryFs } from "./memory-fs.ts"

export function createFakeFiles(fs: MemoryFs): FilesApi {
  const urls = new Map<string, { readonly file: MemoryFile; readonly url: string }>()
  const revoke = (path: string) => {
    const existing = urls.get(path)
    if (!existing) return
    URL.revokeObjectURL(existing.url)
    urls.delete(path)
  }
  const urlOf = (path: string) => {
    const file = fs.get(path)
    if (!file) return ""
    const cached = urls.get(path)
    if (cached && cached.file === file) return cached.url
    if (cached) URL.revokeObjectURL(cached.url)
    const type = /\.html?$/i.test(path) ? "text/html" : /\.md$/i.test(path) ? "text/markdown" : /\.csv$/i.test(path) ? "text/csv" : /\.pdf$/i.test(path) ? "application/pdf" : "text/plain"
    const url = URL.createObjectURL(new Blob([file.content], { type }))
    urls.set(path, { file, url })
    return url
  }
  return {
    list: async () => fs.list(),
    listDir: async (path) => fs.listDir(path),
    subscribe: (listener) => fs.subscribe(listener),
    downloadUrl: urlOf,
    async preview(path) {
      const url = urlOf(path)
      if (!url) throw new Error(`${path} not found`)
      return url
    },
    async read(path) {
      const file = fs.get(path)
      if (!file) throw new Error(`${path} not found`)
      return file.content
    },
    async put(path, content, overwrite = false) {
      const text = typeof content === "string" ? content : await content.text()
      if (!overwrite && fs.get(path)) throw new HttpError(412, "a file with this name already exists")
      fs.put(path, text)
    },
    async remove(path) {
      revoke(path)
      fs.remove(path)
    },
  }
}
