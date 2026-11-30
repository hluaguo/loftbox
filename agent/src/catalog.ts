import type { Api, Model } from "@earendil-works/pi-ai";

import type { Capabilities, GatewayModel } from "./models.ts";

const catalogs: Record<string, () => Promise<object>> = {
  "ant-ling": () => import("@earendil-works/pi-ai/providers/ant-ling.models"),
  anthropic: () => import("@earendil-works/pi-ai/providers/anthropic.models"),
  azure: () => import("@earendil-works/pi-ai/providers/azure.models"),
  baseten: () => import("@earendil-works/pi-ai/providers/baseten.models"),
  cerebras: () => import("@earendil-works/pi-ai/providers/cerebras.models"),
  "cloudflare-ai-gateway": () => import("@earendil-works/pi-ai/providers/cloudflare-ai-gateway.models"),
  "cloudflare-workers-ai": () => import("@earendil-works/pi-ai/providers/cloudflare-workers-ai.models"),
  deepseek: () => import("@earendil-works/pi-ai/providers/deepseek.models"),
  fireworks: () => import("@earendil-works/pi-ai/providers/fireworks.models"),
  "github-copilot": () => import("@earendil-works/pi-ai/providers/github-copilot.models"),
  groq: () => import("@earendil-works/pi-ai/providers/groq.models"),
  huggingface: () => import("@earendil-works/pi-ai/providers/huggingface.models"),
  "kimi-coding": () => import("@earendil-works/pi-ai/providers/kimi-coding.models"),
  meta: () => import("@earendil-works/pi-ai/providers/meta.models"),
  minimax: () => import("@earendil-works/pi-ai/providers/minimax.models"),
  "minimax-cn": () => import("@earendil-works/pi-ai/providers/minimax-cn.models"),
  moonshotai: () => import("@earendil-works/pi-ai/providers/moonshotai.models"),
  "moonshotai-cn": () => import("@earendil-works/pi-ai/providers/moonshotai-cn.models"),
  nvidia: () => import("@earendil-works/pi-ai/providers/nvidia.models"),
  openai: () => import("@earendil-works/pi-ai/providers/openai.models"),
  opencode: () => import("@earendil-works/pi-ai/providers/opencode.models"),
  "opencode-go": () => import("@earendil-works/pi-ai/providers/opencode-go.models"),
  openrouter: () => import("@earendil-works/pi-ai/providers/openrouter.models"),
  "qwen-token-plan": () => import("@earendil-works/pi-ai/providers/qwen-token-plan.models"),
  "qwen-token-plan-cn": () => import("@earendil-works/pi-ai/providers/qwen-token-plan-cn.models"),
  "qwen-token-plan-individual": () => import("@earendil-works/pi-ai/providers/qwen-token-plan-individual.models"),
  "qwen-token-plan-individual-cn": () => import("@earendil-works/pi-ai/providers/qwen-token-plan-individual-cn.models"),
  together: () => import("@earendil-works/pi-ai/providers/together.models"),
  "vercel-ai-gateway": () => import("@earendil-works/pi-ai/providers/vercel-ai-gateway.models"),
  xai: () => import("@earendil-works/pi-ai/providers/xai.models"),
  xiaomi: () => import("@earendil-works/pi-ai/providers/xiaomi.models"),
  "xiaomi-token-plan-ams": () => import("@earendil-works/pi-ai/providers/xiaomi-token-plan-ams.models"),
  "xiaomi-token-plan-cn": () => import("@earendil-works/pi-ai/providers/xiaomi-token-plan-cn.models"),
  "xiaomi-token-plan-sgp": () => import("@earendil-works/pi-ai/providers/xiaomi-token-plan-sgp.models"),
  zai: () => import("@earendil-works/pi-ai/providers/zai.models"),
  "zai-coding-cn": () => import("@earendil-works/pi-ai/providers/zai-coding-cn.models"),
};

const carriedCompat = new Set([
  "allowEmptySignature",
  "cacheControlFormat",
  "chatTemplateArgs",
  "forceAdaptiveThinking",
  "maxTokensField",
  "requiresNonNullAssistantContent",
  "requiresReasoningContentOnAssistantMessages",
  "supportsCacheControlOnTools",
  "supportsEagerToolInputStreaming",
  "supportsReasoningEffort",
  "supportsStore",
  "thinkingFormat",
  "zaiToolStream",
]);

type Entry = Pick<Model<Api>, "id" | "api" | "reasoning" | "input" | "thinkingLevelMap" | "compat" | "type">;

async function entries(provider: string): Promise<Entry[]> {
  const load = Object.hasOwn(catalogs, provider) ? catalogs[provider] : undefined;
  if (load === undefined) return [];
  const groups = Object.values(await load()) as Record<string, Entry>[];
  return groups.flatMap((group) => Object.values(group));
}

function known(entry: Entry): Capabilities {
  const compat = Object.fromEntries(Object.entries(entry.compat ?? {}).filter(([name]) => carriedCompat.has(name)));
  return {
    reasoning: entry.reasoning,
    input: entry.input.filter((kind) => kind === "text" || kind === "image"),
    ...(entry.thinkingLevelMap === undefined ? {} : { thinkingLevelMap: entry.thinkingLevelMap }),
    ...(Object.keys(compat).length === 0 ? {} : { compat }),
  };
}

export async function describeModels(list: readonly GatewayModel[]): Promise<GatewayModel[]> {
  const providers = new Set(list.flatMap((m) => (m.provider === undefined ? [] : [m.provider])));
  const loaded = new Map(await Promise.all([...providers].map(async (p) => [p, await entries(p)] as const)));
  return list.map((m) => {
    const entry = loaded.get(m.provider ?? "")?.find((e) => e.id === m.id && e.api === m.api && (e.type ?? "chat") === "chat");
    if (entry === undefined) return m;
    return { ...m, capabilities: { ...known(entry), ...m.capabilities } };
  });
}
