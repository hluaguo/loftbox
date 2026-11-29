import { createModels, createProvider, type Api, type Model, type Models } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";

import { readRuntimeFile } from "./confined/index.ts";

export const providerId = "loftbox";

const servedApis = ["openai-completions", "openai-responses", "anthropic-messages"] as const;
type ServedApi = (typeof servedApis)[number];

export type GatewayModel = {
  id: string;
  name: string;
  description?: string;
  api: ServedApi;
  baseUrl: string;
  contextWindow: number;
  maxTokens: number;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
};

function isServed(api: unknown): api is ServedApi {
  return typeof api === "string" && (servedApis as readonly string[]).includes(api);
}

export function parseModels(text: string): GatewayModel[] {
  const raw: unknown = JSON.parse(text);
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("models file must be a non-empty array");
  }
  return raw.map((entry: Record<string, unknown>, i) => {
    const { id, name, description, api, baseUrl, contextWindow, maxTokens, cost } = entry;
    if (typeof id !== "string" || !isServed(api) || typeof baseUrl !== "string" || typeof contextWindow !== "number" || typeof maxTokens !== "number") {
      throw new Error(`models file entry ${i} needs id, a served api, baseUrl, contextWindow and maxTokens`);
    }
    const c = (cost ?? {}) as Record<string, unknown>;
    const price = (k: string) => (typeof c[k] === "number" ? (c[k] as number) : 0);
    return {
      id,
      name: typeof name === "string" && name.trim() !== "" ? name : id,
      description: typeof description === "string" && description.trim() !== "" ? description : undefined,
      api,
      baseUrl,
      contextWindow,
      maxTokens,
      cost: { input: price("input"), output: price("output"), cacheRead: price("cacheRead"), cacheWrite: price("cacheWrite") },
    };
  });
}

export async function loadModels(file: string): Promise<GatewayModel[]> {
  return parseModels(await readRuntimeFile(file));
}

export function toPiModel(m: GatewayModel): Model<Api> {
  return {
    id: m.id,
    name: m.name,
    api: m.api,
    provider: providerId,
    baseUrl: m.baseUrl,
    reasoning: false,
    input: ["text", "image"],
    cost: m.cost,
    contextWindow: m.contextWindow,
    maxTokens: m.maxTokens,
    compat: m.api === "openai-completions" ? { supportsDeveloperRole: false, supportsReasoningEffort: false } : undefined,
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
