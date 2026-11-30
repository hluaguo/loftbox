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

type Reply = { status: number; body: unknown; headers?: Record<string, string> };

async function gateway(...replies: [Reply, ...Reply[]]) {
  const seen: { path: string | undefined; authorization: string | undefined }[] = [];
  const server = createServer((req, res) => {
    seen.push({ path: req.url, authorization: req.headers.authorization });
    req.resume();
    const reply = replies[Math.min(seen.length, replies.length) - 1] ?? replies[0];
    const streamed = typeof reply.body === "string";
    res.writeHead(reply.status, { "content-type": streamed ? "text/event-stream" : "application/json", ...reply.headers });
    res.end(streamed ? reply.body : JSON.stringify(reply.body));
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
  const modelList: GatewayModel[] = [{ id: "m1", name: "Loft M1", api: "openai-completions", baseUrl, contextWindow: 1000, maxTokens: 100, cost }];
  const store = new Store(path.join(await tempDir("loft-gateway-"), "agent.db"));
  const agent = new Agent({ store, models: gatewayModels(modelList, "loft-key"), modelList, workspace: new Workspace(await tempDir("loft-gateway-ws-")), retryBaseMs: 1 });
  return { agent, store };
}

const refusals: (Reply & { what: string; expected: RegExp[] })[] = [
  { what: "budget", status: 429, body: { error: { message: "Rate limit reached for m1. Please try again in 20s.", type: "rate_limit_error" } }, headers: { "x-loftbox-gateway-error": "loftbox_budget", "retry-after": "1" }, expected: [/429/, /try again in 20s/i] },
  { what: "long wait", status: 429, body: { error: { message: "Daily limit reached.", type: "rate_limit_error" } }, headers: { "retry-after": "7200" }, expected: [/429/, /Daily limit/] },
  { what: "account quota", status: 429, body: { error: { message: "You exceeded your quota", code: "insufficient_quota" } }, expected: [/429/] },
  { what: "bad request", status: 400, body: { error: { message: "max_tokens 500 is not allowed", type: "invalid_request_error" } }, expected: [/400/] },
  { what: "spent budget", status: 402, body: { error: { code: "loftbox_budget", message: "tenant budget exhausted" } }, expected: [/402/, /loftbox_budget/] },
  { what: "bad key", status: 401, body: { error: { message: "invalid api key", type: "authentication_error" } }, expected: [/401/, /invalid api key/] },
];

for (const refusal of refusals) {
  test(`a gateway ${refusal.status} (${refusal.what}) reaches the client unretried with its status and text`, async () => {
    const server = await gateway(refusal);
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

const answer = `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "recovered" }, finish_reason: null }] })}

data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } })}

data: [DONE]

`;

const failures: Reply[] = [
  { status: 503, body: { error: { message: "overloaded", type: "server_error" } } },
  { status: 502, body: { error: { message: "provider unreachable", type: "upstream_error" } }, headers: { "x-loftbox-gateway-error": "upstream_error" } },
  { status: 408, body: { error: { message: "try later", type: "server_error" } } },
  { status: 429, body: { error: { message: "Too many requests", type: "rate_limit_error" } }, headers: { "retry-after": "0" } },
];

for (const failure of failures) {
  test(`a temporary ${failure.status} is retried and the turn finishes`, async () => {
    const server = await gateway(failure, failure, { status: 200, body: answer });
    const { agent, store } = await gatewayAgent(server.baseUrl);
    try {
      const session = await agent.createSession({});
      const events = collect(agent, session.id);
      await agent.send(session.id, "hello");
      assert.deepEqual(events.filter((e) => e.type === "error"), []);
      assert.equal(events.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join(""), "recovered");
      assert.equal(server.seen.length, 3);
    } finally {
      store.close();
      await server.close();
    }
  });
}

test("a provider that stays down ends the turn after three retries", async () => {
  const server = await gateway({ status: 503, body: { error: { message: "overloaded", type: "server_error" } } });
  const { agent, store } = await gatewayAgent(server.baseUrl);
  try {
    const session = await agent.createSession({});
    const events = collect(agent, session.id);
    await agent.send(session.id, "hello");
    assert.equal(events.filter((e) => e.type === "error").length, 1);
    assert.equal(server.seen.length, 4);
  } finally {
    store.close();
    await server.close();
  }
});

test("an unknown model id is refused before any request", async () => {
  const server = await gateway({ status: 200, body: {} });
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

test("a gateway 429 keeps its status and text in the turn error the client sees", async () => {
  const server = await gateway({ status: 429, body: { error: { message: "Rate limit reached for m1. Please try again in 20s.", type: "rate_limit_error" } } });
  const modelList: GatewayModel[] = [{ id: "m1", name: "Loft M1", api: "openai-completions", baseUrl: server.baseUrl, contextWindow: 1000, maxTokens: 100, cost }];
  const workspaceDir = await tempDir("loft-gateway-ws-");
  const store = new Store(path.join(await tempDir("loft-gateway-"), "agent.db"));
  const agent = new Agent({ store, models: gatewayModels(modelList, "loft-key"), modelList, workspace: new Workspace(workspaceDir), retryBaseMs: 1 });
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
