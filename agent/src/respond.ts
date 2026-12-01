import { setTimeout as delay } from "node:timers/promises";

import { createAssistantMessageEventStream, isRetryableAssistantError, type AssistantMessage, type AssistantMessageEvent, type AssistantMessageEventStream, type Api, type Model, type ProviderResponse } from "@earendil-works/pi-ai";

const maxRetries = 3;
const maxDelayMs = 60_000;
const retryableClientErrors = new Set([408, 409, 425]);

function retryable(reply: AssistantMessage, response: ProviderResponse | undefined): boolean {
  const status = response?.status ?? 0;
  if (status >= 500 || retryableClientErrors.has(status)) return true;
  if (status === 429) return response?.headers["x-loftbox-gateway-error"] === undefined && isRetryableAssistantError(reply);
  return status < 400 && isRetryableAssistantError(reply);
}

function retryAfterMs(response: ProviderResponse | undefined): number | undefined {
  const value = response?.headers["retry-after"];
  if (value === undefined) return undefined;
  const seconds = Number(value);
  const ms = Number.isNaN(seconds) ? Date.parse(value) - Date.now() : seconds * 1000;
  return Number.isNaN(ms) ? undefined : Math.max(0, ms);
}

type Request = {
  model: Model<Api>;
  open: (onResponse: (response: ProviderResponse) => void) => AssistantMessageEventStream;
  signal: AbortSignal;
  baseMs: number;
  recover?: (reply: AssistantMessage) => boolean;
};

async function forward(opts: Request, output: AssistantMessageEventStream): Promise<void> {
  let recovered = false;
  for (let attempt = 0; ; attempt++) {
    let response: ProviderResponse | undefined;
    let shown = false;
    const buffered: AssistantMessageEvent[] = [];
    const flush = () => {
      for (const event of buffered.splice(0)) output.push(event);
    };
    const stream = opts.open((r) => {
      response = r;
    });
    for await (const event of stream) {
      if (event.type === "done" || event.type === "error") continue;
      if (event.type === "text_delta" || event.type === "thinking_delta") shown = true;
      if (shown) {
        flush();
        output.push(event);
      } else {
        buffered.push(event);
      }
    }
    const reply = await stream.result();
    if (opts.signal.aborted) {
      output.end({ ...reply, stopReason: "aborted" });
      return;
    }
    if (reply.stopReason === "error" && !shown) {
      if (!recovered && opts.recover?.(reply)) {
        recovered = true;
        continue;
      }
      if (attempt < maxRetries && retryable(reply, response)) {
        const wait = retryAfterMs(response) ?? opts.baseMs * 2 ** attempt;
        if (wait <= maxDelayMs) {
          const resumed = await delay(wait, true, { signal: opts.signal }).catch(() => false);
          if (resumed) continue;
          output.end({ ...reply, stopReason: "aborted" });
          return;
        }
      }
    }
    flush();
    output.end(reply);
    return;
  }
}

export function respond(opts: Request): AssistantMessageEventStream {
  const output = createAssistantMessageEventStream();
  void forward(opts, output).catch((err: unknown) => {
    const failure: AssistantMessage = {
      role: "assistant",
      api: opts.model.api,
      provider: opts.model.provider,
      model: opts.model.id,
      content: [],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: opts.signal.aborted ? "aborted" : "error",
      errorMessage: err instanceof Error ? err.message : String(err),
      timestamp: Date.now(),
    };
    output.end(failure);
  });
  return output;
}
