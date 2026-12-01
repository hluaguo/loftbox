import { readModelsFile } from "./confined/index.ts";
import type { Config } from "./config.ts";
import type { Rpc } from "./process.ts";
import { number, objects, text } from "./wire.ts";

export type Effort = { value: string; name: string; description?: string };
export type Model = { id: string; name: string; description?: string; contextWindow?: number; efforts?: Effort[]; defaultEffort?: string };
export type Catalog = { models: Model[]; preferred: string };

export function gatewayCatalog(raw: string, defaultModel: string): Catalog {
  const models = objects(JSON.parse(raw)).flatMap((entry): Model[] => {
    const id = text(entry["id"]);
    if (!id || entry["api"] !== "openai-responses") return [];
    return [{
      id, name: text(entry["name"]) || id,
      description: text(entry["description"]) || undefined,
      contextWindow: number(entry["contextWindow"]),
    }];
  });
  const first = models[0];
  if (!first) throw new Error("Codex needs a model served through the OpenAI Responses API, and none is enabled for this workspace.");
  return { models, preferred: models.find((model) => model.id === defaultModel)?.id ?? first.id };
}

function effortName(value: string): string {
  return value === "xhigh" ? "Extra high" : value.charAt(0).toUpperCase() + value.slice(1);
}

async function nativeCatalog(rpc: Rpc, timeout: number): Promise<Catalog> {
  const models: Model[] = [];
  let preferred = "";
  let cursor = "";
  const seen = new Set<string>();
  do {
    const result = await rpc.call("model/list", { includeHidden: false, ...(cursor ? { cursor } : {}) }, timeout);
    for (const entry of objects(result["data"])) {
      const id = text(entry["model"]) || text(entry["id"]);
      if (!id || entry["hidden"] === true || models.some((model) => model.id === id)) continue;
      const efforts = objects(entry["supportedReasoningEfforts"]).flatMap((option): Effort[] => {
        const value = text(option["reasoningEffort"]);
        return value ? [{ value, name: effortName(value), description: text(option["description"]) || undefined }] : [];
      });
      models.push({
        id, name: text(entry["displayName"]) || id, description: text(entry["description"]) || undefined,
        efforts, defaultEffort: text(entry["defaultReasoningEffort"]) || efforts[0]?.value,
      });
      if (entry["isDefault"] === true) preferred = id;
    }
    cursor = text(result["nextCursor"]);
    if (cursor && seen.has(cursor)) throw new Error("Codex returned a repeated model cursor.");
    seen.add(cursor);
  } while (cursor);
  const first = models[0];
  if (!first) throw new Error("Codex did not report any available models for this account.");
  return { models, preferred: preferred || first.id };
}

export async function modelCatalog(config: Config, rpc: Rpc): Promise<Catalog> {
  if (!config.gateway) return nativeCatalog(rpc, 15000);
  const catalog = gatewayCatalog(await readModelsFile(config.gateway.modelsFile), config.gateway.defaultModel);
  try {
    const native = await nativeCatalog(rpc, 3000);
    return {
      ...catalog,
      models: catalog.models.map((model) => {
        const capabilities = native.models.find((candidate) => candidate.id === model.id);
        return capabilities ? { ...model, efforts: capabilities.efforts, defaultEffort: capabilities.defaultEffort } : model;
      }),
    };
  } catch {
    return catalog;
  }
}
