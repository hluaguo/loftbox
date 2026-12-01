import assert from "node:assert/strict";
import { test } from "node:test";

import { fauxAssistantMessage, fauxText, fauxToolCall, type Message } from "@earendil-works/pi-ai";

import type { ToolSpec } from "../src/tools/index.ts";
import { collect, harness, next } from "./helpers.ts";

test("auto mode runs tool calls and finishes with text", async () => {
  const { agent, faux, store, workspace } = await harness();
  const s = await agent.createSession({ mode: "auto" });
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("fs", { action: "write", path: "notes/a.txt", content: "hello" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("done")]),
  ]);
  const events = collect(agent, s.id);
  await agent.send(s.id, "write a note");
  assert.equal((await workspace.read("notes/a.txt")).toString(), "hello");
  const roles = store.messages(s.id).map((m) => m.message.role);
  assert.deepEqual(roles, ["user", "assistant", "toolResult", "assistant"]);
  assert.ok(events.some((e) => e.type === "tool" && e.state === "done"));
  assert.deepEqual(events.at(-1), { type: "status", running: false });
  const usage = store.usage(s.id);
  assert.ok(usage.input + usage.cacheRead + usage.cacheWrite > 0 && usage.output > 0);
  assert.equal(store.session(s.id)?.title, "write a note");
});

test("ask mode waits for approval and reports a denial to the model", async () => {
  const { agent, faux, store } = await harness();
  const s = await agent.createSession({});
  faux.setResponses([fauxAssistantMessage([fauxToolCall("shell", { command: "echo should-not-run" })], { stopReason: "toolUse" }), fauxAssistantMessage("ok")]);
  const approval = next(agent, s.id, "approval");
  const done = agent.send(s.id, "run it");
  const event = await approval;
  assert.equal(event.type, "approval");
  assert.ok(agent.busy());
  assert.equal(agent.approve(s.id, event.type === "approval" ? event.callId : "", false), true);
  await done;
  const result = store.messages(s.id).find((m) => m.message.role === "toolResult")?.message;
  assert.equal(result?.role, "toolResult");
  assert.equal(result?.role === "toolResult" && result.isError, true);
  assert.equal(store.toolCalls(s.id)[0]?.status, "denied");
  assert.equal(agent.busy(), false);
});

test("approved shell commands run in the workspace", async () => {
  const { agent, faux, store, workspace } = await harness();
  const s = await agent.createSession({});
  faux.setResponses([fauxAssistantMessage([fauxToolCall("shell", { command: "pwd" })], { stopReason: "toolUse" }), fauxAssistantMessage("ok")]);
  const approval = next(agent, s.id, "approval");
  const done = agent.send(s.id, "where am i");
  const event = await approval;
  agent.approve(s.id, event.type === "approval" ? event.callId : "", true);
  await done;
  const result = store.messages(s.id).find((m) => m.message.role === "toolResult")?.message;
  const text = result?.role === "toolResult" ? result.content.map((c) => (c.type === "text" ? c.text : "")).join("") : "";
  assert.match(text, new RegExp(workspace.root.split("/").at(-1) ?? "missing"));
  assert.match(text, /exit 0/);
});

test("shell timeoutSeconds has no upper cap", async () => {
  const { agent, faux, store } = await harness();
  const s = await agent.createSession({ mode: "auto" });
  faux.setResponses([fauxAssistantMessage([fauxToolCall("shell", { command: "echo uncapped", timeoutSeconds: 7200 })], { stopReason: "toolUse" }), fauxAssistantMessage("done")]);
  await agent.send(s.id, "run long");
  const result = store.messages(s.id).find((m) => m.message.role === "toolResult")?.message;
  assert.match(String(result?.role === "toolResult" && result.content[0]?.type === "text" ? result.content[0].text : ""), /uncapped/);
});

test("a model error is surfaced and not retried", async () => {
  const { agent, faux } = await harness();
  const s = await agent.createSession({});
  faux.setResponses([fauxAssistantMessage([], { stopReason: "error", errorMessage: "budget exhausted" })]);
  const events = collect(agent, s.id);
  await agent.send(s.id, "hi");
  assert.deepEqual(
    events.filter((e) => e.type === "error"),
    [{ type: "error", message: "budget exhausted" }],
  );
  assert.equal(faux.state.callCount, 1);
});

