export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export type ApiOptions = {
  readonly fetch?: FetchLike
  readonly timeoutMs?: number
}

export type RequestOptions = {
  readonly method?: string
  readonly body?: BodyInit
  readonly headers?: HeadersInit
  readonly timeoutMs?: number
  readonly maxBytes?: number
}

const DEFAULT_TIMEOUT_MS = 15_000

export class HttpError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = "HttpError"
    this.status = status
  }
}

function fetcherOf(options?: ApiOptions): FetchLike {
  const fetcher = options?.fetch
  if (fetcher) return fetcher
  return (url, init) => globalThis.fetch(url, init)
}

function parse(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown
  } catch (error) {
    void error
    return null
  }
}

function messageOf(raw: string, status: number, statusText: string): string {
  const parsed = parse(raw)
  if (typeof parsed === "object" && parsed !== null) {
    const message = Reflect.get(parsed, "error")
    if (typeof message === "string" && message.length > 0) return message
  }
  return statusText.length > 0 ? statusText : `HTTP ${status}`
}

const tooLarge = () => new HttpError(413, "That file is too large to preview.")

async function boundedText(response: Response, maxBytes: number): Promise<string> {
  const body = response.body
  if (body === null) return ""
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await body.cancel().catch(() => undefined)
    throw tooLarge()
  }
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const parts: string[] = []
  let size = 0
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      size += next.value.byteLength
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw tooLarge()
      }
      parts.push(decoder.decode(next.value, { stream: true }))
    }
    parts.push(decoder.decode())
    return parts.join("")
  } finally {
    reader.releaseLock()
  }
}

async function send(url: string, init: RequestOptions, options?: ApiOptions, allowNotModified = false): Promise<{ readonly response: Response; readonly raw: string }> {
  const fetcher = fetcherOf(options)
  const timeout = init.timeoutMs ?? options?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const response = await fetcher(url, {
    method: init.method ?? "GET",
    body: init.body,
    headers: init.headers,
    credentials: "same-origin",
    cache: "no-store",
    signal: AbortSignal.timeout(timeout),
  })
  const raw = init.maxBytes !== undefined && response.ok ? await boundedText(response, init.maxBytes) : await response.text()
  if (!response.ok && !(allowNotModified && response.status === 304)) throw new HttpError(response.status, messageOf(raw, response.status, response.statusText))
  return { response, raw }
}

export async function request(url: string, init?: RequestOptions, options?: ApiOptions): Promise<Response> {
  const { response } = await send(url, init ?? {}, options)
  return response
}

export async function requestText(url: string, init?: RequestOptions, options?: ApiOptions): Promise<string> {
  const { raw } = await send(url, init ?? {}, options)
  return raw
}

export async function requestJson<T>(url: string, init?: RequestOptions, options?: ApiOptions): Promise<T> {
  const { response, raw } = await send(url, init ?? {}, options)
  return jsonBody<T>(url, raw, response.status)
}

function jsonBody<T>(url: string, raw: string, status: number): T {
  const parsed = parse(raw)
  if (parsed === null) throw new HttpError(status, `${url} did not return JSON`)
  return parsed as T
}

export type JsonSnapshot<T> = { readonly value: T; readonly etag: string | null }

export async function revalidateJson<T>(url: string, previous?: JsonSnapshot<T>, options?: ApiOptions): Promise<JsonSnapshot<T>> {
  const headers = previous?.etag ? { "If-None-Match": previous.etag } : undefined
  const { response, raw } = await send(url, { headers }, options, headers !== undefined)
  if (response.status === 304 && previous) return previous
  return { value: jsonBody<T>(url, raw, response.status), etag: response.headers.get("etag") }
}
