import assert from "node:assert/strict";
import { test } from "node:test";
import { ask, choose, newSession, spoken, withAgent, type Harness } from "./fake-claude.ts";

const connectors = [
  { name: "working", command: "/fixture/server", args: ["--stdio"], env: [{ name: "TOKEN", value: "fixture-secret" }] },
  { name: "broken", command: "/fixture/missing", args: [], env: [] },
];

function last(harness: Harness) {
  const claude = harness.opened.at(-1);
  assert.ok(claude);
  return claude;
}

test("a reply is streamed once and reports context use and cost", async () => {
  await withAgent({ script: { turn: (claude) => (claude.stream("hello there"), claude.finish()) } }, async (h) => {
    const id = await newSession(h);
    assert.deepEqual(await ask(h, id, "hi"), { stopReason: "end_turn" });
    assert.equal(spoken(h.updates), "hello there");
    const usage = h.updates.findLast((update) => update.sessionUpdate === "usage_update");
    assert.deepEqual(usage, { sessionUpdate: "usage_update", used: 112, size: 200_000, cost: { amount: 0.01, currency: "USD" } });
  });
});

test("gateway sessions use only gateway models and lose the provider's own web tools", async () => {
  await withAgent({}, async (h) => {
    const created = await h.agent.request("session/new", { cwd: h.cwd, mcpServers: [] });
    const model = created.configOptions?.find(({ id }) => id === "model");
    assert.ok(model?.type === "select");
    assert.equal(model.currentValue, "deep-model");
    assert.deepEqual(model.options.map((option) => ("value" in option ? option.value : "")), ["fast-model", "deep-model"]);
    const { options } = last(h);
    assert.equal(options.model, "deep-model");
    assert.deepEqual(options.disallowedTools, ["AskUserQuestion", "WebSearch", "WebFetch"]);
    assert.equal(options.pathToClaudeCodeExecutable, "/fixture/claude");
    assert.equal(options.sessionId, created.sessionId);
  });
});

test("an account session offers the account's models and keeps web tools", async () => {
  await withAgent({ account: true, script: { account: { tokenSource: "claudeai", email: "fixture@example.com", apiProvider: "firstParty" } } }, async (h) => {
    const created = await h.agent.request("session/new", { cwd: h.cwd, mcpServers: [] });
    const model = created.configOptions?.find(({ id }) => id === "model");
    assert.ok(model?.type === "select");
    assert.equal(model.currentValue, "default");
    assert.equal(last(h).options.model, undefined);
    assert.deepEqual(last(h).options.disallowedTools, ["AskUserQuestion"]);
    await assert.rejects(h.agent.request("session/set_config_option", { sessionId: created.sessionId, configId: "mode", value: "auto" }), /unknown mode/);
    await h.agent.request("session/set_config_option", { sessionId: created.sessionId, configId: "model", value: "small" });
    await h.agent.request("session/set_config_option", { sessionId: created.sessionId, configId: "mode", value: "auto" });
    assert.deepEqual(last(h).calls, ["model small", "mode auto"]);
  });
});

test("a signed-out account is asked to sign in and its process is released", async () => {
  await withAgent({ account: true, script: { account: { tokenSource: "none", apiProvider: "firstParty" } } }, async (h) => {
    await assert.rejects(newSession(h), { code: -32000 });
    assert.equal(last(h).closed, true);
  });
});

test("an expired sign-in during a reply asks to sign in again", async () => {
  const script = {
    account: { tokenSource: "claudeai", apiProvider: "firstParty" as const },
    turn: (claude: ReturnType<typeof last>) => {
      claude.assistant([{ type: "text", text: "Please run /login" }], { error: "authentication_failed" });
      claude.finish({ is_error: true, result: "Please run /login" });
    },
  };
  await withAgent({ account: true, script }, async (h) => {
    const id = await newSession(h);
    await assert.rejects(ask(h, id, "hi"), { code: -32000 });
    assert.equal(spoken(h.updates), "");
  });
});

test("a provider failure ends the turn with its own text and is not shown as a reply", async () => {
  await withAgent({ script: { turn: (claude: ReturnType<typeof last>) => {
      claude.assistant([{ type: "text", text: "Request rejected (429) · budget exhausted" }], { error: "rate_limit" });
      claude.finish({ is_error: true, api_error_status: 429, result: "Request rejected (429) · budget exhausted" });
    } } }, async (h) => {
    const id = await newSession(h);
    await assert.rejects(ask(h, id, "hi"), /Request rejected \(429\) · budget exhausted/);
    assert.equal(spoken(h.updates), "");
  });
});

