import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  client,
  PROTOCOL_VERSION,
  type ContentBlock,
  type LoadSessionResponse,
  type NewSessionResponse,
  type RequestPermissionRequest,
  type SessionNotification,
} from "@agentclientprotocol/sdk";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAcpApp } from "../src/acp.ts";
import { Agent } from "../src/agent.ts";
import { Workspace } from "../src/confined/index.ts";
import { providerId, type GatewayModel } from "../src/models.ts";
import { Store } from "../src/store.ts";
import { acpHarness, tempDir } from "./helpers.ts";

const initializeParams = {
  protocolVersion: PROTOCOL_VERSION,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: { name: "test", version: "1.0.0" },
};

const mcpServerScript = `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
  if (msg.method === "initialize") {
    reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, clientInfo: { name: "fake-mcp", version: "1" } });
  } else if (msg.method === "tools/list") {
    reply({
      tools: [
        { name: "computer_screenshot", description: "snap", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
        { name: "computer_click", description: "click", inputSchema: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"] }, annotations: { readOnlyHint: false } }
      ]
    });
  } else if (msg.method === "tools/call") {
    if (msg.params?.name === "computer_screenshot") {
      reply({ content: [{ type: "image", data: "aW1n", mimeType: "image/png" }], isError: false });
    } else {
      reply({ content: [{ type: "text", text: "clicked" }], isError: false });
    }
  }
});
`;

