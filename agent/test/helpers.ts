import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";

import { createModels, fauxProvider } from "@earendil-works/pi-ai";

import { createAcpApp } from "../src/acp.ts";
import { Agent, type AgentEvent } from "../src/agent.ts";
import { Workspace } from "../src/confined/index.ts";
import type { GatewayModel } from "../src/models.ts";
import { providerId } from "../src/models.ts";
import { Store } from "../src/store.ts";

export const modelList: GatewayModel[] = [
  { id: "m1", name: "Loft M1", api: "openai-completions", baseUrl: "http://gateway.internal/v1", contextWindow: 1000, maxTokens: 100, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1 } },
];

const tempDirs: string[] = [];

after(() => Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true }))));

export async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

export async function harness(opts: { maxSteps?: number; compactAt?: number; keepRecent?: number; contextWindow?: number; retryBaseMs?: number } = {}) {
  const dir = await tempDir("loft-agent-");
  const faux = fauxProvider({ provider: providerId, models: [{ id: "m1", contextWindow: opts.contextWindow ?? 100_000, maxTokens: 100 }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const store = new Store(path.join(dir, "agent.db"));
  const workspace = new Workspace(await tempDir("loft-ws-"));
  const agent = new Agent({
    store,
    models,
    modelList,
    workspace,
    ...(opts.maxSteps === undefined ? {} : { maxSteps: opts.maxSteps }),
    ...(opts.compactAt === undefined ? {} : { compactAt: opts.compactAt }),
    ...(opts.keepRecent === undefined ? {} : { keepRecent: opts.keepRecent }),
    retryBaseMs: opts.retryBaseMs ?? 1,
  });
  return { agent, faux, store, workspace };
}

export async function acpHarness(opts: { maxSteps?: number; tokensPerSecond?: number } = {}) {
  const dir = await tempDir("loft-acp-");
  const workspaceDir = await tempDir("loft-acp-ws-");
  const faux = fauxProvider({
    provider: providerId,
    models: [{ id: "m1", contextWindow: 100_000, maxTokens: 100 }],
    ...(opts.tokensPerSecond === undefined ? {} : { tokensPerSecond: opts.tokensPerSecond }),
  });
  const models = createModels();
  models.setProvider(faux.provider);
  const store = new Store(path.join(dir, "agent.db"));
  const agent = new Agent({ store, models, modelList, workspace: new Workspace(workspaceDir), retryBaseMs: 1, ...(opts.maxSteps === undefined ? {} : { maxSteps: opts.maxSteps }) });
  const { app, mcp } = createAcpApp({ agent, store, modelList, workspaceDir });
  const close = () => {
    mcp.closeAll();
    store.close();
  };
  return { app, agent, store, faux, workspaceDir, dir, close };
}

export async function within<T>(what: string, pending: Promise<T>, seen: () => string, withinMs = 5_000): Promise<T> {
  let expiry: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    expiry = setTimeout(() => reject(new Error(`waited ${withinMs}ms for ${what}; last saw ${seen()}`)), withinMs);
  });
  try {
    return await Promise.race([pending, deadline]);
  } finally {
    clearTimeout(expiry);
  }
}

export function collect(agent: Agent, id: string): AgentEvent[] {
  const events: AgentEvent[] = [];
  agent.subscribe(id, (e) => events.push(e));
  return events;
}

export function next(agent: Agent, id: string, type: AgentEvent["type"]): Promise<AgentEvent> {
  return new Promise((resolve) => {
    const off = agent.subscribe(id, (e) => {
      if (e.type === type) {
        off();
        resolve(e);
      }
    });
  });
}