test("an error status missing from the failure text is added so the workspace can recognise it", async () => {
  await withAgent({ script: { turn: (claude) => claude.finish({ is_error: true, api_error_status: 429, result: "slow down" }) } }, async (h) => {
    const id = await newSession(h);
    await assert.rejects(ask(h, id, "hi"), /429: slow down/);
  });
});

test("allowing once runs the tool without remembering it", async () => {
  let decision: unknown;
  const turn = async (claude: ReturnType<typeof last>) => {
    claude.assistant([{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }]);
    decision = await claude.ask("Bash", { command: "ls" }, "t1");
    claude.toolResult("t1", "a.txt");
    claude.finish();
  };
  await withAgent({ script: { turn } }, async (h) => {
    const id = await newSession(h);
    await ask(h, id, "hi");
    assert.deepEqual(decision, { behavior: "allow", updatedInput: { command: "ls" }, toolUseID: "t1", decisionClassification: "user_temporary" });
    const calls = h.updates.filter((update) => update.sessionUpdate === "tool_call");
    assert.deepEqual(calls.map((call) => call.title), ["Run `ls`"]);
    assert.deepEqual(h.permissions.map(({ toolCall }) => toolCall.toolCallId), ["t1"]);
    const done = h.updates.find((update) => update.sessionUpdate === "tool_call_update");
    assert.equal(done?.status, "completed");
  });
});

test("always allowing lasts for the task only", async () => {
  let decision: unknown;
  const turn = async (claude: ReturnType<typeof last>) => {
    decision = await claude.ask("Bash", { command: "ls" }, "t1");
    claude.finish();
  };
  await withAgent({ script: { turn } }, async (h) => {
    h.answer = choose("allow_always");
    const id = await newSession(h);
    await ask(h, id, "hi");
    assert.deepEqual(decision, {
      behavior: "allow",
      updatedInput: { command: "ls" },
      toolUseID: "t1",
      decisionClassification: "user_permanent",
      updatedPermissions: [{ type: "addRules", rules: [{ toolName: "Bash" }], behavior: "allow", destination: "session" }],
    });
  });
});

test("a withdrawn approval stops the turn", async () => {
  let decision: { behavior: string; interrupt?: boolean } | null | undefined;
  const turn = async (claude: ReturnType<typeof last>) => {
    claude.assistant([{ type: "tool_use", id: "t1", name: "Write", input: { file_path: "a.txt", content: "x" } }]);
    decision = await claude.ask("Write", { file_path: "a.txt", content: "x" }, "t1");
    claude.finish({ subtype: "error_during_execution", is_error: true, errors: ["[ede_diagnostic] x"], terminal_reason: "aborted_tools" });
  };
  await withAgent({ script: { turn } }, async (h) => {
    h.answer = () => ({ outcome: { outcome: "cancelled" } });
    const id = await newSession(h);
    assert.deepEqual(await ask(h, id, "hi"), { stopReason: "cancelled" });
    assert.equal(decision?.behavior, "deny");
    assert.equal(decision?.interrupt, true);
    const update = h.updates.find((candidate) => candidate.sessionUpdate === "tool_call_update");
    assert.equal(update?.status, "failed");
  });
});

test("running automatically never asks", async () => {
  let decision: { behavior: string } | null | undefined;
  const turn = async (claude: ReturnType<typeof last>) => {
    decision = await claude.ask("Bash", { command: "ls" }, "t1");
    claude.finish();
  };
  await withAgent({ script: { turn } }, async (h) => {
    const id = await newSession(h);
    await h.agent.request("session/set_config_option", { sessionId: id, configId: "mode", value: "bypassPermissions" });
    await ask(h, id, "hi");
    assert.equal(decision?.behavior, "allow");
    assert.equal(h.permissions.length, 0);
  });
});

