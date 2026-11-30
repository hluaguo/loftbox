import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";

import { Agent, type AgentEvent } from "../src/agent.ts";
import { Workspace } from "../src/confined/index.ts";
import { gatewayModels } from "../src/models.ts";
import { Store } from "../src/store.ts";
import { smokeContext } from "./common.ts";

const { dir, key, models: list } = await smokeContext();
assert.deepEqual(list.map((m) => m.api).toSorted(), ["anthropic-messages", "openai-completions", "openai-responses"]);

const workspace = new Workspace(path.join(dir, "workspace"));
await mkdir(workspace.root, { mode: 0o700 });
const store = new Store(":memory:");
const agent = new Agent({ store, models: gatewayModels(list, key), modelList: list, workspace });

for (const model of list) {
  const session = await agent.createSession({ model: model.id, mode: "auto" });
  const errors: string[] = [];
  agent.subscribe(session.id, (e: AgentEvent) => {
    if (e.type === "error") errors.push(e.message);
  });
  await agent.send(session.id, 'List the empty workspace [stub-tool:fs] [stub-args:{"action":"list","path":"."}]');
  await agent.send(session.id, "repeat the same prefix");
  const messages = store.messages(session.id).map((m) => m.message);
  assert.deepEqual(errors, [], `${model.api}: errors`);
  assert.deepEqual(
    messages.map((m) => (m.role === "assistant" ? `assistant:${m.stopReason}` : m.role)),
    ["user", "assistant:toolUse", "toolResult", "assistant:stop", "user", "assistant:stop"],
    `${model.api}: conversation shape`,
  );
  const result = messages[2];
  assert.ok(result?.role === "toolResult" && !result.isError && result.content.some((part) => part.type === "text" && part.text === "(empty)"),
    `${model.api}: fixture tool listed an empty isolated workspace`);
  const last = messages.at(-1);
  assert.ok(last?.role === "assistant" && last.usage.cacheRead > 0, `${model.api}: repeated prefix reports cache-read tokens`);
  process.stdout.write(`${model.api}: tool call, tool result and cached follow-up ok\n`);
}
store.close();
