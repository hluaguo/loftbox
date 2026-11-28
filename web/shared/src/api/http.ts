export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export type ApiOptions = {
  readonly fetch?: FetchLike
  readonly timeoutMs?: number
}

export type RequestOptions = {
  readonly method?: string
  readonly body?: BodyInit
  readonly timeoutMs?: number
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

async function send(url: string, init: RequestOptions, options?: ApiOptions): Promise<{ readonly response: Response; readonly raw: string }> {
  const fetcher = fetcherOf(options)
  const timeout = init.timeoutMs ?? options?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const response = await fetcher(url, {
    method: init.method ?? "GET",
    body: init.body,
    credentials: "same-origin",
    cache: "no-store",
    signal: AbortSignal.timeout(timeout),
  })
  const raw = await response.text()
  if (!response.ok) throw new HttpError(response.status, messageOf(raw, response.status, response.statusText))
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
  const parsed = parse(raw)
  if (parsed === null) throw new HttpError(response.status, `${url} did not return JSON`)
  return parsed as T
}
