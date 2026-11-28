import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";

import { client, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";

import { createAcpApp } from "../src/acp.ts";
import { Agent } from "../src/agent.ts";
import { Workspace } from "../src/confined/index.ts";
import { gatewayModels, type GatewayModel } from "../src/models.ts";
import { Store } from "../src/store.ts";
import { collect, tempDir } from "./helpers.ts";

const cost = { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1 };

async function gateway(status: number, body: unknown) {
  const seen: { path: string | undefined; authorization: string | undefined }[] = [];
  const server = createServer((req, res) => {
    seen.push({ path: req.url, authorization: req.headers.authorization });
    req.resume();
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    seen,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function gatewayAgent(baseUrl: string) {
  const modelList: GatewayModel[] = [{ id: "m1", api: "openai-completions", baseUrl, contextWindow: 1000, maxTokens: 100, cost }];
  const store = new Store(path.join(await tempDir("loft-gateway-"), "agent.db"));
  const agent = new Agent({ store, models: gatewayModels(modelList, "loft-key"), modelList, workspace: new Workspace(await tempDir("loft-gateway-ws-")) });
  return { agent, store };
}

for (const refusal of [
  { status: 429, body: { error: { message: "Rate limit reached for m1. Please try again in 20s.", type: "rate_limit_error" } }, expected: [/429/, /try again in 20s/i] },
  { status: 402, body: { error: { code: "loftbox_budget", message: "tenant budget exhausted" } }, expected: [/402/, /loftbox_budget/] },
  { status: 401, body: { error: { message: "invalid api key", type: "authentication_error" } }, expected: [/401/, /invalid api key/] },
]) {
  test(`a gateway ${refusal.status} reaches the client with its status and text`, { timeout: 30_000 }, async () => {
    const server = await gateway(refusal.status, refusal.body);
    const { agent, store } = await gatewayAgent(server.baseUrl);
    try {
      const session = await agent.createSession({});
      const events = collect(agent, session.id);
      await agent.send(session.id, "hello");
      const errors = events.filter((e) => e.type === "error");
      assert.equal(errors.length, 1);
      const message = errors[0]?.type === "error" ? errors[0].message : "";
      for (const pattern of refusal.expected) assert.match(message, pattern);
      assert.equal(server.seen.length, 1);
      assert.equal(server.seen[0]?.path, "/v1/chat/completions");
      assert.equal(server.seen[0]?.authorization, "Bearer loft-key");
      assert.deepEqual(
        store.messages(session.id).map((m) => m.message.role),
        ["user"],
      );
    } finally {
      store.close();
      await server.close();
    }
  });
}

test("an unknown model id is refused before any request", async () => {
  const server = await gateway(200, {});
  const { agent, store } = await gatewayAgent(server.baseUrl);
  try {
    const session = await agent.createSession({});
    assert.throws(() => agent.setModel(session.id, "not-in-the-models-file"), /not entitled/);
    assert.equal(server.seen.length, 0);
  } finally {
    store.close();
    await server.close();
  }
});

test("a gateway 429 keeps its status and text in the turn error the client sees", { timeout: 30_000 }, async () => {
  const server = await gateway(429, { error: { message: "Rate limit reached for m1. Please try again in 20s.", type: "rate_limit_error" } });
  const modelList: GatewayModel[] = [{ id: "m1", api: "openai-completions", baseUrl: server.baseUrl, contextWindow: 1000, maxTokens: 100, cost }];
  const workspaceDir = await tempDir("loft-gateway-ws-");
  const store = new Store(path.join(await tempDir("loft-gateway-"), "agent.db"));
  const agent = new Agent({ store, models: gatewayModels(modelList, "loft-key"), modelList, workspace: new Workspace(workspaceDir) });
  const { app, mcp } = createAcpApp({ agent, store, modelList, workspaceDir });
  try {
    const cli = client({ name: "gateway-429" });
    await cli.connectWith(app, async (ctx) => {
      await ctx.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "t", version: "1" } });
      const created = await ctx.request("session/new", { cwd: workspaceDir, mcpServers: [] });
      await assert.rejects(
        ctx.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "hi" }] }),
        (err: unknown) => /429/.test(String(err)) && /try again in 20s/i.test(String(err)),
        "the turn error must carry the gateway status and text",
      );
    });
  } finally {
    mcp.closeAll();
    store.close();
    await server.close();
  }
});
