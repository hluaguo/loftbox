import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { accountCatalog, contextWindow, gatewayCatalog, matchModel, parseGatewayModels } from "../src/models.ts";

const base = { LOFT_CLAUDE_EXECUTABLE: "/fixture/claude" };

test("gateway sign-in is recognised by the gateway key alone", () => {
  assert.equal(loadConfig(base).gateway, undefined);
  assert.equal(loadConfig({ ...base, LOFT_MODELS_FILE: "/fixture/models.json" }).gateway, undefined);
  assert.deepEqual(loadConfig({ ...base, LOFT_GATEWAY_KEY: "k", LOFT_MODELS_FILE: "/fixture/models.json" }).gateway, { modelsFile: "/fixture/models.json", defaultModel: "" });
  assert.throws(() => loadConfig({}), /LOFT_CLAUDE_EXECUTABLE/);
  assert.throws(() => loadConfig({ ...base, LOFT_GATEWAY_KEY: "k" }), /LOFT_MODELS_FILE/);
});

test("only models served through the Messages API are offered, under their configured names", () => {
  const models = parseGatewayModels(
    JSON.stringify([
      { id: "a", name: " ", api: "anthropic-messages", contextWindow: 10 },
      { id: "b", name: "Bee", description: "Quick", api: "anthropic-messages" },
      { id: "c", api: "openai-responses" },
      { api: "anthropic-messages" },
    ]),
  );
  assert.deepEqual(models, [
    { id: "a", name: "a", description: undefined, contextWindow: 10 },
    { id: "b", name: "Bee", description: "Quick" },
  ]);
  assert.throws(() => parseGatewayModels("{}"), /array/);
});

test("a workspace without a compatible model says so", async () => {
  await assert.rejects(gatewayCatalog({ modelsFile: "/fixture/does-not-exist.json", defaultModel: "" }), /ENOENT/);
});

test("the account's recommended model is kept even when a named one resolves to the same model", () => {
  const catalog = accountCatalog([
    { value: "default", resolvedModel: "big-1[1m]", displayName: "Default", description: "" },
    { value: "big", resolvedModel: "big-1", displayName: "Big", description: "" },
    { value: "big[1m]", resolvedModel: "big-1[1m]", displayName: "Big 1M", description: "" },
  ]);
  assert.equal(catalog.preferred, "default");
  assert.equal(matchModel(catalog, "big-1[1m]")?.id, "big[1m]");
  assert.equal(matchModel(catalog, "big-1")?.id, "big");
  assert.equal(matchModel(catalog, "unknown"), undefined);
  assert.equal(matchModel(catalog, "big-1[1m]", catalog.models[0])?.id, "default");
  assert.equal(contextWindow(catalog.models[0]), 1_000_000);
  assert.equal(contextWindow(catalog.models[1]), undefined);
});
