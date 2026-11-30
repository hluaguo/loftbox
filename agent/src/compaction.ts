import type { Message, TextContent, Usage, UserMessage } from "@earendil-works/pi-ai";
import { estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";

export const summaryAsk =
  "Summarize the conversation so far for your own future reference: the user's goals, decisions made, files touched, and open tasks. Reply with the summary only.";

const clippedChars = 2000;

const noUsage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

const tokens = (messages: readonly Message[]): number => messages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);

function boundary(messages: readonly Message[], keep: number): number {
  const start = messages.length - keep;
  for (let i = start; i > Math.max(0, start - keep); i--) if (messages[i]?.role === "user") return i;
  for (let i = start; i > 0; i--) if (messages[i]?.role === "assistant") return i;
  return 0;
}

export function cutPoint(messages: readonly Message[], opts: { keep: number; budget: number }): number | undefined {
  const total = tokens(messages);
  let best: number | undefined;
  for (let keep = opts.keep; keep > 0; keep--) {
    const cut = boundary(messages, keep);
    const older = tokens(messages.slice(0, cut));
    if (cut === 0 || older < total / 4) continue;
    best = cut;
    if (total - older <= opts.budget) break;
  }
  return best;
}

export function clipForSummary(messages: readonly Message[], budget: number): Message[] {
  if (tokens(messages) <= budget) return [...messages];
  return messages.map((m) => {
    if (m.role !== "toolResult") return m;
    const content = m.content.map((b): TextContent => {
      if (b.type === "image") return { type: "text", text: "[image]" };
      return b.text.length <= clippedChars ? b : { type: "text", text: `${b.text.slice(0, clippedChars)}\n[clipped, ${b.text.length} characters in total]` };
    });
    return { ...m, content };
  });
}

function withSummary(summary: string, content: UserMessage["content"] | undefined): UserMessage["content"] {
  const heading = `Summary of the earlier conversation:\n${summary}`;
  if (content === undefined) return heading;
  return typeof content === "string" ? `${heading}\n\n${content}` : [{ type: "text", text: heading }, ...content];
}

export function resume(summary: string, kept: readonly Message[], prompt: UserMessage): Message[] {
  const [first, ...rest] = kept;
  const merged = first?.role === "user" ? first.content : kept.some((m) => m.role === "user") ? undefined : prompt.content;
  const tail = first?.role === "user" ? rest : kept;
  return [{ role: "user", content: withSummary(summary, merged), timestamp: Date.now() }, ...tail.map((m) => (m.role === "assistant" ? { ...m, usage: noUsage } : m))];
}
