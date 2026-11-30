import assert from "node:assert/strict";
import test from "node:test";

import { client, PROTOCOL_VERSION, type SessionNotification } from "@agentclientprotocol/sdk";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";

import { acpHarness, within } from "./helpers.ts";

const initializeParams = {
  protocolVersion: PROTOCOL_VERSION,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: { name: "test", version: "1.0.0" },
};

function seen(updates: readonly SessionNotification[]): string {
  if (updates.length === 0) return "no session/update";
  return updates.map((u) => u.update.sessionUpdate).join(", ");
}

function rpcCode(err: unknown): number | undefined {
  return typeof err === "object" && err !== null && "code" in err && typeof (err as { code: unknown }).code === "number" ? (err as { code: number }).code : undefined;
}

test("a cancel that lands while a tool runs ends the turn as cancelled", async () => {
  const h = await acpHarness();
  const updates: SessionNotification[] = [];
  const running = Promise.withResolvers<void>();
  const cli = client({ name: "cancel-during-tool" }).onNotification("session/update", ({ params }: { params: SessionNotification }) => {
    updates.push(params);
    if (params.update.sessionUpdate === "tool_call" && params.update.status === "in_progress") running.resolve();
  });
  try {
    h.faux.setResponses([fauxAssistantMessage([fauxToolCall("shell", { command: "sleep 30" })], { stopReason: "toolUse" })]);
    await cli.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", initializeParams);
      const created = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [] });
      await ctx.request("session/set_config_option", { sessionId: created.sessionId, configId: "mode", value: "auto" });
      const prompt = ctx.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "sleep for a while" }] });
      await within("the shell tool_call to report in_progress", running.promise, () => seen(updates));
      await ctx.notify("session/cancel", { sessionId: created.sessionId });
      assert.equal((await prompt).stopReason, "cancelled");
    });
  } finally {
    h.close();
  }
});

test("a response cut off at the token limit reports max_tokens", async () => {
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

test("every method that names a missing session answers resourceNotFound", async () => {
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

test("a cancel between chunks stops the upstream stream", async () => {
  const h = await acpHarness({ tokensPerSecond: 100 });
  const chunks: string[] = [];
  const deltas: string[] = [];
  const firstChunk = Promise.withResolvers<void>();
  let off: (() => void) | undefined;
  const cli = client({ name: "cancel-mid-stream" }).onNotification("session/update", ({ params }: { params: SessionNotification }) => {
    if (params.update.sessionUpdate !== "agent_message_chunk") return;
    chunks.push(params.update.content.type === "text" ? params.update.content.text : "");
    firstChunk.resolve();
  });
  try {
    h.faux.setResponses([fauxAssistantMessage("word ".repeat(400))]);
    await cli.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", initializeParams);
      const created = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [] });
      off = h.agent.subscribe(created.sessionId, (event) => {
        if (event.type === "text") deltas.push(event.delta);
      });
      const prompt = ctx.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "write a lot" }] });
      await within("the first agent_message_chunk", firstChunk.promise, () => `${chunks.length} chunks so far`);
      await ctx.notify("session/cancel", { sessionId: created.sessionId });
      assert.equal((await prompt).stopReason, "cancelled");
    });
    const atCancel = chunks.length;
    assert.ok(atCancel > 0 && atCancel < 400, `expected a partial stream, got ${atCancel} chunks`);
    off?.();
    assert.deepEqual(chunks, deltas, "the client saw every chunk the agent emitted, and none after the turn ended");
  } finally {
    h.close();
  }
});

test("usage_update carries the tokens in context and the cumulative cost", async () => {
  const h = await acpHarness();
  const updates: SessionNotification[] = [];
  let sessionId = "";
  const cli = client({ name: "usage" }).onNotification("session/update", ({ params }: { params: SessionNotification }) => {
    updates.push(params);
  });
  try {
    h.faux.setResponses([fauxAssistantMessage("hello there"), fauxAssistantMessage("hello again")]);
    await cli.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", initializeParams);
      const created = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [] });
      sessionId = created.sessionId;
      await ctx.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "hi" }] });
      await ctx.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "hi again" }] });
    });
    const total = h.store.usage(sessionId);
    assert.ok(total.input + total.output + total.cacheRead + total.cacheWrite > 0, "the turn must have spent tokens");
    const usage = updates.filter((u) => u.update.sessionUpdate === "usage_update").at(-1);
    assert.ok(usage && usage.update.sessionUpdate === "usage_update");
    const last = h.store.messages(sessionId).at(-1)?.message;
    assert.ok(last?.role === "assistant");
    assert.equal(usage.update.used, last.usage.totalTokens);
    assert.ok(usage.update.used < total.input + total.output + total.cacheRead + total.cacheWrite, "the first turn's tokens must not be counted twice");
    assert.equal(usage.update.size, 100_000);
    assert.deepEqual(usage.update.cost, { amount: total.costUsd, currency: "USD" });
  } finally {
    h.close();
  }
});

