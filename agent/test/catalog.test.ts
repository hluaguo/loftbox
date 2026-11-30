import assert from "node:assert/strict";
import { test } from "node:test";

import { getBuiltinModels, getBuiltinProviders } from "@earendil-works/pi-ai/providers/all";

import { describeModels } from "../src/catalog.ts";
import { parseModels, toPiModel, type GatewayModel } from "../src/models.ts";

const served = new Set(["openai-completions", "openai-responses", "anthropic-messages"]);
const builtin = getBuiltinProviders().flatMap((provider) => getBuiltinModels(provider).filter((m) => served.has(m.api)));

const listed = (models: readonly object[]): GatewayModel[] =>
  parseModels(JSON.stringify(models.map((m) => ({ ...m, baseUrl: "http://gateway.internal", contextWindow: 1000, maxTokens: 100, compat: undefined, reasoning: undefined, input: undefined }))));

test("every served pi-ai model is found, and the agent agrees with pi-ai on reasoning and images", async () => {
  assert.ok(builtin.length > 1000);
  const described = await describeModels(listed(builtin));
  const wrong = described.filter((m, i) => {
    const model = toPiModel(m);
    const source = builtin[i];
    return model.reasoning !== source?.reasoning || model.input.includes("image") !== source.input.includes("image");
  });
  assert.deepEqual(wrong.map((m) => `${m.provider}/${m.id}`), []);
});

test("the gateway stays the only endpoint and no setting names another model", async () => {
  for (const m of await describeModels(listed(builtin))) {
    const model = toPiModel(m);
    assert.equal(model.baseUrl, "http://gateway.internal");
    assert.equal(model.provider, "loftbox");
    assert.equal(model.headers, undefined);
    assert.ok(!("allowedFallbackModels" in (model.compat ?? {})), `${m.id} would ask the provider for another model`);
  }
});

test("an operator's capabilities win over pi-ai's, field by field", async () => {
  const source = builtin.find((m) => m.reasoning && m.input.includes("image"));
  assert.ok(source);
  const [described] = await describeModels(listed([{ ...source, capabilities: { reasoning: false } }]));
  assert.ok(described);
  assert.equal(toPiModel(described).reasoning, false);
  assert.ok(toPiModel(described).input.includes("image"));
});

test("a model pi-ai does not know keeps the plain defaults", async () => {
  for (const provider of ["vllm", "__proto__", "constructor", "../openai"]) {
    const [described] = await describeModels(listed([{ id: "local", provider, api: "openai-completions" }]));
    assert.ok(described);
    assert.equal(described.capabilities, undefined);
    assert.equal(toPiModel(described).reasoning, false);
  }
});
