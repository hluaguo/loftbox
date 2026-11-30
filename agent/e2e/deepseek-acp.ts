import { mkdir } from "node:fs/promises";
import path from "node:path";

import { client, PROTOCOL_VERSION, type InitializeResponse, type RequestPermissionRequest, type SessionNotification } from "@agentclientprotocol/sdk";
import { createModels, type Models } from "@earendil-works/pi-ai";

import { createAcpApp } from "../src/acp.ts";
import { Agent } from "../src/agent.ts";
import { Workspace } from "../src/confined/index.ts";
import { gatewayModels, providerId, type GatewayModel } from "../src/models.ts";
import { Store } from "../src/store.ts";
import { expectSmoke } from "./common.ts";
import { smokeModel, smokeOptions } from "./deepseek-common.ts";

const filename = "smoke.txt";
const fileContent = "LOFTBOX_SMOKE_SESSION_OK";
const firstPrompt = `Use the fs tool with action=write, path="${filename}" and content="${fileContent}" (exactly, without a newline). Do not run shell or use other tools. When the write succeeds, answer briefly.`;
const followupPrompt = "Without using any tools, reply with the exact file content you wrote in the previous turn.";
const initialize = {
  protocolVersion: PROTOCOL_VERSION,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: { name: "loftdev-smoke", version: "1.0.0" },
};

function boundedAgentModels(list: GatewayModel[], key: string) {
  const model = smokeModel(list);
  const source = gatewayModels(list, key).getProvider(providerId);
  expectSmoke(source, "missing gateway provider");
  let requests = 0;
  const boundedStream: typeof source.stream = (_model, context, opts) => {
    expectSmoke(requests < 3, "ACP smoke exceeded its three-request limit");
    requests++;
    return source.stream(model, context, {
      ...smokeOptions(opts?.signal),
      apiKey: opts?.apiKey,
      headers: opts?.headers,
      sessionId: opts?.sessionId,
      toolChoice: requests === 1 ? { type: "function", function: { name: "fs" } } : "none",
    });
  };
  const models = createModels();
  models.setProvider({
    ...source,
    getModels: () => [model],
    getAllModels: () => [model],
    stream: boundedStream,
    streamSimple: boundedStream,
  });
  return { models, requests: () => requests };
}

function openAgent(dbPath: string, workspace: Workspace, list: GatewayModel[], models: Models) {
  const store = new Store(dbPath);
  const agent = new Agent({ store, models, modelList: list, workspace, maxSteps: 2 });
  const { app, mcp } = createAcpApp({ agent, store, modelList: list, workspaceDir: workspace.root });
  return {
    app,
    store,
    close: () => {
      mcp.closeAll();
      store.close();
    },
  };
}

function smokeClient(updates: SessionNotification[], approve: (request: RequestPermissionRequest) => boolean) {
  return client({ name: "loftdev-smoke" })
    .onNotification("session/update", ({ params }) => {
      updates.push(params);
    })
    .onRequest("session/request_permission", async ({ params }) => ({
      outcome: { outcome: "selected", optionId: approve(params) ? "allow_once" : "reject_once" },
    }));
}

function isSmokeWrite(request: RequestPermissionRequest, workspace: Workspace): boolean {
  const call = request.toolCall;
  const raw = call.rawInput;
  if (typeof raw !== "object" || raw === null || call.kind !== "edit") return false;
  const args = raw as Record<string, unknown>;
  return args["action"] === "write" && args["path"] === filename && args["content"] === fileContent &&
    call.locations?.length === 1 && call.locations[0]?.path === path.join(workspace.root, filename);
}

function messageText(updates: SessionNotification[], kind: "user_message_chunk" | "agent_message_chunk"): string {
  return updates.map(({ update }) => update.sessionUpdate === kind && update.content.type === "text" ? update.content.text : "").join("");
}

function checkCompletedWrite(updates: SessionNotification[], callId: string | undefined, workspace: Workspace) {
  expectSmoke(callId, "ACP smoke did not approve a file write");
  const call = updates.find(({ update }) => update.sessionUpdate === "tool_call" && update.toolCallId === callId);
  expectSmoke(call?.update.sessionUpdate === "tool_call" &&
    call.update.locations?.some((location) => location.path === path.join(workspace.root, filename)), "ACP tool call did not identify the delivered file");
  expectSmoke(updates.some(({ update }) => update.sessionUpdate === "tool_call_update" && update.toolCallId === callId && update.status === "completed"),
    "ACP did not report the completed write");
}

