import assert from "node:assert/strict";
import { test } from "node:test";

import { client, PROTOCOL_VERSION, type PermissionOptionKind, type RequestPermissionRequest } from "@agentclientprotocol/sdk";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";

import { acpHarness } from "./helpers.ts";

const initializeParams = {
  protocolVersion: PROTOCOL_VERSION,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: { name: "test", version: "1.0.0" },
};

type Call = [name: string, args: Record<string, string>];

async function asked(answer: PermissionOptionKind, calls: readonly Call[]): Promise<string[]> {
  const h = await acpHarness();
  const permissions: RequestPermissionRequest[] = [];
  const cli = client({ name: "approvals" }).onRequest("session/request_permission", async ({ params }) => {
    permissions.push(params);
    const option = params.options.find((o) => o.kind === answer);
    return { outcome: { outcome: "selected", optionId: option?.optionId ?? "missing" } };
  });
  try {
    h.faux.setResponses([...calls.map(([name, args]) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" })), fauxAssistantMessage("done")]);
    await cli.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", initializeParams);
      const created = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [] });
      await ctx.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "go" }] });
    });
    return permissions.map((p) => p.toolCall.title ?? "");
  } finally {
    h.close();
  }
}

test("always allowing a write covers saving files but not deleting them", async () => {
  assert.deepEqual(
    await asked("allow_always", [
      ["fs", { action: "write", path: "a.txt", content: "one" }],
      ["fs", { action: "write", path: "b.txt", content: "two" }],
      ["fs", { action: "edit", path: "b.txt", old: "two", new: "three" }],
      ["fs", { action: "delete", path: "a.txt" }],
    ]),
    ["Write `a.txt`", "Delete `a.txt`"],
  );
});

test("always allowing a delete covers only that path", async () => {
  assert.deepEqual(
    await asked("allow_always", [
      ["fs", { action: "write", path: "a.txt", content: "one" }],
      ["fs", { action: "delete", path: "a.txt" }],
      ["fs", { action: "write", path: "a.txt", content: "one" }],
      ["fs", { action: "delete", path: "./a.txt" }],
      ["fs", { action: "delete", path: "." }],
    ]),
    ["Write `a.txt`", "Delete `a.txt`", "Delete `.`"],
  );
});

test("always allowing a shell command covers only that command", async () => {
  assert.deepEqual(
    await asked("allow_always", [
      ["shell", { command: "echo one" }],
      ["shell", { command: "echo one" }],
      ["shell", { command: "echo one; echo two" }],
    ]),
    ["Run `echo one`", "Run `echo one; echo two`"],
  );
});

test("always denying the shell covers every command, and denying a delete leaves writes askable", async () => {
  assert.deepEqual(
    await asked("reject_always", [
      ["shell", { command: "echo one" }],
      ["shell", { command: "echo two" }],
      ["fs", { action: "delete", path: "a.txt" }],
      ["fs", { action: "delete", path: "b.txt" }],
      ["fs", { action: "write", path: "a.txt", content: "one" }],
    ]),
    ["Run `echo one`", "Delete `a.txt`", "Write `a.txt`"],
  );
});