test("approving a plan shows it and returns to asking before actions", async () => {
  let decision: { behavior: string; updatedPermissions?: unknown } | null | undefined;
  const turn = async (claude: ReturnType<typeof last>) => {
    decision = await claude.ask("ExitPlanMode", { plan: "1. Tidy up" }, "t1");
    claude.send({ type: "system", subtype: "status", permissionMode: "default" });
    claude.finish();
  };
  await withAgent({ script: { turn } }, async (h) => {
    const id = await newSession(h);
    await h.agent.request("session/set_config_option", { sessionId: id, configId: "mode", value: "plan" });
    await ask(h, id, "hi");
    assert.equal(spoken(h.updates), "1. Tidy up");
    assert.deepEqual(decision?.updatedPermissions, [{ type: "setMode", mode: "default", destination: "session" }]);
    const changed = h.updates.findLast((update) => update.sessionUpdate === "config_option_update");
    assert.equal(changed?.configOptions.find((option) => option.id === "mode")?.currentValue, "default");
  });
});

test("stopping interrupts, reports cancelled and starts the next reply from the saved conversation", async () => {
  await withAgent({ script: { turn: async (claude: ReturnType<typeof last>, text: string) => {
      if (text === "again") {
        claude.stream("back");
        claude.finish();
        return;
      }
      claude.stream("working");
      await claude.interrupted.promise;
      claude.finish({ subtype: "error_during_execution", is_error: true, errors: [], terminal_reason: "aborted_streaming" });
    } } }, async (h) => {
    const id = await newSession(h);
    const running = ask(h, id, "start");
    await h.agent.notify("session/cancel", { sessionId: id });
    assert.deepEqual(await running, { stopReason: "cancelled" });
    assert.equal(h.opened[0]?.closed, true);
    assert.deepEqual(await ask(h, id, "again"), { stopReason: "end_turn" });
    assert.equal(h.opened.length, 2);
    assert.equal(last(h).options.resume, id);
  });
});

test("a process that ignores a stop request is closed", async () => {
  const script = { turn: (claude: ReturnType<typeof last>) => claude.stream("working"), interrupt: () => new Promise<undefined>(() => undefined) };
  await withAgent({ script, timings: { interrupt: 20 } }, async (h) => {
    const id = await newSession(h);
    const running = ask(h, id, "start");
    await h.agent.notify("session/cancel", { sessionId: id });
    assert.deepEqual(await running, { stopReason: "cancelled" });
    assert.equal(h.opened[0]?.closed, true);
  });
});

test("a process that dies mid-reply fails the turn and the next one recovers", async () => {
  await withAgent({ script: { turn: (claude: ReturnType<typeof last>, text: string) => (text === "die" ? claude.die() : claude.finish()) } }, async (h) => {
    const id = await newSession(h);
    await assert.rejects(ask(h, id, "die"), /stopped unexpectedly/);
    assert.deepEqual(await ask(h, id, "again"), { stopReason: "end_turn" });
  });
});

test("a background task's follow-up never ends the user's reply", async () => {
  await withAgent({ script: { turn: (claude: ReturnType<typeof last>) => {
      claude.result({ origin: { kind: "task-notification" }, result: "follow-up" });
      claude.state("idle");
      claude.stream("the reply", "msg_2");
      claude.finish();
    } } }, async (h) => {
    const id = await newSession(h);
    await ask(h, id, "hi");
    assert.equal(spoken(h.updates), "the reply");
  });
});

test("a result without an idle signal still ends the turn", async () => {
  await withAgent({ script: { turn: (claude) => claude.result() }, timings: { settle: 5 } }, async (h) => {
    const id = await newSession(h);
    assert.deepEqual(await ask(h, id, "hi"), { stopReason: "end_turn" });
  });
});

test("an idle process is released, but not while background work runs", async () => {
  await withAgent({ script: { turn: (claude: ReturnType<typeof last>, text: string) => {
      if (text === "background") claude.send({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "b", task_type: "local_bash", description: "" }] });
      claude.finish();
    } }, timings: { idleRelease: 1 } }, async (h) => {
    const id = await newSession(h);
    await ask(h, id, "background");
    const background = last(h);
    const before = h.opened.length;
    await ask(h, id, "more");
    assert.equal(h.opened.length, before);
    background.send({ type: "system", subtype: "background_tasks_changed", tasks: [] });
    const deadline = AbortSignal.timeout(5000);
    while (!background.closed && !deadline.aborted) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(background.closed, true);
    await ask(h, id, "reopened");
    assert.equal(last(h).options.resume, id);
  });
});

