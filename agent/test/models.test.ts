import assert from "node:assert/strict";
import { test } from "node:test";

import { gatewayModels, parseModels, providerId } from "../src/models.ts";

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

test("malformed models files are refused", () => {
  assert.throws(() => parseModels("[]"), /non-empty/);
  assert.throws(() => parseModels(JSON.stringify([{ ...entry, api: "google-generative-ai" }])), /served api/);
  assert.throws(() => parseModels(JSON.stringify([{ ...entry, contextWindow: "big" }])), /contextWindow/);
});