const testModels: GatewayModel[] = [
  { id: "m1", name: "m1", api: "openai-completions", baseUrl: "http://127.0.0.1:1", contextWindow: 1000, maxTokens: 100, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
  { id: "m2", name: "Loft Fast", description: "Everyday work", api: "openai-completions", baseUrl: "http://127.0.0.1:1", contextWindow: 2000, maxTokens: 200, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
];

test("ACP lifecycle: initialize, MCP computer_* tools, permissions, config options, cancel and session/load", async () => {
  const dir = await tempDir("loft-acp-");
  const dbPath = path.join(dir, "agent.db");
  const wsDir = await tempDir("loft-acp-ws-");

  const faux = fauxProvider({
    provider: providerId,
    models: [
      { id: "m1", contextWindow: 100_000, maxTokens: 100 },
      { id: "m2", contextWindow: 200_000, maxTokens: 200 },
    ],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  const store = new Store(dbPath);
  const agent = new Agent({ store, models, modelList: testModels, workspace: new Workspace(wsDir) });
  const { app, mcp } = createAcpApp({ agent, store, modelList: testModels, workspaceDir: wsDir });

  const mcpCfg = [
    {
      name: "computer",
      command: process.execPath,
      args: ["--input-type=module", "-e", mcpServerScript],
      env: [],
    },
  ];

  const updates: SessionNotification[] = [];
  const permissions: RequestPermissionRequest[] = [];
  let cancelTrigger: (() => void) | undefined;
  let permMode: "allow" | "hold_for_cancel" = "allow";

  const cli = client({ name: "test-client" })
    .onNotification("session/update", ({ params }) => {
      updates.push(params);
    })
    .onRequest("session/request_permission", async ({ params }) => {
      permissions.push(params);
      if (permMode === "hold_for_cancel") {
        cancelTrigger?.();
        return { outcome: { outcome: "cancelled" } };
      }
      return { outcome: { outcome: "selected", optionId: "allow_once" } };
    });

  let createdSessionId = "";

  await cli.connectWith(app, async (ctx) => {
    const init = await ctx.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "test", version: "1.0.0" },
    });
    assert.equal(init.agentCapabilities?.loadSession, true);
    assert.deepEqual(init.agentCapabilities?.sessionCapabilities?.list, {});
    assert.equal(init.agentCapabilities?.promptCapabilities?.image, true);

    const created = await ctx.request<NewSessionResponse>("session/new", { cwd: wsDir, mcpServers: mcpCfg });
    createdSessionId = created.sessionId;
    const listed = await ctx.request("session/list", { cwd: wsDir });
    assert.deepEqual(listed.sessions.map((session) => [session.sessionId, session.cwd]), [[createdSessionId, wsDir]]);
    assert.deepEqual((await ctx.request("session/list", { cwd: dir })).sessions, []);
    assert.equal(created.configOptions?.length, 2);
    const modelOptions = created.configOptions?.find((option) => option.id === "model");
    assert.ok(modelOptions?.type === "select");
    assert.deepEqual(
      modelOptions.options.map((option) => ("value" in option ? [option.value, option.name, option.description] : null)),
      [
        ["m1", "m1", undefined],
        ["m2", "Loft Fast", "Everyday work"],
      ],
    );

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("mcp_list_tools", { server: "computer", tool: "computer_screenshot" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("mcp_call_tool", { server: "computer", tool: "computer_screenshot", arguments: {} })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("mcp_list_tools", { server: "computer", tool: "computer_click" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("mcp_call_tool", { server: "computer", tool: "computer_click", arguments: { x: 10, y: 20 } })], { stopReason: "toolUse" }),
      fauxAssistantMessage("clicked it"),
    ]);

    const promptContent: ContentBlock[] = [{ type: "text", text: "snap and click" }];
    const p1 = await ctx.request("session/prompt", { sessionId: createdSessionId, prompt: promptContent });
    assert.equal(p1.stopReason, "end_turn");

    assert.equal(permissions.length, 1);
    assert.equal(permissions[0]?.toolCall.title, "computer · Computer click");
    const mcpTitles = updates.flatMap((u) => (u.update.sessionUpdate === "tool_call" ? [u.update.title] : []));
    assert.ok(mcpTitles.includes("computer · Computer screenshot"), `a discovery call names the actual tool, saw ${mcpTitles.join(", ")}`);
    assert.ok(mcpTitles.includes("computer · Computer click"), `a named MCP tool is humanised, saw ${mcpTitles.join(", ")}`);
    assert.ok(updates.some((u) => u.update.sessionUpdate === "usage_update"));
    assert.ok(updates.some((u) => u.update.sessionUpdate === "agent_message_chunk"));

    const modeRes = await ctx.request("session/set_config_option", {
      sessionId: createdSessionId,
      configId: "mode",
      value: "auto",
    });
    assert.equal(modeRes.configOptions.find((o) => o.id === "mode")?.currentValue, "auto");

    const modelRes = await ctx.request("session/set_config_option", {
      sessionId: createdSessionId,
      configId: "model",
      value: "m2",
    });
    assert.equal(modelRes.configOptions.find((o) => o.id === "model")?.currentValue, "m2");

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("mcp_call_tool", { server: "computer", tool: "computer_click", arguments: { x: 1, y: 2 } })], { stopReason: "toolUse" }),
      fauxAssistantMessage("auto clicked"),
    ]);
    const p2 = await ctx.request("session/prompt", {
      sessionId: createdSessionId,
      prompt: [{ type: "text", text: "click auto" }],
    });
    assert.equal(p2.stopReason, "end_turn");
    assert.equal(permissions.length, 1);

    await ctx.request("session/set_config_option", { sessionId: createdSessionId, configId: "mode", value: "ask" });
    permMode = "hold_for_cancel";
    faux.setResponses([fauxAssistantMessage([fauxToolCall("shell", { command: "true" })], { stopReason: "toolUse" })]);
    const cancelSent = new Promise<void>((resolve) => {
      cancelTrigger = () => {
        void ctx.notify("session/cancel", { sessionId: createdSessionId }).then(resolve, resolve);
      };
    });
    const p3Promise = ctx.request("session/prompt", {
      sessionId: createdSessionId,
      prompt: [{ type: "text", text: "run shell" }],
    });
    await cancelSent;
    const p3 = await p3Promise;
    assert.equal(p3.stopReason, "cancelled");
  });

  mcp.closeAll();
  store.close();

  const store2 = new Store(dbPath);
  const agent2 = new Agent({ store: store2, models, modelList: testModels, workspace: new Workspace(wsDir) });
  const app2 = createAcpApp({ agent: agent2, store: store2, modelList: testModels, workspaceDir: wsDir });
  const replayed: SessionNotification[] = [];
  const cli2 = client({ name: "reload-client" }).onNotification("session/update", ({ params }) => {
    replayed.push(params);
  });

  await cli2.connectWith(app2.app, async (ctx) => {
    await ctx.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "reload", version: "1.0.0" },
    });
    const loaded = await ctx.request<LoadSessionResponse>("session/load", {
      sessionId: createdSessionId,
      cwd: wsDir,
      mcpServers: mcpCfg,
    });
    assert.equal(loaded.configOptions?.find((o) => o.id === "model")?.currentValue, "m2");
  });
  app2.mcp.closeAll();
  store2.close();

  assert.ok(replayed.some((u) => u.update.sessionUpdate === "user_message_chunk"));
  assert.ok(replayed.some((u) => u.update.sessionUpdate === "agent_message_chunk"));
  assert.ok(replayed.some((u) => u.update.sessionUpdate === "tool_call"));
  assert.ok(replayed.some((u) => u.update.sessionUpdate === "tool_call_update"));
});

