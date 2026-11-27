import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";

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

test("ask_user returns the user's answer to the model", async () => {
  const { agent, faux, store } = await harness();
  const s = await agent.createSession({});
  faux.setResponses([fauxAssistantMessage([fauxToolCall("ask_user", { question: "which colour?" })], { stopReason: "toolUse" }), fauxAssistantMessage("blue it is")]);
  const question = next(agent, s.id, "question");
  const done = agent.send(s.id, "pick");
  const event = await question;
  assert.equal(event.type === "question" && event.question, "which colour?");
  agent.answer(s.id, event.type === "question" ? event.callId : "", "blue");
  await done;
  const result = store.messages(s.id).find((m) => m.message.role === "toolResult")?.message;
  assert.deepEqual(result?.role === "toolResult" && result.content, [{ type: "text", text: "blue" }]);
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
  faux.setResponses([fauxAssistantMessage([fauxToolCall("ask_user", { question: "?" })], { stopReason: "toolUse" }), fauxAssistantMessage("ok")]);
  const question = next(agent, s.id, "question");
  const done = agent.send(s.id, "one");
  const event = await question;
  assert.throws(() => agent.send(s.id, "two"), /already running/);
  agent.answer(s.id, event.type === "question" ? event.callId : "", "x");
  await done;
});

test("computer screenshots reach the model as images", async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`data: ${JSON.stringify({ success: true, image_data: "aW1n", format: "png" })}\n\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const { agent, faux, store } = await harness({ cuaUrl: `http://127.0.0.1:${port}` });
  const s = await agent.createSession({});
  faux.setResponses([fauxAssistantMessage([fauxToolCall("computer", { action: "screenshot" })], { stopReason: "toolUse" }), fauxAssistantMessage("seen")]);
  await agent.send(s.id, "look");
  server.close();
  const result = store.messages(s.id).find((m) => m.message.role === "toolResult")?.message;
  assert.deepEqual(result?.role === "toolResult" && result.content, [{ type: "image", data: "aW1n", mimeType: "image/png" }]);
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
