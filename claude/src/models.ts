import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import type { Config } from "./config.ts";
import { readRuntimeFile } from "./confined/index.ts";

export const accountDefault = "default";

export type Model = {
  id: string;
  name: string;
  description?: string;
  resolved?: string;
  contextWindow?: number;
  supportsAuto?: boolean;
};

export type Catalog = { models: Model[]; preferred: string };

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

export function parseGatewayModels(raw: string): Model[] {
  const entries: unknown = JSON.parse(raw);
  if (!Array.isArray(entries)) throw new Error("models file must be an array");
  return entries.flatMap((entry: Record<string, unknown>): Model[] => {
    const id = text(entry["id"]);
    if (id === undefined || entry["api"] !== "anthropic-messages") return [];
    const window = entry["contextWindow"];
    return [
      {
        id,
        name: text(entry["name"]) ?? id,
        description: text(entry["description"]),
        ...(typeof window === "number" ? { contextWindow: window } : {}),
      },
    ];
  });
}

export async function gatewayCatalog(gateway: NonNullable<Config["gateway"]>): Promise<Catalog> {
  const models = parseGatewayModels(await readRuntimeFile(gateway.modelsFile));
  const first = models[0];
  if (first === undefined) {
    throw new Error("Claude Code needs a model served through the Anthropic Messages API, and none is enabled for this workspace.");
  }
  return { models, preferred: models.find((m) => m.id === gateway.defaultModel)?.id ?? first.id };
}

export function accountCatalog(infos: readonly ModelInfo[]): Catalog {
  const models = infos.map((info): Model => ({
    id: info.value,
    name: info.displayName,
    description: text(info.description),
    ...(info.resolvedModel === undefined ? {} : { resolved: info.resolvedModel }),
    supportsAuto: info.supportsAutoMode ?? false,
  }));
  const preferred = models.find((m) => m.id === accountDefault)?.id ?? models[0]?.id ?? accountDefault;
  return { models: models.length === 0 ? [{ id: accountDefault, name: "Default" }] : models, preferred };
}

export function wireId(id: string): string {
  return id.replace(/\[[^\]]*\]$/, "");
}

export function matchModel(catalog: Catalog, wire: string, current?: Model): Model | undefined {
  const named = catalog.models.filter((m) => m.id !== accountDefault);
  const candidates = current === undefined ? named : [current, ...named];
  return candidates.find((m) => m.id === wire || m.resolved === wire) ?? candidates.find((m) => wireId(m.resolved ?? m.id) === wireId(wire));
}

export function contextWindow(model: Model | undefined): number | undefined {
  if (model === undefined) return undefined;
  if (model.contextWindow !== undefined) return model.contextWindow;
  return /\[1m\]$/i.test(model.resolved ?? model.id) ? 1_000_000 : undefined;
}
