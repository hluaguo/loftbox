import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, rm, stat } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";

import { deepSeekConversation } from "../e2e/deepseek.ts";
import { deepSeekAcpConversation } from "../e2e/deepseek-acp.ts";
import { sumUsage } from "../e2e/deepseek-common.ts";
import { deepSeekFixture, smokeFixtureTurns } from "./fixtures/deepseek.ts";
import type { GatewayModel } from "../src/models.ts";
import { tempDir } from "./helpers.ts";

function model(baseUrl: string): GatewayModel {
  return {
    id: "deepseek-flash", name: "DeepSeek Flash", api: "openai-completions", baseUrl,
    contextWindow: 1_000_000, maxTokens: 384_000,
    cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
  };
}

test("DeepSeek smoke runs bounded gateway streams, approved ACP file write, replay and follow-up", async () => {
  const server = await deepSeekFixture(smokeFixtureTurns);
  const dir = await tempDir("loft-deepseek-smoke-");
  try {
    const models = [model(server.baseUrl)];
    const direct = await deepSeekConversation(models, "loft-key");
    const acp = await deepSeekAcpConversation(models, "loft-key", dir);
    const usage = sumUsage(direct, acp);
    const { requests } = server;
    assert.equal(requests.length, 5);
    for (const request of requests) {
      assert.equal(request.url, "/v1/chat/completions");
      assert.equal(request.authorization, "Bearer loft-key");
      assert.equal(request.body["model"], "deepseek-flash");
      assert.equal(request.body["stream"], true);
      assert.equal(request.body["max_tokens"], 128);
      assert.equal(request.body["max_completion_tokens"], undefined);
      assert.equal(request.body["store"], undefined);
      assert.deepEqual(request.body["thinking"], { type: "disabled" });
    }
    assert.equal(requests[0]?.body["tool_choice"], "required");
    assert.equal(requests[1]?.body["tool_choice"], "none");
    const messages = requests[1]?.body["messages"] as { role: string; content: string; tool_call_id?: string }[];
    assert.deepEqual(messages.at(-1), { role: "tool", content: "LOFTBOX_SMOKE_OK", tool_call_id: "call_smoke_result" });
    assert.deepEqual(requests[2]?.body["tool_choice"], { type: "function", function: { name: "fs" } });
    assert.equal(requests[3]?.body["tool_choice"], "none");
    assert.equal(requests[4]?.body["tool_choice"], "none");
    const afterWrite = requests[3]?.body["messages"] as { role: string; content: string; tool_call_id?: string }[];
    assert.deepEqual(afterWrite.at(-1), { role: "tool", content: "wrote smoke.txt", tool_call_id: "call_fs" });
    const followup = requests[4]?.body["messages"] as { role: string; content: string; tool_call_id?: string }[];
    assert.ok(followup.some((message) => message.role === "tool" && message.content === "wrote smoke.txt"));
    assert.equal(await readFile(path.join(dir, "workspace", "smoke.txt"), "utf8"), "LOFTBOX_SMOKE_SESSION_OK");
    assert.equal(usage.input, 202);
    assert.equal(usage.output, 40);
    assert.equal(usage.cacheRead, 48);
    assert.equal(usage.cacheWrite, 0);
    assert.ok(Math.abs(usage.costUsd - (202 * 0.3 + 40 * 1.2 + 48 * 0.006) / 1e6) < 1e-12);
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

for (const unwanted of [
  { call: "shell", args: { command: "touch unexpected.txt" } },
  { call: "fs", args: { action: "write", path: "unexpected.txt", content: "not approved" } },
]) {
  test(`DeepSeek ACP smoke rejects an unexpected ${unwanted.call} action`, async () => {
    const server = await deepSeekFixture([unwanted, { text: "Action denied." }]);
    const dir = await tempDir("loft-deepseek-deny-");
    try {
      await assert.rejects(deepSeekAcpConversation([model(server.baseUrl)], "loft-key", dir), { message: "ACP smoke expected exactly one approved synthetic file write" });
      await assert.rejects(stat(path.join(dir, "workspace", "unexpected.txt")), { code: "ENOENT" });
      assert.equal(server.requests.length, 2);
    } finally {
      await server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
}

test("DeepSeek smoke fails without displaying the provider error body", async () => {
  let calls = 0;
  const server = createServer((req, res) => {
    calls++;
    req.resume();
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "Invalid key: fixture-private-credential" } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    await assert.rejects(deepSeekConversation([model(`http://127.0.0.1:${port}/v1`)], "loft-key"), { message: "DeepSeek tool-call stream failed" });
    assert.equal(calls, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
