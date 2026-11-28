import type { FilesApi } from "@loftbox/shared/api"
import type { MemoryFs } from "./memory-fs.ts"

export function createFakeFiles(fs: MemoryFs): FilesApi {
  const urls = new Map<string, { readonly modified: string; readonly url: string }>()
  const revoke = (path: string) => {
    const existing = urls.get(path)
    if (!existing) return
    URL.revokeObjectURL(existing.url)
    urls.delete(path)
  }
  return {
    list: async () => fs.list(),
    listDir: async (path) => fs.listDir(path),
    subscribe: (listener) => fs.subscribe(listener),
    downloadUrl(path) {
      const file = fs.get(path)
      if (!file) return ""
      const cached = urls.get(path)
      if (cached && cached.modified === file.modified) return cached.url
      if (cached) URL.revokeObjectURL(cached.url)
      const type = /\.html?$/i.test(path) ? "text/html" : /\.md$/i.test(path) ? "text/markdown" : /\.csv$/i.test(path) ? "text/csv" : "text/plain"
      const url = URL.createObjectURL(new Blob([file.content], { type }))
      urls.set(path, { modified: file.modified, url })
      return url
    },
    async read(path) {
      const file = fs.get(path)
      if (!file) throw new Error(`${path} not found`)
      return file.content
    },
    async put(path, content) {
      const text = typeof content === "string" ? content : await content.text()
      fs.put(path, text)
    },
    async remove(path) {
      revoke(path)
      fs.remove(path)
    },
  }
}
