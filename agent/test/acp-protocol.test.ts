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

function rpcCode(err: unknown): number | undefined {
  return typeof err === "object" && err !== null && "code" in err && typeof (err as { code: unknown }).code === "number" ? (err as { code: number }).code : undefined;
}

test("a cancel that lands while a tool runs ends the turn as cancelled", { timeout: 30_000 }, async () => {
  const h = await acpHarness();
  let toolRunning: () => void = () => undefined;
  const running = new Promise<void>((resolve) => {
    toolRunning = resolve;
  });
  const cli = client({ name: "cancel-during-tool" }).onNotification("session/update", ({ params }: { params: SessionNotification }) => {
    if (params.update.sessionUpdate === "tool_call" && params.update.status === "in_progress") toolRunning();
  });
  try {
    h.faux.setResponses([fauxAssistantMessage([fauxToolCall("shell", { command: "sleep 30" })], { stopReason: "toolUse" })]);
    await cli.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", initializeParams);
      const created = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [] });
      await ctx.request("session/set_config_option", { sessionId: created.sessionId, configId: "mode", value: "auto" });
      const prompt = ctx.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "sleep for a while" }] });
      await running;
      await ctx.notify("session/cancel", { sessionId: created.sessionId });
      assert.equal((await prompt).stopReason, "cancelled");
    });
  } finally {
    h.close();
  }
});

test("a response cut off at the token limit reports max_tokens", { timeout: 30_000 }, async () => {
  const h = await acpHarness();
  const cli = client({ name: "length" });
  try {
    h.faux.setResponses([fauxAssistantMessage("cut off mid", { stopReason: "length" })]);
    await cli.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", initializeParams);
      const created = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [] });
      const result = await ctx.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "write a lot" }] });
      assert.equal(result.stopReason, "max_tokens");
    });
  } finally {
    h.close();
  }
});

test("every method that names a missing session answers resourceNotFound", { timeout: 30_000 }, async () => {
  const h = await acpHarness();
  const cli = client({ name: "missing-session" });
  try {
    await cli.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", initializeParams);
      const missing = "00000000-0000-4000-8000-000000000000";
      await assert.rejects(
        ctx.request("session/prompt", { sessionId: missing, prompt: [{ type: "text", text: "hi" }] }),
        (err: unknown) => rpcCode(err) === -32002,
        "session/prompt must answer resourceNotFound",
      );
      await assert.rejects(
        ctx.request("session/load", { sessionId: missing, cwd: h.workspaceDir, mcpServers: [] }),
        (err: unknown) => rpcCode(err) === -32002,
        "session/load must answer resourceNotFound",
      );
      await assert.rejects(
        ctx.request("session/set_config_option", { sessionId: missing, configId: "mode", value: "auto" }),
        (err: unknown) => rpcCode(err) === -32002,
        "session/set_config_option must answer resourceNotFound",
      );
    });
  } finally {
    h.close();
  }
});
