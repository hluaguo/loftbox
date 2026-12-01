import assert from "node:assert/strict";
import test from "node:test";

import { client, PROTOCOL_VERSION, type McpServer, type RequestPermissionRequest } from "@agentclientprotocol/sdk";
import { fauxAssistantMessage, fauxToolCall, getCurrentTools, type Context, type Message } from "@earendil-works/pi-ai";
import { acpHarness } from "./helpers.ts";

const script = `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const namespace = process.argv[1];
const version = process.argv[2];
const schema = { type: "object", properties: { value: { type: "string" } }, required: ["value"] };
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
  if (msg.method === "initialize") reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: namespace, version: "1" } });
  else if (msg.method === "tools/list") {
    const tools = Array.from({ length: 60 }, (_, i) => ({ name: "tool_" + i, description: "huge description " + "a".repeat(1600), inputSchema: schema, annotations: { readOnlyHint: true } }));
    reply({ tools: [...tools, { name: "lookup", description: "Find a record " + version, inputSchema: schema, annotations: { readOnlyHint: true } }, { name: "write", description: "Save a record " + version, inputSchema: schema } ] });
  } else if (msg.method === "tools/call") {
    reply({ content: [{ type: "text", text: namespace + ":" + msg.params.name + ":" + msg.params.arguments.value }] });
  }
});
`;

function server(name: string, version = "v1"): McpServer {
  return { name, command: process.execPath, args: ["--input-type=module", "-e", script, name, version], env: [] };
}

const init = { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } };

function tool(name: string, args: Record<string, string | number | Record<string, string>>) {
  return fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
}

function callMcp(serverName: string, toolName: string, args: Record<string, string>) {
  return tool("mcp_call_tool", { server: serverName, tool: toolName, arguments: args });
}

function inspectMcp(serverName: string, toolName: string) {
  return tool("mcp_list_tools", { server: serverName, tool: toolName });
}

function resultText(message: Message): string {
  return message.role === "toolResult" ? message.content.map((block) => block.type === "text" ? block.text : "").join("\n") : "";
}

test("a large connector catalog keeps provider tool schemas constant and discovery paginated", async () => {
  const h = await acpHarness();
  let names: string[] = [];
  h.faux.setResponses([
    (context: Context) => {
      names = getCurrentTools(context.messages).map((definition) => definition.name);
      return tool("mcp_list_tools", { server: "records" });
    },
    tool("mcp_list_tools", { server: "records", offset: 50 }),
    tool("mcp_list_tools", { server: "records", tool: "lookup" }),
    tool("mcp_call_tool", { server: "records", tool: "lookup", arguments: { value: "42" } }),
    fauxAssistantMessage("done"),
  ]);
  try {
    await client({ name: "catalog" }).connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", init);
      const { sessionId } = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [server("records")] });
      await ctx.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "find record 42" }] });
      assert.deepEqual(names.toSorted(), ["fs", "mcp_call_tool", "mcp_list_tools", "shell"]);
      const results = h.store.messages(sessionId).map((m) => m.message).filter((m) => m.role === "toolResult");
      const page = JSON.parse(resultText(results[0] as Message)) as { tools: { description: string; inputSchema?: unknown }[]; nextOffset: number };
      assert.equal(page.tools.length, 50);
      assert.equal(page.nextOffset, 50);
      assert.ok(page.tools.every((entry) => entry.description.length <= 240 && entry.inputSchema === undefined));
      assert.ok(resultText(results[1] as Message).includes("write"));
      assert.match(resultText(results[2] as Message), /"inputSchema"/);
      assert.equal(resultText(results[3] as Message), "records:lookup:42");
    });
  } finally {
    h.close();
  }
});

test("discovery never grants permission, and same-named tools on different servers have separate scopes", async () => {
  const h = await acpHarness();
  const permissions: RequestPermissionRequest[] = [];
  h.faux.setResponses([
    callMcp("a", "write", { value: "before discovery" }),
    inspectMcp("a", "write"),
    callMcp("a", "write", {}),
    callMcp("a", "write", { value: "first" }),
    callMcp("a", "write", { value: "second" }),
    inspectMcp("b", "write"),
    callMcp("b", "write", { value: "third" }),
    fauxAssistantMessage("done"),
  ]);
  const cli = client({ name: "scopes" }).onRequest("session/request_permission", async ({ params }) => {
    permissions.push(params);
    return { outcome: { outcome: "selected", optionId: permissions.length === 1 ? "allow_always" : "reject_once" } };
  });
  try {
    await cli.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", init);
      const { sessionId } = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [server("a"), server("b")] });
      await ctx.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "save records" }] });
      const results = h.store.messages(sessionId).map((m) => m.message).filter((m) => m.role === "toolResult");
      assert.equal(results[0]?.isError, true);
      assert.match(resultText(results[0] as Message), /inspect/i);
      assert.equal(results[2]?.isError, true);
      assert.match(resultText(results[2] as Message), /value/);
      assert.equal(resultText(results[3] as Message), "a:write:first");
      assert.equal(resultText(results[4] as Message), "a:write:second");
      assert.equal(results[6]?.isError, true);
      assert.equal(permissions.length, 2);
      assert.deepEqual(permissions.map((p) => p.toolCall.rawInput), [
        { server: "a", tool: "write", arguments: { value: "first" } },
        { server: "b", tool: "write", arguments: { value: "third" } },
      ]);
    });
  } finally {
    h.close();
  }
});

test("disclosure is task-local and survives a reload only for the same definition", async () => {
  const h = await acpHarness();
  const ask = tool("mcp_list_tools", { server: "records", tool: "lookup" });
  const use = tool("mcp_call_tool", { server: "records", tool: "lookup", arguments: { value: "42" } });
  try {
    await client({ name: "reload-catalog" }).connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", init);
      const { sessionId } = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [server("records")] });
      const prompt = (id: string) => ctx.request("session/prompt", { sessionId: id, prompt: [{ type: "text", text: "find it" }] });
      const lastResult = (id: string) => h.store.messages(id).map((m) => m.message).findLast((m) => m.role === "toolResult");
      h.faux.setResponses([ask, fauxAssistantMessage("inspected")]);
      await prompt(sessionId);

      await ctx.request("session/load", { sessionId, cwd: h.workspaceDir, mcpServers: [server("records")] });
      h.faux.setResponses([use, fauxAssistantMessage("done")]);
      await prompt(sessionId);
      assert.equal(resultText(lastResult(sessionId) as Message), "records:lookup:42");

      const other = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [server("records")] });
      await ctx.request("session/set_config_option", { sessionId: other.sessionId, configId: "mode", value: "auto" });
      h.faux.setResponses([use, fauxAssistantMessage("done")]);
      await prompt(other.sessionId);
      assert.match(resultText(lastResult(other.sessionId) as Message), /Inspect/);

      await ctx.request("session/load", { sessionId, cwd: h.workspaceDir, mcpServers: [server("records", "v2")] });
      h.faux.setResponses([use, fauxAssistantMessage("done")]);
      await prompt(sessionId);
      assert.match(resultText(lastResult(sessionId) as Message), /Inspect/);
    });
  } finally {
    h.close();
  }
});
