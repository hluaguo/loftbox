import assert from "node:assert/strict";
import { test } from "node:test";

import { client, PROTOCOL_VERSION, type McpServer, type NewSessionResponse, type PromptResponse, type SessionNotification } from "@agentclientprotocol/sdk";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";

import { acpHarness } from "./helpers.ts";

const initializeParams = {
  protocolVersion: PROTOCOL_VERSION,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: { name: "test", version: "1.0.0" },
};

const workingScript = `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
  if (msg.method === "initialize") reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "ok", version: "1" } });
  else if (msg.method === "tools/list") reply({ tools: [{ name: "lookup", description: "look up", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }] });
  else if (msg.method === "tools/call") reply({ content: [{ type: "text", text: "found it" }], isError: false });
});
`;

const working: McpServer = { name: "records", command: process.execPath, args: ["--input-type=module", "-e", workingScript], env: [] };

const broken: { what: string; server: McpServer }[] = [
  { what: "a missing command", server: { name: "crm", command: "/nonexistent/connector", args: [], env: [] } },
  { what: "a command that exits at once", server: { name: "crm", command: process.execPath, args: ["-e", "process.exit(3)"], env: [] } },
  { what: "an http server", server: { type: "http", name: "crm", url: "https://connector.invalid/mcp", headers: [] } },
];

for (const { what, server } of broken) {
  test(`${what} leaves the session and the other connectors working`, async () => {
    const h = await acpHarness();
    const updates: SessionNotification[] = [];
    const cli = client({ name: "connectors" }).onNotification("session/update", ({ params }: { params: SessionNotification }) => {
      updates.push(params);
    });
    try {
      await cli.connectWith(h.app, async (ctx) => {
        await ctx.request("initialize", initializeParams);
        const created = await ctx.request<NewSessionResponse>("session/new", { cwd: h.workspaceDir, mcpServers: [server, working] });
        assert.equal(updates.length, 0, "nothing is sent before the client knows the session");
        h.faux.setResponses([fauxAssistantMessage([fauxToolCall("mcp_list_tools", { server: "records", tool: "lookup" })], { stopReason: "toolUse" }), fauxAssistantMessage([fauxToolCall("mcp_call_tool", { server: "records", tool: "lookup", arguments: {} })], { stopReason: "toolUse" }), fauxAssistantMessage("done"), fauxAssistantMessage("again")]);
        const prompt = { sessionId: created.sessionId, prompt: [{ type: "text" as const, text: "look it up" }] };
        assert.equal((await ctx.request<PromptResponse>("session/prompt", prompt)).stopReason, "end_turn");
        const result = h.store.messages(created.sessionId).find((m) => m.message.role === "toolResult" && m.message.toolName === "mcp_call_tool")?.message;
        assert.equal(result?.role === "toolResult" && result.content[0]?.type === "text" ? result.content[0].text : "", "found it");

        await ctx.request("session/prompt", prompt);
        const reported = () => updates.flatMap((u) => (u.update.sessionUpdate === "tool_call" && /crm/.test(u.update.title) ? [u.update] : []));
        assert.equal(reported().length, 1, "the failure is reported once");
        assert.equal(reported()[0]?.status, "failed");

        await ctx.request("session/load", { sessionId: created.sessionId, cwd: h.workspaceDir, mcpServers: [server, working] });
      });
    } finally {
      h.close();
    }
  });
}
