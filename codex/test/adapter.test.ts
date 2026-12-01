import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { client, type ClientContext, type CreateElicitationRequest, type RequestPermissionRequest, type SessionUpdate } from "@agentclientprotocol/sdk";
import { createServer } from "../src/acp.ts";
import { accountCancelMethod, accountLogoutMethod, accountReadMethod, accountUpdatedMethod, deviceMethod, usageWindows } from "../src/accounts.ts";
import { appServerArgs, loadConfig } from "../src/config.ts";
import type { AppServer, Rpc } from "../src/process.ts";
import { object, type ObjectValue } from "../src/wire.ts";

type Handlers = ConstructorParameters<typeof AppServer>[1];

class FakeNative implements Rpc {
  readonly ready = Promise.resolve();
  readonly ended = Promise.withResolvers<void>();
  readonly closed = this.ended.promise;
  readonly handlers: Handlers;
  readonly cwd: string;
  readonly calls: { method: string; params: ObjectValue }[] = [];
  readonly turnStarted = Promise.withResolvers<void>();
  signedIn = false;
  usageFails = false;
  turnStartFails = false;
  closeCount = 0;
  turn: (() => Promise<void>) | undefined;

  constructor(cwd: string, handlers: Handlers) {
    this.cwd = cwd;
    this.handlers = handlers;
  }

  async call(method: string, params: ObjectValue = {}): Promise<ObjectValue> {
    this.calls.push({ method, params });
    switch (method) {
      case "account/read":
        return { account: this.signedIn ? { type: "chatgpt", email: "user@example.test", planType: "plus", workspaceName: "Personal", accessToken: "fixture-sensitive" } : null, requiresOpenaiAuth: true };
      case "account/rateLimits/read":
        if (this.usageFails) throw new Error("fixture usage failed");
        return { rateLimits: { primary: { usedPercent: 33, windowDurationMins: 300, resetsAt: 1796000000 }, secondary: { usedPercent: 85, windowDurationMins: 10080 } }, rawToken: "fixture-sensitive" };
      case "account/login/start":
        return { type: "chatgptDeviceCode", loginId: "login-1", verificationUrl: "https://auth.openai.com/codex/device", userCode: "ABCD-1234" };
      case "account/login/cancel":
        return { status: "canceled" };
      case "account/logout":
        this.signedIn = false;
        return {};
      case "model/list":
        return params["cursor"] === "page-2" ? { data: [{ model: "second", displayName: "Second" }], nextCursor: null } : {
          data: [{ model: "native-model", displayName: "Native", isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }], defaultReasoningEffort: "medium" }, { model: "hidden", hidden: true }],
          nextCursor: "page-2",
        };
      case "thread/settings/update":
        return {};
      case "thread/start":
        return { thread: { id: "thread-1", cwd: this.cwd }, model: params["model"] };
      case "thread/list":
        return { data: [{ id: "thread-1", cwd: this.cwd, preview: "Saved", updatedAt: 1796000000 }, { id: "other", cwd: "/other" }, { id: "child", cwd: this.cwd, parentThreadId: "thread-1" }], nextCursor: "page" };
      case "thread/read":
        return { thread: { id: params["threadId"], cwd: params["threadId"] === "other" ? "/other" : this.cwd, historyMode: "paginated", model: "fixture-deep" } };
      case "thread/resume":
        return { thread: { id: params["threadId"], cwd: this.cwd }, model: params["model"] };
      case "thread/turns/list":
        return params["cursor"] === "more" ? { data: [{ items: [{ id: "a2", type: "agentMessage", text: "Second page" }] }] } : {
          data: [{ items: [{ id: "u1", type: "userMessage", content: [{ type: "text", text: "Old prompt" }] }, { id: "a1", type: "agentMessage", text: "Old reply" }] }],
          nextCursor: "more",
        };
      case "turn/start":
        if (this.turnStartFails) throw new Error("Codex did not answer turn/start.");
        await this.notify("turn/started", { turn: { id: "turn-1" } });
        this.turnStarted.resolve();
        await this.turn?.();
        return { turn: { id: "turn-1" } };
      case "turn/interrupt":
        await this.notify("turn/completed", { turn: { id: "turn-1", status: "interrupted" } });
        return {};
      default:
        throw new Error("Unexpected RPC " + method);
    }
  }

  notify(method: string, params: ObjectValue): Promise<void> {
    return this.handlers.notification(method, { threadId: "thread-1", turnId: "turn-1", ...params });
  }

  request(method: string, params: ObjectValue): Promise<unknown> {
    return this.handlers.request(method, { threadId: "thread-1", turnId: "turn-1", ...params });
  }

  flush(): Promise<void> {
    return Promise.resolve();
  }

  async close(): Promise<void> {
    this.closeCount++;
    this.handlers.close(new Error("Fixture closed."));
    this.ended.resolve();
  }
}

