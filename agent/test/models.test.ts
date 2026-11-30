import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { Agent } from "../src/agent.ts";
import { Workspace } from "../src/confined/index.ts";
import { gatewayModels, parseModels, providerId, toPiModel } from "../src/models.ts";
import { Store } from "../src/store.ts";
import { tempDir } from "./helpers.ts";

const entry = { id: "claude-x", api: "anthropic-messages", baseUrl: "http://gateway.internal", contextWindow: 200000, maxTokens: 64000, cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } };

test("models come only from the models file", async () => {
  const list = parseModels(JSON.stringify([entry]));
  assert.equal(list[0]?.api, "anthropic-messages");
  const models = gatewayModels(list, "loft-key");
  const model = models.getModel(providerId, "claude-x");
  assert.ok(model);
  assert.equal(model.baseUrl, "http://gateway.internal");
  const auth = await models.getAuth(model);
  assert.equal(auth?.auth.apiKey, "loft-key");
});

test("a model carries the admin's display name and falls back to its id", () => {
  const [plain, named] = parseModels(
    JSON.stringify([entry, { ...entry, id: "claude-y", name: "Loft Everyday", description: "General work" }]),
  );
  assert.equal(plain?.name, "claude-x");
  assert.equal(plain?.description, undefined);
  assert.equal(named?.name, "Loft Everyday");
  assert.equal(named?.description, "General work");
  assert.ok(named);
  assert.ok(plain);
  assert.equal(toPiModel(named).name, "Loft Everyday");
  assert.equal(toPiModel(plain).name, "claude-x");
});

test("malformed models files are refused", () => {
  assert.throws(() => parseModels("[]"), /non-empty/);
  assert.throws(() => parseModels(JSON.stringify([{ ...entry, api: "google-generative-ai" }])), /served api/);
  assert.throws(() => parseModels(JSON.stringify([{ ...entry, contextWindow: "big" }])), /contextWindow/);
});

const capable = (api: string, capabilities: unknown) => {
  const [model] = parseModels(JSON.stringify([{ ...entry, api, capabilities }]));
  assert.ok(model);
  return toPiModel(model);
};

test("reasoning, inputs and thinking levels come from the models file", () => {
  const model = capable("anthropic-messages", { reasoning: true, input: ["text"], thinkingLevelMap: { off: null }, compat: { forceAdaptiveThinking: true } });
  assert.equal(model.reasoning, true);
  assert.deepEqual(model.input, ["text"]);
  assert.deepEqual(model.thinkingLevelMap, { off: null });
  assert.deepEqual(model.compat, { forceAdaptiveThinking: true });
});

test("a model without capabilities keeps reasoning off and accepts images", () => {
  const model = capable("openai-completions", undefined);
  assert.equal(model.reasoning, false);
  assert.deepEqual(model.input, ["text", "image"]);
  assert.deepEqual(model.compat, { supportsDeveloperRole: false, supportsReasoningEffort: false });
});

for (const { api, capabilities, expected } of [
  { api: "anthropic-messages", capabilities: { reasoning: true }, expected: /"thinking":\{"type":"enabled"/ },
  { api: "anthropic-messages", capabilities: { reasoning: true, compat: { forceAdaptiveThinking: true } }, expected: /"thinking":\{"type":"adaptive"[^}]*\}.*"effort":"medium"|"effort":"medium".*"thinking":\{"type":"adaptive"/ },
  { api: "openai-responses", capabilities: { reasoning: true }, expected: /"reasoning":\{"effort":"medium"/ },
  { api: "openai-completions", capabilities: { reasoning: true }, expected: /"reasoning_effort":"medium"/ },
  { api: "openai-completions", capabilities: { reasoning: true, thinkingLevelMap: { minimal: null, low: null, medium: null } }, expected: /"reasoning_effort":"high"/ },
]) {
  test(`${api} with ${JSON.stringify(capabilities)} asks the provider to think`, async () => {
    assert.match(await requestFor(api, capabilities), expected);
  });
}

test("a model that does not reason is never asked to", async () => {
  for (const api of ["anthropic-messages", "openai-responses", "openai-completions"]) {
    assert.doesNotMatch(await requestFor(api, undefined), /reasoning_effort|"effort"|"type":"(enabled|adaptive)"/);
  }
});

test("an image is not sent to a model that only reads text", async () => {
  const picture = [{ type: "text" as const, text: "look" }, { type: "image" as const, data: "QUJDRA==", mimeType: "image/png" }];
  assert.match(await requestFor("openai-completions", undefined, picture), /QUJDRA==/);
  assert.doesNotMatch(await requestFor("openai-completions", { input: ["text"] }, picture), /QUJDRA==/);
});

async function requestFor(api: string, capabilities: unknown, prompt: Parameters<Agent["send"]>[1] = "think"): Promise<string> {
  let body = "";
  const server = createServer((req, res) => {
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    req.on("end", () => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const store = new Store(":memory:");
  try {
    const { port } = server.address() as AddressInfo;
    const list = parseModels(JSON.stringify([{ ...entry, api, baseUrl: `http://127.0.0.1:${port}`, capabilities }]));
    const agent = new Agent({ store, models: gatewayModels(list, "loft-key"), modelList: list, workspace: new Workspace(await tempDir("loft-models-")) });
    const session = await agent.createSession({});
    await agent.send(session.id, prompt);
    return body;
  } finally {
    store.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