test("a shell call keeps one human title from approval through the result and a reload", async () => {
  const h = await acpHarness();
  const command = "printf 'hello'\nprintf ' world'";
  const expected = "Run `printf 'hello' printf ' world'`";
  const updates: SessionNotification[] = [];
  const permissions: RequestPermissionRequest[] = [];
  let sessionId = "";
  const cli = client({ name: "shell-title" })
    .onNotification("session/update", ({ params }: { params: SessionNotification }) => {
      updates.push(params);
    })
    .onRequest("session/request_permission", async ({ params }) => {
      permissions.push(params);
      return { outcome: { outcome: "selected", optionId: "allow_once" } };
    });
  try {
    h.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("shell", { command })], { stopReason: "toolUse" }),
      fauxAssistantMessage("printed it"),
    ]);
    await cli.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", initializeParams);
      const created = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [] });
      sessionId = created.sessionId;
      const result = await ctx.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "print it" }] });
      assert.equal(result.stopReason, "end_turn");
    });
    assert.equal(permissions.length, 1);
    assert.equal(permissions[0]?.toolCall.title, expected);
    assert.equal(permissions[0]?.toolCall.kind, "execute");
    const titles = updates.flatMap((u) =>
      u.update.sessionUpdate === "tool_call" || u.update.sessionUpdate === "tool_call_update" ? [u.update.title] : [],
    );
    assert.ok(titles.length >= 3, `expected a start, a progress and a result, saw ${titles.length}`);
    assert.deepEqual(new Set(titles), new Set([expected]));

    const replayed: SessionNotification[] = [];
    const reader = client({ name: "shell-title-reload" }).onNotification("session/update", ({ params }: { params: SessionNotification }) => {
      replayed.push(params);
    });
    await reader.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", initializeParams);
      await ctx.request("session/load", { sessionId, cwd: h.workspaceDir, mcpServers: [] });
    });
    assert.deepEqual(
      replayed.flatMap((u) => (u.update.sessionUpdate === "tool_call" ? [u.update.title] : [])),
      [expected],
    );
  } finally {
    h.close();
  }
});

test("an fs write asks for approval as Write with its path and stays kind edit", async () => {
  const h = await acpHarness();
  const updates: SessionNotification[] = [];
  const permissions: RequestPermissionRequest[] = [];
  const cli = client({ name: "fs-title" })
    .onNotification("session/update", ({ params }: { params: SessionNotification }) => {
      updates.push(params);
    })
    .onRequest("session/request_permission", async ({ params }) => {
      permissions.push(params);
      return { outcome: { outcome: "selected", optionId: "allow_once" } };
    });
  try {
    h.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("fs", { action: "write", path: "notes.md", content: "hello" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("wrote it"),
    ]);
    await cli.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", initializeParams);
      const created = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [] });
      const result = await ctx.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "write it" }] });
      assert.equal(result.stopReason, "end_turn");
    });
    assert.equal(permissions.length, 1);
    assert.equal(permissions[0]?.toolCall.title, "Write `notes.md`");
    assert.equal(permissions[0]?.toolCall.kind, "edit");
    assert.deepEqual(
      updates.flatMap((u) => (u.update.sessionUpdate === "tool_call" ? [u.update.title] : [])),
      ["Write `notes.md`"],
    );
  } finally {
    h.close();
  }
});
