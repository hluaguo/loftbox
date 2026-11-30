import { createModels, createProvider, type Api, type Model, type Models, type ThinkingLevelMap } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";

import { describeModels } from "./catalog.ts";
import { readRuntimeFile } from "./confined/index.ts";

export const providerId = "loftbox";

const servedApis = ["openai-completions", "openai-responses", "anthropic-messages"] as const;
type ServedApi = (typeof servedApis)[number];

export type Capabilities = {
  reasoning?: boolean;
  input?: ("text" | "image")[];
  thinkingLevelMap?: ThinkingLevelMap;
  compat?: Record<string, unknown>;
};

export type GatewayModel = {
  id: string;
  provider?: string;
  name: string;
  description?: string;
  api: ServedApi;
  baseUrl: string;
  contextWindow: number;
  maxTokens: number;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
  capabilities?: Capabilities;
};

function isServed(api: unknown): api is ServedApi {
  return typeof api === "string" && (servedApis as readonly string[]).includes(api);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function parseCapabilities(value: unknown): Capabilities | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const kinds: unknown[] = Array.isArray(raw["input"]) ? raw["input"] : [];
  const input = kinds.filter((kind): kind is "text" | "image" => kind === "text" || kind === "image");
  const thinkingLevelMap = record(raw["thinkingLevelMap"]) as ThinkingLevelMap | undefined;
  const compat = record(raw["compat"]);
  return {
    ...(typeof raw["reasoning"] === "boolean" ? { reasoning: raw["reasoning"] } : {}),
    ...(input.length > 0 ? { input } : {}),
    ...(thinkingLevelMap === undefined ? {} : { thinkingLevelMap }),
    ...(compat === undefined ? {} : { compat }),
  };
}

export function parseModels(text: string): GatewayModel[] {
  const raw: unknown = JSON.parse(text);
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("models file must be a non-empty array");
  }
  return raw.map((entry: Record<string, unknown>, i) => {
    const { id, provider, name, description, api, baseUrl, contextWindow, maxTokens, cost, capabilities } = entry;
    if (typeof id !== "string" || !isServed(api) || typeof baseUrl !== "string" || typeof contextWindow !== "number" || typeof maxTokens !== "number") {
      throw new Error(`models file entry ${i} needs id, a served api, baseUrl, contextWindow and maxTokens`);
    }
    const c = (cost ?? {}) as Record<string, unknown>;
    const price = (k: string) => (typeof c[k] === "number" ? (c[k] as number) : 0);
    return {
      id,
      provider: typeof provider === "string" ? provider : undefined,
      name: typeof name === "string" && name.trim() !== "" ? name : id,
      description: typeof description === "string" && description.trim() !== "" ? description : undefined,
      api,
      baseUrl,
      contextWindow,
      maxTokens,
      cost: { input: price("input"), output: price("output"), cacheRead: price("cacheRead"), cacheWrite: price("cacheWrite") },
      capabilities: parseCapabilities(capabilities),
    };
  });
}

export async function loadModels(file: string): Promise<GatewayModel[]> {
  return describeModels(parseModels(await readRuntimeFile(file)));
}

export function toPiModel(m: GatewayModel): Model<Api> {
  const { reasoning = false, input = ["text", "image"], thinkingLevelMap, compat } = m.capabilities ?? {};
  const completions = { supportsDeveloperRole: false, ...(reasoning ? {} : { supportsReasoningEffort: false }) };
  return {
    id: m.id,
    name: m.name,
    api: m.api,
    provider: providerId,
    baseUrl: m.baseUrl,
    reasoning,
    input,
    ...(thinkingLevelMap === undefined ? {} : { thinkingLevelMap }),
    cost: m.cost,
    contextWindow: m.contextWindow,
    maxTokens: m.maxTokens,
    compat: m.api === "openai-completions" ? { ...completions, ...compat } : compat,
  } as Model<Api>;
}

export function gatewayModels(list: GatewayModel[], key: string): Models {
  const models = createModels();
  models.setProvider(
    createProvider({
      id: providerId,
      name: "Loftbox gateway",
      auth: { apiKey: { name: "Loftbox gateway key", resolve: async () => ({ auth: { apiKey: key }, source: "LOFT_GATEWAY_KEY" }) } },
      models: list.map(toPiModel),
      api: {
        "openai-completions": openAICompletionsApi(),
        "openai-responses": openAIResponsesApi(),
        "anthropic-messages": anthropicMessagesApi(),
      },
    }),
  );
  return models;
}