test("cancelling during approval ends the run with a cancelled tool result", async () => {
  const { agent, faux, store } = await harness();
  const s = await agent.createSession({});
  faux.setResponses([fauxAssistantMessage([fauxToolCall("shell", { command: "true" }), fauxToolCall("shell", { command: "true" })], { stopReason: "toolUse" })]);
  const approval = next(agent, s.id, "approval");
  const done = agent.send(s.id, "go");
  await approval;
  assert.equal(agent.cancel(s.id), true);
  await done;
  const results = store.messages(s.id).filter((m) => m.message.role === "toolResult");
  assert.equal(results.length, 2);
  assert.equal(faux.state.callCount, 1);
});

test("a second message while running is refused", async () => {
  const { agent, faux } = await harness();
  const s = await agent.createSession({});
  faux.setResponses([fauxAssistantMessage([fauxToolCall("shell", { command: "echo ok" })], { stopReason: "toolUse" }), fauxAssistantMessage("ok")]);
  const approval = next(agent, s.id, "approval");
  const done = agent.send(s.id, "one");
  const event = await approval;
  assert.throws(() => agent.send(s.id, "two"), /already running/);
  agent.approve(s.id, event.type === "approval" ? event.callId : "", true);
  await done;
});

test("maxSteps stops the loop while default runs uncapped past 50 steps", async () => {
  const capped = await harness({ maxSteps: 2 });
  const s1 = await capped.agent.createSession({ mode: "auto" });
  capped.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("fs", { action: "list", path: "." })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxToolCall("fs", { action: "list", path: "." })], { stopReason: "toolUse" }),
    fauxAssistantMessage("unreachable"),
  ]);
  const events = collect(capped.agent, s1.id);
  await capped.agent.send(s1.id, "loop");
  assert.deepEqual(
    events.filter((e) => e.type === "max_steps"),
    [{ type: "max_steps", limit: 2 }],
  );
  assert.equal(capped.faux.state.callCount, 2);

  const uncapped = await harness();
  const s2 = await uncapped.agent.createSession({ mode: "auto" });
  const many = Array.from({ length: 55 }, () => fauxAssistantMessage([fauxToolCall("fs", { action: "list", path: "." })], { stopReason: "toolUse" }));
  uncapped.faux.setResponses([...many, fauxAssistantMessage("done 55")]);
  await uncapped.agent.send(s2.id, "run 55");
  assert.equal(uncapped.faux.state.callCount, 56);
});

test("compaction summarizes older turns and keeps recent ones", async () => {
  const { agent, faux, store } = await harness({ compactAt: 0.0001, keepRecent: 2 });
  const s = await agent.createSession({});
  faux.setResponses([fauxAssistantMessage("first answer")]);
  await agent.send(s.id, "first question");
  faux.setResponses([fauxAssistantMessage("second answer")]);
  await agent.send(s.id, "second question");
  faux.setResponses([fauxAssistantMessage("SUMMARY TEXT"), fauxAssistantMessage("third answer")]);
  await agent.send(s.id, "third question");
  const visible = store.messages(s.id).map((m) => m.message);
  const first = visible[0];
  assert.equal(first?.role, "user");
  assert.match(String(first?.role === "user" && first.content), /SUMMARY TEXT[\s\S]*second question|SUMMARY TEXT[\s\S]*third question/);
  assert.equal(visible.at(-1)?.role, "assistant");
  assert.ok(store.messages(s.id, true).length > visible.length);
});

test("AGENTS.md is part of the session's system prompt", async () => {
  const { agent, workspace } = await harness();
  await workspace.write("AGENTS.md", "Always answer in French.");
  const s = await agent.createSession({});
  assert.match(s.systemPrompt, /Always answer in French\./);
});

test("a failed compaction summary never enters the history", async () => {
  const { agent, faux, store } = await harness({ compactAt: 0.0001, keepRecent: 2 });
  const s = await agent.createSession({});
  faux.setResponses([fauxAssistantMessage("first answer")]);
  await agent.send(s.id, "first question");
  faux.setResponses([fauxAssistantMessage("second answer")]);
  await agent.send(s.id, "second question");
  let sent: readonly Message[] = [];
  faux.setResponses([
    fauxAssistantMessage([], { stopReason: "error", errorMessage: "400: bad request" }),
    (context: { messages: readonly Message[] }) => {
      sent = context.messages;
      return fauxAssistantMessage("third answer");
    },
  ]);
  await agent.send(s.id, "third question");
  assert.ok(sent.some((m) => m.role === "user" && m.content === "third question"), "the turn went on without the summary");
  const stored = store.messages(s.id, true).map((m) => m.message);
  assert.deepEqual(
    stored.filter((m) => m.role === "assistant" && m.stopReason === "error").map((m) => (m.role === "assistant" ? m.content : [])),
    [],
    "the failed summary must not be stored",
  );
  assert.deepEqual(
    sent.filter((m) => m.role === "assistant" && m.content.length === 0).map((m) => m.role),
    [],
    "the failed summary must not be sent to the provider",
  );
});

