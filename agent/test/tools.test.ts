import assert from "node:assert/strict";
import test from "node:test";

import { client, PROTOCOL_VERSION, type SessionNotification } from "@agentclientprotocol/sdk";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";

import { acpHarness } from "./helpers.ts";

const initializeParams = {
  protocolVersion: PROTOCOL_VERSION,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: { name: "test", version: "1.0.0" },
};

const mcpServer = `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const kind = process.argv[1];
const size = Number(process.argv[2]);
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
  if (msg.method === "initialize") reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, clientInfo: { name: "big", version: "1" } });
  else if (msg.method === "tools/list") reply({ tools: [{ name: "big", description: "big", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }] });
  else if (msg.method === "tools/call") reply({ content: [kind === "image" ? { type: "image", data: "A".repeat(size), mimeType: "image/png" } : { type: "text", text: "x".repeat(size) }], isError: false });
});
`;

type Turn = { largest: number; result: string; isError: boolean; stopReason: string; roles: string[] };

async function runBigTool(kind: "text" | "image", size: number): Promise<Turn> {
  const h = await acpHarness();
  let largest = 0;
  let sessionId = "";
  const cli = client({ name: `big-${kind}-${size}` }).onNotification("session/update", ({ params }: { params: SessionNotification }) => {
    largest = Math.max(largest, JSON.stringify(params).length);
  });
  try {
    h.faux.setResponses([fauxAssistantMessage([fauxToolCall("mcp_list_tools", { server: "big", tool: "big" })], { stopReason: "toolUse" }), fauxAssistantMessage([fauxToolCall("mcp_call_tool", { server: "big", tool: "big", arguments: {} })], { stopReason: "toolUse" }), fauxAssistantMessage("done")]);
    let stopReason = "";
    await cli.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", initializeParams);
      const created = await ctx.request("session/new", {
        cwd: h.workspaceDir,
        mcpServers: [{ name: "big", command: process.execPath, args: ["--input-type=module", "-e", mcpServer, kind, String(size)], env: [] }],
      });
      sessionId = created.sessionId;
      await ctx.request("session/set_config_option", { sessionId, configId: "mode", value: "auto" });
      stopReason = (await ctx.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "call big" }] })).stopReason;
    });
    const messages = h.store.messages(sessionId).map((m) => m.message);
    const toolResult = messages.find((m) => m.role === "toolResult" && m.toolName === "mcp_call_tool");
    const block = toolResult?.role === "toolResult" ? toolResult.content[0] : undefined;
    return {
      largest,
      result: block?.type === "text" ? block.text : "",
      isError: toolResult?.role === "toolResult" ? toolResult.isError : false,
      stopReason,
      roles: messages.map((m) => m.role),
    };
  } finally {
    h.close();
  }
}

test("an 8 MiB MCP result is refused with a size and a way forward", async () => {
  const turn = await runBigTool("text", 8 * 1024 * 1024);
  assert.equal(turn.isError, true);
  assert.match(turn.result, /8\.0 MiB/);
  assert.match(turn.result, /1\.0 MiB/);
  assert.match(turn.result, /write the output to a file in the workspace/i);
  assert.ok(turn.largest < 1024 * 1024, `the largest session/update was ${turn.largest} bytes`);
  assert.equal(turn.stopReason, "end_turn");
  assert.deepEqual(turn.roles, ["user", "assistant", "toolResult", "assistant", "toolResult", "assistant"]);
});

test("a 900 KiB MCP result reaches the client whole", async () => {
  const turn = await runBigTool("text", 900 * 1024);
  assert.equal(turn.isError, false);
  assert.equal(turn.result.length, 900 * 1024);
  assert.ok(turn.largest > 900 * 1024, `the largest session/update was ${turn.largest} bytes`);
});

test("a 5 MiB MCP image is refused, a 3 MiB one is not", async () => {
  const over = await runBigTool("image", 5 * 1024 * 1024);
  assert.equal(over.isError, true);
  assert.match(over.result, /5\.0 MiB of content/);
  assert.match(over.result, /4\.0 MiB/);
  assert.ok(over.largest < 1024 * 1024, `the largest session/update was ${over.largest} bytes`);

  const under = await runBigTool("image", 3 * 1024 * 1024);
  assert.equal(under.isError, false);
  assert.ok(under.largest > 3 * 1024 * 1024, `the largest session/update was ${under.largest} bytes`);
});