test("a prompt sent while a turn runs is refused without disturbing that turn", async () => {
  const h = await acpHarness({ tokensPerSecond: 20 });
  const updates: SessionNotification[] = [];
  const streaming = Promise.withResolvers<void>();
  const cli = client({ name: "busy" }).onNotification("session/update", ({ params }: { params: SessionNotification }) => {
    updates.push(params);
    if (params.update.sessionUpdate === "agent_message_chunk") streaming.resolve();
  });
  try {
    h.faux.setResponses([fauxAssistantMessage("word ".repeat(400))]);
    await cli.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", initializeParams);
      const created = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [] });
      const first = ctx.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "write a lot" }] });
      await within("the first agent_message_chunk", streaming.promise, () => seen(updates));
      await assert.rejects(
        ctx.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "and more" }] }),
        (err: unknown) => /already running/.test(String(err)),
        "a second prompt must be refused",
      );
      await ctx.notify("session/cancel", { sessionId: created.sessionId });
      assert.equal((await first).stopReason, "cancelled");
    });
  } finally {
    h.close();
  }
});

test("session/load replays a turn in history order", async () => {
  const h = await acpHarness();
  let sessionId = "";
  try {
    h.faux.setResponses([fauxAssistantMessage([fauxToolCall("fs", { action: "list", path: "." })], { stopReason: "toolUse" }), fauxAssistantMessage("listed it")]);
    const first = client({ name: "replay-writer" });
    await first.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", initializeParams);
      const created = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [] });
      sessionId = created.sessionId;
      await ctx.request("session/set_config_option", { sessionId, configId: "mode", value: "auto" });
      await ctx.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "list it" }] });
    });
    const replayed: SessionNotification[] = [];
    const second = client({ name: "replay-reader" }).onNotification("session/update", ({ params }: { params: SessionNotification }) => {
      replayed.push(params);
    });
    await second.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", initializeParams);
      await ctx.request("session/load", { sessionId, cwd: h.workspaceDir, mcpServers: [] });
    });
    assert.deepEqual(
      replayed.map((r) => r.update.sessionUpdate),
      ["user_message_chunk", "tool_call", "tool_call_update", "agent_message_chunk"],
    );
    assert.deepEqual(
      replayed.flatMap((r) => (r.update.sessionUpdate === "tool_call_update" ? [r.update.status] : [])),
      ["completed"],
    );
  } finally {
    h.close();
  }
});

test("a cancel during argument streaming leaves nothing stuck in_progress on load", async () => {
  const h = await acpHarness();
  let sessionId = "";
  let off: (() => void) | undefined;
  const writer = client({ name: "cancel-in-arguments" });
  try {
    const args = { action: "write", path: "big.txt", content: "x".repeat(7800) };
    h.faux.setResponses([fauxAssistantMessage([fauxText("ok"), fauxToolCall("fs", args)], { stopReason: "toolUse" }), fauxAssistantMessage("done")]);
    await writer.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", initializeParams);
      const created = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [] });
      sessionId = created.sessionId;
      await ctx.request("session/set_config_option", { sessionId, configId: "mode", value: "auto" });
      let cancelled = false;
      off = h.agent.subscribe(sessionId, (event) => {
        if (event.type !== "text" || cancelled) return;
        cancelled = true;
        h.agent.cancel(sessionId);
      });
      const prompt = ctx.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "write a big file" }] });
      assert.equal((await prompt).stopReason, "cancelled");
    });

    const stored = h.store.messages(sessionId).map((m) => m.message);
    const aborted = stored.filter((m) => m.role === "assistant").at(-1);
    assert.equal(aborted?.role === "assistant" ? aborted.stopReason : "", "aborted");
    assert.equal(
      aborted?.role === "assistant" ? aborted.content.filter((b) => b.type === "toolCall").length : 0,
      1,
      "the aborted reply must carry a partial tool call",
    );
    assert.equal(stored.filter((m) => m.role === "toolResult").length, 0);

    const replayed: SessionNotification[] = [];
    const reader = client({ name: "reload-after-cancel" }).onNotification("session/update", ({ params }: { params: SessionNotification }) => {
      replayed.push(params);
    });
    await reader.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", initializeParams);
      await ctx.request("session/load", { sessionId, cwd: h.workspaceDir, mcpServers: [] });
    });
    const calls = replayed.flatMap((r) => (r.update.sessionUpdate === "tool_call" ? [r.update] : []));
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.status, "failed");
    assert.deepEqual(
      replayed.flatMap((r) => (r.update.sessionUpdate === "tool_call_update" ? [r.update.status] : [])),
      [],
    );
  } finally {
    off?.();
    h.close();
  }
});
