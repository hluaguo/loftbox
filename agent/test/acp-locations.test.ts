import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { client, PROTOCOL_VERSION, type SessionNotification } from "@agentclientprotocol/sdk";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { acpHarness } from "./helpers.ts";

test("a completed default-agent filesystem write identifies its delivered file in ACP", async () => {
  const h = await acpHarness();
  const filename = "review-report.txt";
  const content = "A simple review report";
  const updates: SessionNotification[] = [];
  let sessionId = "";
  const cli = client({ name: "review-write" }).onNotification("session/update", ({ params }) => {
    updates.push(params);
  });
  try {
    h.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("fs", { action: "write", path: filename, content })], { stopReason: "toolUse" }),
      fauxAssistantMessage("The report is ready."),
    ]);
    await cli.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "review", version: "1.0.0" },
      });
      const created = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [] });
      sessionId = created.sessionId;
      await ctx.request("session/set_config_option", { sessionId, configId: "mode", value: "auto" });
      const result = await ctx.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "Write a simple report." }] });
      assert.equal(result.stopReason, "end_turn");
    });
    assert.equal(await readFile(path.join(h.workspaceDir, filename), "utf8"), content);
    const started = updates.find(({ update }) => update.sessionUpdate === "tool_call" && update.kind === "edit");
    assert.ok(started && started.update.sessionUpdate === "tool_call");
    const startedCall = started.update;
    const completed = updates.find(({ update }) =>
      update.sessionUpdate === "tool_call_update" && update.toolCallId === startedCall.toolCallId && update.status === "completed");
    assert.ok(completed && completed.update.sessionUpdate === "tool_call_update");
    assert.deepEqual(completed.update.locations ?? startedCall.locations ?? [], [{ path: path.join(h.workspaceDir, filename) }], "completed edit must declare the delivered file path");
  } finally {
    h.close();
    await rm(h.dir, { recursive: true, force: true });
    await rm(h.workspaceDir, { recursive: true, force: true });
  }
});