type Harness = {
  agent: ClientContext;
  native: FakeNative;
  cwd: string;
  updates: SessionUpdate[];
  permission: RequestPermissionRequest[];
  authorization: ReturnType<typeof Promise.withResolvers<CreateElicitationRequest>>;
  completed: string[];
  accountUpdates: unknown[];
};

async function withAgent(gateway: boolean, run: (h: Harness) => Promise<void>) {
  const cwd = await mkdtemp(path.join(tmpdir(), "loft-codex-test-"));
  const modelsFile = path.join(cwd, "models.json");
  await writeFile(modelsFile, JSON.stringify([
    { id: "fixture-claude", api: "anthropic-messages" },
    { id: "fixture-fast", api: "openai-responses" },
    { id: "fixture-deep", name: "Entitled deep model", api: "openai-responses" },
  ]));
  const config = loadConfig({
    HOME: cwd, LOFT_WORKSPACE: cwd, LOFT_CODEX_EXECUTABLE: "/fixture/codex",
    ...(gateway ? { LOFT_GATEWAY_KEY: "fixture-key", LOFT_GATEWAY_URL: "http://gateway.internal", LOFT_MODELS_FILE: modelsFile, LOFT_DEFAULT_MODEL: "fixture-deep" } : {}),
  });
  let native: FakeNative | undefined;
  const { app, rpc } = createServer({ config, open: (_, handlers) => (native = new FakeNative(cwd, handlers)) });
  assert.ok(native);
  const h = { native, cwd, updates: [] as SessionUpdate[], permission: [] as RequestPermissionRequest[], authorization: Promise.withResolvers<CreateElicitationRequest>(), completed: [] as string[], accountUpdates: [] as unknown[] };
  const peer = client({ name: "fixture" })
    .onNotification("session/update", ({ params }) => { h.updates.push(params.update); })
    .onNotification("elicitation/complete", ({ params }) => { h.completed.push(params.elicitationId); })
    .onNotification(accountUpdatedMethod, (value) => value, ({ params }) => { h.accountUpdates.push(params); })
    .onRequest("elicitation/create", ({ params }) => {
      h.authorization.resolve(params);
      return { action: "accept" };
    })
    .onRequest("session/request_permission", ({ params }) => {
      h.permission.push(params);
      const option = params.options.find((o) => o.kind === "allow_once");
      return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } };
    });
  try {
    await peer.connectWith(app, async (agent) => {
      const init = await agent.request("initialize", { protocolVersion: 1, clientCapabilities: { elicitation: { url: {} } } });
      assert.equal(init.agentInfo?.name, "loft-codex");
      assert.equal(init.agentCapabilities?.["_meta"]?.["loftboxAccount"], gateway ? undefined : true);
      assert.equal(init.authMethods?.[0]?.id, gateway ? undefined : deviceMethod);
      await run({ ...h, agent });
    });
  } finally {
    await rpc.close();
    await rm(cwd, { recursive: true, force: true });
  }
}

async function newSession(h: Harness) {
  return h.agent.request("session/new", { cwd: h.cwd, mcpServers: [{ name: "computer", command: "loftd", args: ["computer-mcp"], env: [] }] });
}

function prompt(h: Harness, sessionId: string) {
  return h.agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "Write the report" }] });
}

test("gateway startup pins the Responses route, excludes provider web search and does not place secrets in argv", () => {
  const config = loadConfig({
    HOME: "/fixture/home", CODEX_HOME: "/other", LOFT_CODEX_EXECUTABLE: "codex", LOFT_GATEWAY_URL: "http://gateway.internal",
    LOFT_GATEWAY_KEY: "fixture-key", LOFT_MODELS_FILE: "/fixture/models",
  });
  const argv = appServerArgs(config).join(" ");
  assert.match(argv, /model_provider="loftbox"/);
  assert.match(argv, /web_search="disabled"/);
  assert.match(argv, /env_key="LOFT_GATEWAY_KEY"/);
  assert.ok(!argv.includes("fixture-key"));
  assert.equal(config.env["CODEX_HOME"], undefined);
});

