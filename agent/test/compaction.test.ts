import assert from "node:assert/strict";
import { test } from "node:test";

import { fauxAssistantMessage, fauxText, fauxToolCall, type Context, type FauxResponseStep, type Message } from "@earendil-works/pi-ai";

import type { ToolSpec } from "../src/tools/index.ts";
import { collect, harness } from "./helpers.ts";

const summaryAsk = /Summarize the conversation so far/;

function textOf(message: Message | undefined): string {
  if (message === undefined || message.role === "system") return "";
  if (typeof message.content === "string") return message.content;
  return message.content.map((b) => (b.type === "text" ? b.text : "")).join("\n");
}

function notes(size: number): ToolSpec {
  return {
    tool: { name: "notes", description: "returns notes", parameters: { type: "object", properties: {} } },
    needsApproval: () => false,
    run: async () => ({ content: [{ type: "text", text: "n".repeat(size) }], isError: false }),
  };
}

function responder(steps: number, seen: { summaries: Message[][]; turns: Message[][] }): FauxResponseStep[] {
  let calls = 0;
  const step = (context: Context) => {
    if (summaryAsk.test(textOf(context.messages.at(-1)))) {
      seen.summaries.push([...context.messages]);
      return fauxAssistantMessage(`SUMMARY ${seen.summaries.length}`);
    }
    seen.turns.push([...context.messages]);
    calls += 1;
    return calls > steps ? fauxAssistantMessage([fauxText("finished")]) : fauxAssistantMessage([fauxToolCall("notes", {}, { id: `call-${calls}` })], { stopReason: "toolUse" });
  };
  return Array.from({ length: steps * 2 + 2 }, () => step);
}

function assertPairs(messages: readonly Message[], where: string): void {
  const calls = new Set<string>();
  for (const message of messages) {
    if (message.role === "assistant") for (const b of message.content) if (b.type === "toolCall") calls.add(b.id);
    if (message.role === "toolResult") assert.ok(calls.has(message.toolCallId), `${where}: tool result ${message.toolCallId} has no call`);
  }
}

test("one long prompt is compacted while it runs and keeps the request", async () => {
  const { agent, faux, store } = await harness({ contextWindow: 4000, keepRecent: 4 });
  const s = await agent.createSession({ mode: "auto" });
  const seen = { summaries: [] as Message[][], turns: [] as Message[][] };
  faux.setResponses(responder(25, seen));
  const events = collect(agent, s.id);
  await agent.send(s.id, "collect every note", { extraTools: [notes(1200)] });

  assert.deepEqual(events.filter((e) => e.type === "error"), []);
  assert.ok(seen.summaries.length > 1, `compaction ran ${seen.summaries.length} times`);
  assert.ok(seen.summaries.length < 20, `compaction ran ${seen.summaries.length} times for 26 requests`);
  const visible = store.messages(s.id).map((m) => m.message);
  assert.ok(visible.length < 16, `${visible.length} messages are still visible`);
  assert.equal(textOf(visible.at(-1)), "finished");
  for (const [i, turn] of seen.turns.entries()) {
    assertPairs(turn, `request ${i}`);
    assert.ok(turn.some((m) => m.role === "user" && /collect every note/.test(textOf(m))), `request ${i} lost the user's request`);
    assert.ok(JSON.stringify(turn).length / 4 < 5000, `request ${i} is ${JSON.stringify(turn).length} characters`);
  }
  const first = textOf(visible[0]);
  assert.equal(first.match(/Summary of the earlier conversation/g)?.length, 1, "an earlier summary is not carried next to a newer one");
});

test("a large tool result triggers compaction before the next request", async () => {
  const { agent, faux } = await harness({ contextWindow: 8000, keepRecent: 2 });
  const s = await agent.createSession({ mode: "auto" });
  const seen = { summaries: [] as Message[][], turns: [] as Message[][] };
  faux.setResponses(responder(3, seen));
  await agent.send(s.id, "read them", { extraTools: [notes(8000)] });
  assert.ok(seen.summaries.length > 0, "compaction never ran");
  for (const turn of seen.turns) assert.ok(JSON.stringify(turn).length < 8000 * 3.5, `a request carried ${JSON.stringify(turn).length} characters`);
});

test("a result larger than the window is clipped for the summary so the session can continue", async () => {
  const { agent, faux } = await harness({ contextWindow: 2000 });
  const s = await agent.createSession({ mode: "auto" });
  const refuse = fauxAssistantMessage([], { stopReason: "error", errorMessage: "400: prompt is too long: 9000 tokens > 2000 maximum" });
  faux.setResponses([fauxAssistantMessage([fauxToolCall("notes", {})], { stopReason: "toolUse" }), refuse, refuse]);
  await agent.send(s.id, "read it", { extraTools: [notes(30_000)] });

  const seen = { summaries: [] as Message[][], turns: [] as Message[][] };
  faux.setResponses(responder(0, seen));
  const events = collect(agent, s.id);
  await agent.send(s.id, "continue", { extraTools: [notes(10)] });
  assert.deepEqual(events.filter((e) => e.type === "error"), []);
  assert.equal(seen.summaries.length, 1);
  assert.ok(JSON.stringify(seen.summaries[0]).length < 12_000, `the summary request is ${JSON.stringify(seen.summaries[0]).length} characters`);
  assert.ok(JSON.stringify(seen.turns[0]).length < 12_000);
});

test("usage reports the tokens in context, and compaction does not count cost twice", async () => {
  const { agent, faux, store } = await harness({ contextWindow: 4000, keepRecent: 4 });
  const s = await agent.createSession({ mode: "auto" });
  const seen = { summaries: [] as Message[][], turns: [] as Message[][] };
  faux.setResponses(responder(25, seen));
  const events = collect(agent, s.id);
  await agent.send(s.id, "collect every note", { extraTools: [notes(1200)] });
  const usages = events.flatMap((e) => (e.type === "usage" ? [e] : []));
  for (const u of usages) assert.ok(u.contextTokens <= 4000, `context reported as ${u.contextTokens} of 4000`);
  assert.ok(usages.some((u) => u.contextTokens > 1000));

  const billed = events.flatMap((e) => (e.type === "message" && e.message.role === "assistant" ? [e.message.usage] : []));
  const total = store.usage(s.id);
  assert.equal(total.output, billed.reduce((sum, u) => sum + u.output, 0));
});