test("a connector that cannot start is named in the task and its settings stay out of arguments", async () => {
  await withAgent({ script: { turn: (claude) => claude.finish() } }, async (h) => {
    const id = await newSession(h, connectors);
    await ask(h, id, "hi");
    await ask(h, id, "hi");
    const failed = h.updates.filter((update) => update.sessionUpdate === "tool_call");
    assert.deepEqual(failed.map(({ title, status }) => [title, status]), [["Connect to broken", "failed"]]);
    assert.deepEqual(last(h).servers["working"], { type: "stdio", command: "/fixture/server", args: ["--stdio"], env: { TOKEN: "fixture-secret" } });
    assert.equal(last(h).options.mcpServers, undefined);
  });
});

test("commands that only make sense in a terminal are not offered", async () => {
  await withAgent({ script: { turn: (claude) => claude.finish() } }, async (h) => {
    const id = await newSession(h);
    await ask(h, id, "hi");
    const offered = h.updates.find((update) => update.sessionUpdate === "available_commands_update");
    assert.deepEqual(offered?.availableCommands, [{ name: "review", description: "Review the work", input: { hint: "<what>" } }]);
  });
});

const savedId = "11111111-2222-4333-8444-555555555555";
const saved = (type: "user" | "assistant", message: object) => ({ type, uuid: "u", session_id: savedId, message, parent_tool_use_id: null, parent_agent_id: null });

test("loading replays the saved task and reopens it only when needed", async () => {
  const history = [
    saved("user", { role: "user", content: "tidy up" }),
    saved("assistant", { id: "m", model: "fast-model", content: [{ type: "text", text: "on it" }, { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] }),
    saved("user", { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] }),
    saved("assistant", { id: "m2", model: "fast-model", content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "cut off" } }] }),
    saved("user", { role: "user", content: "<command-name>/model</command-name>" }),
    saved("user", { role: "user", content: "<local-command-stdout>Set model to fast-model</local-command-stdout>" }),
    saved("user", { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] }),
    saved("assistant", { id: "m3", model: "<synthetic>", content: [{ type: "text", text: "No response requested." }] }),
  ];
  await withAgent({ history, script: { turn: (claude) => claude.finish() } }, async (h) => {
    const loaded = await h.agent.request("session/load", { sessionId: savedId, cwd: h.cwd, mcpServers: [] });
    assert.deepEqual(
      h.updates.map((update) => [update.sessionUpdate, "status" in update ? update.status : undefined]),
      [
        ["user_message_chunk", undefined],
        ["agent_message_chunk", undefined],
        ["tool_call", "in_progress"],
        ["tool_call_update", "completed"],
        ["tool_call", "in_progress"],
        ["tool_call_update", "failed"],
      ],
    );
    assert.equal(loaded.configOptions?.find(({ id }) => id === "model")?.currentValue, "fast-model");
    assert.equal(h.opened.length, 0);
    await ask(h, savedId, "continue");
    assert.equal(last(h).options.resume, savedId);
  });
});

test("a saved task whose conversation is gone starts over instead of failing", async () => {
  const history = [saved("user", { role: "user", content: "tidy up" })];
  await withAgent({ history, script: { lostTranscript: true, turn: (claude) => claude.finish() } }, async (h) => {
    await h.agent.request("session/load", { sessionId: savedId, cwd: h.cwd, mcpServers: [] });
    assert.deepEqual(await ask(h, savedId, "continue"), { stopReason: "end_turn" });
    assert.equal(h.opened[0]?.options.resume, savedId);
    assert.equal(last(h).options.resume, undefined);
    assert.notEqual(last(h).options.sessionId, savedId);
  });
});

test("an unknown task is reported as not found", async () => {
  await withAgent({}, async (h) => {
    await assert.rejects(h.agent.request("session/load", { sessionId: "../../etc", cwd: h.cwd, mcpServers: [] }), { code: -32002 });
    await assert.rejects(ask(h, savedId, "hi"), { code: -32002 });
  });
});

const listedTask = (sessionId: string, cwd?: string) => ({ sessionId, summary: sessionId, lastModified: 0, ...(cwd === undefined ? {} : { cwd }) });

test("only tasks from the requested folder are listed", async () => {
  await withAgent({ listed: [listedTask("here"), listedTask("elsewhere", "/elsewhere")] }, async (h) => {
    const { sessions } = await h.agent.request("session/list", { cwd: h.cwd });
    assert.deepEqual(sessions.map(({ sessionId }) => sessionId), ["here"]);
  });
});