test("gateway models are entitled only, connector config stays in RPC, and account methods are disabled", async () => {
  await withAgent(true, async (h) => {
    const created = await newSession(h);
    const model = created.configOptions?.find((option) => option.id === "model");
    assert.ok(model?.type === "select");
    assert.equal(model.currentValue, "fixture-deep");
    assert.deepEqual(model.options.map((option) => "value" in option ? option.value : ""), ["fixture-fast", "fixture-deep"]);
    const start = h.native.calls.find((call) => call.method === "thread/start");
    assert.equal(start?.params["modelProvider"], "loftbox");
    assert.deepEqual(object(start?.params["config"])["mcp_servers"], { computer: { command: "loftd", args: ["computer-mcp"], env: {} } });
    await assert.rejects(h.agent.request(accountReadMethod, {}));
    await assert.rejects(h.agent.request(accountLogoutMethod, {}));
    assert.ok(!h.native.calls.some((call) => call.method.startsWith("account/")));
  });
});

test("notifications before turn/start reply stream once, route approvals, and report context", async () => {
  await withAgent(true, async (h) => {
    const { sessionId } = await newSession(h);
    h.native.turn = async () => {
      await h.native.notify("item/agentMessage/delta", { itemId: "msg", delta: "Hello" });
      await h.native.notify("item/agentMessage/delta", { itemId: "msg", delta: " there" });
      await h.native.notify("item/completed", { item: { id: "msg", type: "agentMessage", text: "Hello there" } });
      await h.native.notify("item/started", { item: { id: "cmd", type: "commandExecution", command: "pwd", cwd: h.cwd } });
      assert.deepEqual(await h.native.request("item/commandExecution/requestApproval", { itemId: "cmd", availableDecisions: ["accept", "decline"] }), { decision: "accept" });
      await h.native.notify("item/completed", { item: { id: "cmd", type: "commandExecution", command: "pwd", status: "completed", aggregatedOutput: h.cwd, exitCode: 0 } });
      await h.native.notify("thread/tokenUsage/updated", { tokenUsage: { last: { totalTokens: 200 }, modelContextWindow: 1000 } });
      await h.native.notify("turn/completed", { turn: { id: "turn-1", status: "completed" } });
    };
    assert.deepEqual(await prompt(h, sessionId), { stopReason: "end_turn" });
    assert.equal(h.updates.filter((u) => u.sessionUpdate === "agent_message_chunk").map((u) => u.content.type === "text" ? u.content.text : "").join(""), "Hello there");
    assert.equal(h.permission[0]?.toolCall.toolCallId, "cmd");
    assert.deepEqual(h.permission[0]?.options.map((option) => option.optionId), ["accept", "decline"]);
    assert.ok(h.updates.some((u) => u.sessionUpdate === "tool_call_update" && u.status === "completed"));
    assert.ok(h.updates.some((u) => u.sessionUpdate === "usage_update" && u.used === 200 && u.size === 1000));
  });
});

test("stop interrupts the native turn and waits for its terminal notification", async () => {
  await withAgent(true, async (h) => {
    const { sessionId } = await newSession(h);
    const response = prompt(h, sessionId);
    await h.native.turnStarted.promise;
    await h.agent.notify("session/cancel", { sessionId });
    assert.deepEqual(await response, { stopReason: "cancelled" });
    assert.equal(h.native.calls.find((call) => call.method === "turn/interrupt")?.params["turnId"], "turn-1");
  });
});

test("listing and paginated replay keep native identity, no turn and no cross-workspace read", async () => {
  await withAgent(true, async (h) => {
    const listed = await h.agent.request("session/list", { cwd: h.cwd });
    assert.deepEqual(listed.sessions.map((session) => session.sessionId), ["thread-1"]);
    assert.equal(listed.nextCursor, "page");
    await h.agent.request("session/load", { sessionId: "thread-1", cwd: h.cwd, mcpServers: [] });
    assert.deepEqual(h.updates.flatMap((u) => u.sessionUpdate === "agent_message_chunk" && u.content.type === "text" ? [u.content.text] : []), ["Old reply", "Second page"]);
    assert.ok(!h.native.calls.some((call) => call.method === "turn/start"));
    await assert.rejects(h.agent.request("session/load", { sessionId: "other", cwd: h.cwd, mcpServers: [] }));
    assert.ok(!h.native.calls.some((call) => call.method === "thread/resume" && call.params["threadId"] === "other"));
  });
});

