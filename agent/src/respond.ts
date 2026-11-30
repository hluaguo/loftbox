import { setTimeout as delay } from "node:timers/promises";

import { isRetryableAssistantError, type AssistantMessage, type AssistantMessageEventStream, type ProviderResponse } from "@earendil-works/pi-ai";

export type Deltas = { text: (delta: string) => void; thinking: (delta: string) => void };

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

export async function respond(opts: {
  open: (onResponse: (response: ProviderResponse) => void) => AssistantMessageEventStream;
  signal: AbortSignal;
  baseMs: number;
  deltas?: Deltas;
}): Promise<AssistantMessage> {
  for (let attempt = 0; ; attempt++) {
    let response: ProviderResponse | undefined;
    let shown = false;
    const stream = opts.open((r) => {
      response = r;
    });
    for await (const event of stream) {
      if (event.type !== "text_delta" && event.type !== "thinking_delta") continue;
      shown = true;
      if (event.type === "text_delta") opts.deltas?.text(event.delta);
      else opts.deltas?.thinking(event.delta);
    }
    const reply = await stream.result();
    if (reply.stopReason !== "error" || shown || attempt >= maxRetries || !retryable(reply, response)) return reply;
    const wait = retryAfterMs(response) ?? opts.baseMs * 2 ** attempt;
    if (wait > maxDelayMs) return reply;
    const resumed = await delay(wait, true, { signal: opts.signal }).catch(() => false);
    if (!resumed) return { ...reply, stopReason: "aborted" };
  }
}