test("a tool that throws before returning a promise becomes a tool error", async () => {
  const { agent, faux, store } = await harness();
  const s = await agent.createSession({ mode: "auto" });
  faux.setResponses([fauxAssistantMessage([fauxToolCall("explode", {})], { stopReason: "toolUse" }), fauxAssistantMessage("after the explosion")]);
  const events = collect(agent, s.id);
  const throwing: ToolSpec = {
    tool: { name: "explode", description: "throws before returning a promise", parameters: { type: "object", properties: {} } },
    needsApproval: () => false,
    run: () => {
      throw new Error("thrown before a promise");
    },
  };
  await agent.send(s.id, "explode", { extraTools: [throwing] });
  assert.deepEqual(
    events.filter((e) => e.type === "error"),
    [],
    "the turn must not fail",
  );
  const result = store.messages(s.id).find((m) => m.message.role === "toolResult")?.message;
  assert.equal(result?.role === "toolResult" ? result.isError : false, true);
  assert.match(result?.role === "toolResult" && result.content[0]?.type === "text" ? result.content[0].text : "", /thrown before a promise/);
  assert.equal(faux.state.callCount, 2, "the model must get the tool error and answer");
});

test("a stream that fails after text was shown is not restarted", async () => {
  const { agent, faux } = await harness();
  const s = await agent.createSession({});
  faux.setResponses([fauxAssistantMessage("half an answer", { stopReason: "error", errorMessage: "503: overloaded" }), fauxAssistantMessage("unreachable")]);
  const events = collect(agent, s.id);
  await agent.send(s.id, "hi");
  assert.equal(events.filter((e) => e.type === "error").length, 1);
  assert.equal(faux.state.callCount, 1);
});

test("cancelling while waiting to retry ends the turn as cancelled", async () => {
  const { agent, faux } = await harness({ retryBaseMs: 30_000 });
  const s = await agent.createSession({});
  const asked = Promise.withResolvers<void>();
  faux.setResponses([
    () => {
      asked.resolve();
      return fauxAssistantMessage([], { stopReason: "error", errorMessage: "503: overloaded" });
    },
  ]);
  const events = collect(agent, s.id);
  const done = agent.send(s.id, "hi");
  await asked.promise;
  setImmediate(() => agent.cancel(s.id));
  await done;
  assert.ok(events.some((e) => e.type === "cancelled"));
  assert.deepEqual(events.filter((e) => e.type === "error"), []);
});

test("an image the model refuses is dropped so the session goes on", async () => {
  const { agent, faux } = await harness();
  const s = await agent.createSession({ mode: "auto" });
  const snapshot: ToolSpec = {
    tool: { name: "snapshot", description: "an image", parameters: { type: "object", properties: {} } },
    needsApproval: () => false,
    run: async () => ({ content: [{ type: "image", data: "AAAA", mimeType: "image/png" }], isError: false }),
  };
  let sent = "";
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("snapshot", {})], { stopReason: "toolUse" }),
    fauxAssistantMessage([], { stopReason: "error", errorMessage: "400: Could not process image" }),
    (context: { messages: readonly Message[] }) => {
      sent = JSON.stringify(context.messages);
      return fauxAssistantMessage("moving on");
    },
  ]);
  const events = collect(agent, s.id);
  await agent.send(s.id, "look", { extraTools: [snapshot] });
  assert.deepEqual(events.filter((e) => e.type === "error"), []);
  assert.match(sent, /could not read this image/);
  assert.doesNotMatch(sent, /AAAA/);
});

test("a truncated tool call cannot write a partially generated document", async () => {
  const { agent, faux, workspace } = await harness();
  const s = await agent.createSession({ mode: "auto" });
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("fs", { action: "write", path: "partial.txt", content: "incomplete" })], { stopReason: "length" }),
    fauxAssistantMessage("the request was cut short"),
  ]);
  await agent.send(s.id, "write the complete report");
  await assert.rejects(workspace.read("partial.txt"), /ENOENT/);
});