test("device authorization confirms the real account without creating a native thread", async () => {
  await withAgent(false, async (h) => {
    assert.deepEqual(await h.agent.request(accountReadMethod, {}), { state: "signed-out", provider: "chatgpt" });
    await assert.rejects(newSession(h), { code: -32000 });
    const login = h.agent.request("authenticate", { methodId: deviceMethod });
    const elicitation = await h.authorization.promise;
    assert.ok(elicitation.mode === "url" && "url" in elicitation);
    assert.equal(elicitation.url, "https://auth.openai.com/codex/device");
    assert.match(elicitation.message, /ABCD-1234/);
    h.native.signedIn = true;
    await h.native.notify("account/login/completed", { loginId: "login-1", success: true });
    await login;
    const account = await h.agent.request<ObjectValue>(accountReadMethod, {});
    assert.equal(account["state"], "signed-in");
    assert.equal(account["plan"], "plus");
    assert.equal(account["email"], "user@example.test");
    assert.ok(!JSON.stringify(account).includes("fixture-sensitive"));
    assert.ok(!h.native.calls.some((call) => call.method === "thread/start"));
    assert.deepEqual(h.completed, ["login-1"]);
    const { configOptions } = await newSession(h);
    const model = configOptions?.find((option) => option.id === "model");
    assert.ok(model?.type === "select");
    assert.equal(model.currentValue, "native-model");
    assert.deepEqual(model.options.map((option) => "value" in option ? option.value : ""), ["native-model", "second"]);
  });
});

test("cancelling after accepting the verification link cancels the native login", async () => {
  await withAgent(false, async (h) => {
    const auth = h.agent.request("authenticate", { methodId: deviceMethod });
    const failed = assert.rejects(auth);
    await h.authorization.promise;
    await h.agent.request(accountCancelMethod, {});
    await failed;
    assert.deepEqual(h.native.calls.find((call) => call.method === "account/login/cancel")?.params, { loginId: "login-1" });
    assert.deepEqual(h.completed, ["login-1"]);
    assert.deepEqual(await h.agent.request(accountReadMethod, {}), { state: "signed-out", provider: "chatgpt" });
  });
});

test("quota failure is optional and logout is refused during an active turn", async () => {
  await withAgent(false, async (h) => {
    h.native.signedIn = true;
    h.native.usageFails = true;
    const account = await h.agent.request<ObjectValue>(accountReadMethod, {});
    assert.equal(account["state"], "signed-in");
    assert.equal((account["usage"] as ObjectValue)["unavailable"], true);
    const { sessionId } = await newSession(h);
    const response = prompt(h, sessionId);
    await h.native.turnStarted.promise;
    await assert.rejects(h.agent.request(accountLogoutMethod, {}));
    assert.ok(!h.native.calls.some((call) => call.method === "account/logout"));
    await h.native.notify("turn/completed", { turn: { id: "turn-1", status: "completed" } });
    await response;
    assert.deepEqual(await h.agent.request(accountLogoutMethod, {}), { state: "signed-out", provider: "chatgpt" });
    await assert.rejects(newSession(h), { code: -32000 });
  });
});

test("rate limits use the main provider allowance and never invent missing windows", () => {
  const result = usageWindows({
    rateLimits: { limitId: "some-model", primary: { usedPercent: 0 } },
    rateLimitsByLimitId: { codex: { primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1796000000 }, secondary: null } },
  });
  assert.deepEqual(result, [{ id: "primary", usedPercent: 42, windowMinutes: 300, resetsAt: "2026-11-30T00:53:20.000Z" }]);
  assert.deepEqual(usageWindows({ rateLimits: { limitId: "some-model", primary: { usedPercent: 10 } } }), []);
  assert.deepEqual(usageWindows({ rateLimits: { primary: { usedPercent: -1 }, secondary: { usedPercent: 105 } } }), []);
});

test("native reasoning choices are validated and applied to the thread and following turn", async () => {
  await withAgent(false, async (h) => {
    h.native.signedIn = true;
    const created = await newSession(h);
    const effort = created.configOptions?.find((option) => option.category === "thought_level");
    assert.ok(effort?.type === "select");
    assert.equal(effort.currentValue, "medium");
    await assert.rejects(h.agent.request("session/set_config_option", { sessionId: created.sessionId, configId: "reasoning", value: "unknown" }));
    await h.agent.request("session/set_config_option", { sessionId: created.sessionId, configId: "reasoning", value: "high" });
    const changed = h.native.calls.find((call) => call.method === "thread/settings/update");
    assert.equal(changed?.params["effort"], "high");
    h.native.turn = () => h.native.notify("turn/completed", { turn: { id: "turn-1", status: "completed" } });
    await prompt(h, created.sessionId);
    assert.equal(h.native.calls.find((call) => call.method === "turn/start")?.params["effort"], "high");
  });
});

test("an uncertain turn start closes the native connection instead of leaving work running", async () => {
  await withAgent(true, async (h) => {
    const { sessionId } = await newSession(h);
    h.native.turnStartFails = true;
    await assert.rejects(prompt(h, sessionId), /did not answer turn\/start/);
    assert.equal(h.native.closeCount, 1);
  });
});
