import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { profileEnvironment } from "../e2e/third-party.ts";
import type { GatewayModel } from "../src/models.ts";

const profile = {
  package: "/nix/store/fixture-agent",
  command: ["loft-claude"],
  label: "Claude Code",
  env: {
    ANTHROPIC_API_KEY: "${LOFT_GATEWAY_KEY}",
    ANTHROPIC_BASE_URL: "${LOFT_GATEWAY_URL}",
    ANTHROPIC_MODEL: "${LOFT_DEFAULT_MODEL}",
  },
  userEnv: { DISABLE_AUTOUPDATER: "1" },
};

const model: GatewayModel = {
  id: "fixture-model",
  name: "Fixture",
  api: "anthropic-messages",
  baseUrl: "http://127.0.0.1:12345",
  contextWindow: 100,
  maxTokens: 10,
  cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
};

test("third-party smoke starts with isolated homes and never inherits account credentials", () => {
  const old = process.env["ANTHROPIC_API_KEY"];
  process.env["ANTHROPIC_API_KEY"] = "fixture-personal-key";
  try {
    const root = "/tmp/loftdev-fixture";
    const workspace = path.join(root, "workspace");
    const user = profileEnvironment(profile, root, workspace);
    assert.equal(user["ANTHROPIC_API_KEY"], undefined);
    assert.equal(user["LOFT_GATEWAY_KEY"], undefined);
    assert.equal(user["HOME"], path.join(root, "home"));
    assert.equal(user["CODEX_HOME"], path.join(root, "home", "codex"));
    assert.equal(user["DISABLE_AUTOUPDATER"], "1");
    const gateway = profileEnvironment(profile, root, workspace, { model, key: "fixture-virtual-key", modelsFile: "/tmp/loftdev-fixture/models.json" });
    assert.equal(gateway["ANTHROPIC_API_KEY"], "fixture-virtual-key");
    assert.equal(gateway["ANTHROPIC_BASE_URL"], model.baseUrl);
    assert.equal(gateway["ANTHROPIC_MODEL"], model.id);
    assert.equal(gateway["LOFT_GATEWAY_KEY"], "fixture-virtual-key");
    assert.equal(gateway["LOFT_MODELS_FILE"], "/tmp/loftdev-fixture/models.json");
    assert.equal(user["LOFT_MODELS_FILE"], undefined);
    assert.throws(() => profileEnvironment(profile, root, workspace, { model: { ...model, baseUrl: "https://fixture.invalid" }, key: "fixture-virtual-key", modelsFile: "" }), /loopback gateway/);
  } finally {
    if (old === undefined) delete process.env["ANTHROPIC_API_KEY"];
    else process.env["ANTHROPIC_API_KEY"] = old;
  }
});
