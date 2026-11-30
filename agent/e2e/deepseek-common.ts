import type { AssistantMessage, Model, OpenAICompletionsOptions } from "@earendil-works/pi-ai";

import { toPiModel, type GatewayModel } from "../src/models.ts";
import type { Usage } from "../src/store.ts";
import { expectSmoke } from "./common.ts";

export function smokeModel(list: GatewayModel[]): Model<"openai-completions"> {
  const raw = list[0];
  expectSmoke(list.length === 1 && raw?.api === "openai-completions" && raw.id === "deepseek-flash", "expected only the entitled DeepSeek Flash chat model");
  return {
    ...toPiModel(raw),
    api: "openai-completions",
    reasoning: true,
    compat: {
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: false,
      maxTokensField: "max_tokens",
      thinkingFormat: "deepseek",
    },
  };
}

export function smokeOptions(signal?: AbortSignal): OpenAICompletionsOptions {
  const deadline = AbortSignal.timeout(90_000);
  return {
    maxTokens: 128,
    maxRetries: 0,
    signal: signal === undefined ? deadline : AbortSignal.any([signal, deadline]),
    cacheRetention: "short",
  };
}

export function messageUsage(message: AssistantMessage): Usage {
  const { input, output, cacheRead, cacheWrite, cost } = message.usage;
  return { input, output, cacheRead, cacheWrite, costUsd: cost.total };
}

export function sumUsage(a: Usage, b: Usage): Usage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    costUsd: a.costUsd + b.costUsd,
  };
}