function checkUsage(updates: SessionNotification[], store: Store, sessionId: string) {
  const usage = store.usage(sessionId);
  const total = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
  const reply = store.messages(sessionId).at(-1)?.message;
  const last = updates.findLast(({ update }) => update.sessionUpdate === "usage_update");
  expectSmoke(total > 0 && usage.output > 0 && usage.costUsd > 0 && reply?.role === "assistant" && last?.update.sessionUpdate === "usage_update" &&
    last.update.used === reply.usage.totalTokens && last.update.cost?.currency === "USD" && last.update.cost.amount === usage.costUsd, "ACP context usage or cumulative cost did not match the stored usage");
  return usage;
}

export async function deepSeekAcpConversation(list: GatewayModel[], key: string, dir: string) {
  const workspace = new Workspace(path.join(dir, "workspace"));
  await mkdir(workspace.root, { mode: 0o700 });
  const dbPath = path.join(dir, "agent.db");
  const run = boundedAgentModels(list, key);
  const updates: SessionNotification[] = [];
  let permissions = 0;
  let approvedCall: string | undefined;
  let sessionId = "";
  let firstText = "";
  const approve = (request: RequestPermissionRequest) => {
    permissions++;
    if (approvedCall !== undefined || !isSmokeWrite(request, workspace)) return false;
    approvedCall = request.toolCall.toolCallId;
    return true;
  };

  const initial = openAgent(dbPath, workspace, list, run.models);
  try {
    await smokeClient(updates, approve).connectWith(initial.app, async (ctx) => {
      const init = await ctx.request<InitializeResponse>("initialize", initialize);
      expectSmoke(init.agentCapabilities?.loadSession, "ACP agent does not advertise session reload");
      const created = await ctx.request("session/new", { cwd: workspace.root, mcpServers: [] });
      sessionId = created.sessionId;
      const model = created.configOptions?.find((option) => option.id === "model");
      const mode = created.configOptions?.find((option) => option.id === "mode");
      expectSmoke(model?.type === "select" && model.currentValue === list[0]?.id && mode?.type === "select" && mode.currentValue === "ask",
        "ACP session did not select the entitled model and ask mode");
      const result = await ctx.request("session/prompt", { sessionId, prompt: [{ type: "text", text: firstPrompt }] });
      expectSmoke(result.stopReason === "end_turn", "ACP write turn did not finish");
    });
    expectSmoke(permissions === 1 && approvedCall !== undefined, "ACP smoke expected exactly one approved synthetic file write");
    expectSmoke(run.requests() === 2, "ACP write turn did not use exactly two model requests");
    expectSmoke((await workspace.read(filename)).toString("utf8") === fileContent, "ACP file write produced the wrong content");
    checkCompletedWrite(updates, approvedCall, workspace);
    firstText = messageText(updates, "agent_message_chunk");
    expectSmoke(firstText.trim() !== "", "ACP write turn did not stream a final answer");
    checkUsage(updates, initial.store, sessionId);
  } finally {
    initial.close();
  }

  updates.length = 0;
  const resumed = openAgent(dbPath, workspace, list, run.models);
  try {
    await smokeClient(updates, approve).connectWith(resumed.app, async (ctx) => {
      await ctx.request("initialize", initialize);
      const listed = await ctx.request("session/list", { cwd: workspace.root });
      expectSmoke(listed.sessions.some((session) => session.sessionId === sessionId), "ACP session was not persisted");
      await ctx.request("session/load", { sessionId, cwd: workspace.root, mcpServers: [] });
      expectSmoke(run.requests() === 2 && messageText(updates, "user_message_chunk") === firstPrompt &&
        messageText(updates, "agent_message_chunk") === firstText, "ACP session reload did not replay history without inference");
      checkCompletedWrite(updates, approvedCall, workspace);
      updates.length = 0;
      const result = await ctx.request("session/prompt", { sessionId, prompt: [{ type: "text", text: followupPrompt }] });
      expectSmoke(result.stopReason === "end_turn", "ACP follow-up turn did not finish");
    });
    expectSmoke(run.requests() === 3 && permissions === 1, "ACP follow-up made unexpected requests or requested another permission");
    expectSmoke(messageText(updates, "agent_message_chunk").includes(fileContent), "ACP follow-up did not remember the prior file content");
    expectSmoke(!updates.some(({ update }) => update.sessionUpdate === "tool_call"), "ACP follow-up unexpectedly called a tool");
    return checkUsage(updates, resumed.store, sessionId);
  } finally {
    resumed.close();
  }
}
