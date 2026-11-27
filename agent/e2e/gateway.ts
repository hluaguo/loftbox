import assert from "node:assert/strict";
import path from "node:path";

import { Agent, type AgentEvent } from "../src/agent.ts";
import { readRuntimeFile, Workspace } from "../src/confined/index.ts";
import { gatewayModels, parseModels } from "../src/models.ts";
import { Store } from "../src/store.ts";
import { Cua } from "../src/tools/computer.ts";

const dir = process.env["LOFT_E2E_DIR"];
if (dir === undefined) throw new Error("LOFT_E2E_DIR is required");

const key = (await readRuntimeFile(path.join(dir, "key.txt"))).trim();
const list = parseModels(await readRuntimeFile(path.join(dir, "models.json")));
assert.deepEqual(list.map((m) => m.api).toSorted(), ["anthropic-messages", "openai-completions", "openai-responses"]);

const store = new Store(":memory:");
const agent = new Agent({ store, models: gatewayModels(list, key), modelList: list, workspace: new Workspace(dir), cua: new Cua("http://127.0.0.1:9", 1000) });

for (const model of list) {
  const session = await agent.createSession({ model: model.id, mode: "auto" });
  const errors: string[] = [];
  agent.subscribe(session.id, (e: AgentEvent) => {
    if (e.type === "error") errors.push(e.message);
  });
  await agent.send(session.id, "call a tool, then answer");
  await agent.send(session.id, "repeat the same prefix");
  const messages = store.messages(session.id).map((m) => m.message);
  assert.deepEqual(errors, [], `${model.api}: errors`);
  assert.deepEqual(
    messages.map((m) => (m.role === "assistant" ? `assistant:${m.stopReason}` : m.role)),
    ["user", "assistant:toolUse", "toolResult", "assistant:stop", "user", "assistant:stop"],
    `${model.api}: conversation shape`,
  );
  const last = messages.at(-1);
  assert.ok(last?.role === "assistant" && last.usage.cacheRead > 0, `${model.api}: repeated prefix reports cache-read tokens`);
  process.stdout.write(`${model.api}: tool call, tool result and cached follow-up ok\n`);
}
store.close();
