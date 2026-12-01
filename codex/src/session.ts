import { RequestError, type AgentContext, type ContentBlock, type McpServer, type PermissionOption, type SessionConfigOption, type StopReason } from "@agentclientprotocol/sdk";
import { setTimeout as delay } from "node:timers/promises";
import type { Config } from "./config.ts";
import type { Catalog, Model } from "./models.ts";
import { NativeError, type Rpc } from "./process.ts";
import { Updates } from "./updates.ts";
import { object, objects, requiredText, text, type ObjectValue } from "./wire.ts";

const modes = [
  { value: "workspace-write", name: "Workspace access", description: "Edit workspace files; ask for additional permissions" },
  { value: "read-only", name: "Read-only", description: "Ask before editing files" },
];

const defaultMode = "workspace-write";

type TurnResult = { stop: StopReason } | { error: Error };

type Turn = {
  id: string;
  cancelled: boolean;
  finished: boolean;
  interrupt?: Promise<void>;
  result: ReturnType<typeof Promise.withResolvers<TurnResult>>;
};

function userInput(blocks: ContentBlock[]): ObjectValue[] {
  const input: ObjectValue[] = [];
  for (const block of blocks) {
    if (block.type === "text") input.push({ type: "text", text: block.text, text_elements: [] });
    else if (block.type === "image" && /^image\/(png|jpeg|gif|webp)$/.test(block.mimeType)) input.push({ type: "image", url: `data:${block.mimeType};base64,${block.data}` });
    else if (block.type === "resource_link") input.push({ type: "text", text: block.name ? `[@${block.name}](${block.uri})` : block.uri, text_elements: [] });
    else if (block.type === "resource" && "text" in block.resource) input.push({ type: "text", text: block.resource.text, text_elements: [] });
  }
  return input;
}

export function threadConfig(servers: readonly McpServer[], config: Config): ObjectValue {
  const mcp = Object.fromEntries(servers.flatMap((server) => "command" in server ? [[server.name, {
    command: server.command, args: server.args, env: Object.fromEntries(server.env.map((entry) => [entry.name, entry.value])),
  }]] : []));
  return {
    model_provider: config.gateway ? "loftbox" : "openai",
    ...(config.gateway ? { web_search: "disabled", analytics: { enabled: false } } : {}),
    mcp_servers: mcp,
  };
}

function sandboxPolicy(mode: string, cwd: string): ObjectValue {
  return mode === "read-only" ? { type: "readOnly", networkAccess: false } : {
    type: "workspaceWrite", writableRoots: [cwd], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false,
  };
}

export class Session {
  readonly id: string;
  private readonly rpc: Rpc;
  private readonly config: Config;
  private readonly catalog: Catalog;
  private readonly client: AgentContext;
  private readonly updates: Updates;
  private model: string;
  private mode: string;
  private effort: string | undefined;
  private configuring = false;
  private active: Turn | undefined;

  constructor(input: { id: string; rpc: Rpc; config: Config; catalog: Catalog; client: AgentContext; model: string; mode?: string; effort?: string }) {
    this.id = input.id;
    this.rpc = input.rpc;
    this.config = input.config;
    this.catalog = input.catalog;
    this.client = input.client;
    this.model = input.catalog.models.some((model) => model.id === input.model) ? input.model : input.catalog.preferred;
    this.effort = this.effortFor(this.model, input.effort);
    this.mode = modes.some((mode) => mode.value === input.mode) ? input.mode ?? defaultMode : defaultMode;
    this.updates = new Updates(input.config.workspace, (update) => this.client.notify("session/update", { sessionId: this.id, update }));
  }

  get busy(): boolean {
    return this.active !== undefined || this.configuring;
  }

  private modelInfo(id = this.model): Model | undefined {
    return this.catalog.models.find((model) => model.id === id);
  }

  private effortFor(id: string, preferred?: string): string | undefined {
    const model = this.modelInfo(id);
    const choices = model?.efforts ?? [];
    if (choices.some((option) => option.value === preferred)) return preferred;
    return choices.some((option) => option.value === model?.defaultEffort) ? model?.defaultEffort : choices[0]?.value;
  }

  configOptions(): SessionConfigOption[] {
    const effort = this.effort;
    const efforts = this.modelInfo()?.efforts;
    return [
      { type: "select", id: "model", name: "Model", category: "model", currentValue: this.model, options: this.catalog.models.map((model) => ({ value: model.id, name: model.name, description: model.description })) },
      { type: "select", id: "mode", name: "Permissions", category: "mode", currentValue: this.mode, options: modes },
      ...(effort && efforts?.length ? [{ type: "select" as const, id: "reasoning", name: "Reasoning", category: "thought_level", currentValue: effort, options: efforts }] : []),
    ];
  }

  async setConfig(id: string, value: unknown): Promise<SessionConfigOption[]> {
    if (this.busy) throw RequestError.invalidParams({}, "Wait for the current Codex turn to finish.");
    let model = this.model;
    let mode = this.mode;
    let effort = this.effort;
    if (id === "model" && typeof value === "string" && this.modelInfo(value)) {
      model = value;
      effort = this.effortFor(model, effort);
    } else if (id === "mode" && typeof value === "string" && modes.some((candidate) => candidate.value === value)) {
      mode = value;
    } else if (id === "reasoning" && typeof value === "string" && this.modelInfo()?.efforts?.some((candidate) => candidate.value === value)) {
      effort = value;
    } else throw RequestError.invalidParams({}, "Unknown Codex configuration choice.");
    this.configuring = true;
    try {
      await this.rpc.call("thread/settings/update", {
        threadId: this.id, model, ...(effort ? { effort } : {}),
        approvalPolicy: "on-request", approvalsReviewer: "user", sandboxPolicy: sandboxPolicy(mode, this.config.workspace),
      });
      this.model = model;
      this.mode = mode;
      this.effort = effort;
      return this.configOptions();
    } finally {
      this.configuring = false;
    }
  }

  async prompt(blocks: ContentBlock[], prepare: () => Promise<void>): Promise<StopReason> {
    if (this.busy) throw RequestError.invalidParams({}, "Codex is already working on this task.");
    const input = userInput(blocks);
    if (!input.length) throw RequestError.invalidParams({}, "No supported prompt content.");
    const turn: Turn = { id: "", cancelled: false, finished: false, result: Promise.withResolvers<TurnResult>() };
    this.active = turn;
    this.updates.start();
    let sent = false;
    try {
      await prepare();
      if (turn.cancelled) return "cancelled";
      sent = true;
      const result = await this.rpc.call("turn/start", {
        threadId: this.id, input, cwd: this.config.workspace, model: this.model, ...(this.effort ? { effort: this.effort } : {}),
        approvalPolicy: "on-request", approvalsReviewer: "user", sandboxPolicy: sandboxPolicy(this.mode, this.config.workspace),
      });
      const id = requiredText(object(result["turn"])["id"], "a turn ID");
      if (turn.id && turn.id !== id) throw new Error("Codex returned conflicting turn IDs.");
      turn.id = id;
      if (turn.cancelled && !turn.finished) await this.interrupt(turn);
      const completed = await turn.result.promise;
      if ("error" in completed) throw completed.error;
      return completed.stop;
    } catch (error) {
      if (sent && !turn.finished && !(error instanceof NativeError) && !(error instanceof RequestError)) await this.rpc.close();
      throw error;
    } finally {
      if (this.active === turn) this.active = undefined;
    }
  }

  async cancel(): Promise<void> {
    const turn = this.active;
    if (!turn) return;
    turn.cancelled = true;
    if (turn.id && !turn.finished) await this.interrupt(turn);
  }

  private interrupt(turn: Turn): Promise<void> {
    turn.interrupt ??= (async () => {
      try {
        await this.rpc.call("turn/interrupt", { threadId: this.id, turnId: turn.id }, 5000);
        const settled = await Promise.race([turn.result.promise.then(() => true, () => true), delay(10000, false, { ref: false })]);
        if (!settled) await this.rpc.close();
      } catch {
        await this.rpc.close();
      }
    })();
    return turn.interrupt;
  }

  async replay(thread: ObjectValue): Promise<void> {
    this.updates.start();
    if (thread["historyMode"] !== "paginated") {
      const response = await this.rpc.call("thread/read", { threadId: this.id, includeTurns: true });
      await this.replayTurns(objects(object(response["thread"])["turns"]));
      return;
    }
    let cursor = "";
    const seen = new Set<string>();
    do {
      const result = await this.rpc.call("thread/turns/list", { threadId: this.id, sortDirection: "asc", itemsView: "full", limit: 20, ...(cursor ? { cursor } : {}) });
      await this.replayTurns(objects(result["data"]));
      cursor = text(result["nextCursor"]);
      if (cursor && seen.has(cursor)) throw new Error("Codex returned a repeated history cursor.");
      seen.add(cursor);
    } while (cursor);
  }

  private async replayTurns(turns: ObjectValue[]): Promise<void> {
    for (const turn of turns) {
      for (const item of objects(turn["items"])) await this.updates.item(item, true, true);
    }
  }

  async notification(method: string, params: ObjectValue): Promise<void> {
    const turn = this.active;
    if (!turn || turn.finished) return;
    const nativeTurn = object(params["turn"]);
    const id = text(params["turnId"]) || text(nativeTurn["id"]);
    if (turn.id && id && turn.id !== id) return;
    if (id && (turn.id || method === "turn/started")) turn.id = id;
    if (!turn.id) return;
    if (method === "turn/started") {
      if (turn.cancelled) void this.interrupt(turn);
    } else if (method === "turn/completed") {
      turn.finished = true;
      await this.updates.finish();
      const status = text(nativeTurn["status"]);
      if (status === "failed") {
        const error = object(nativeTurn["error"]);
        const message = text(error["message"]) || "Codex could not complete the turn.";
        if (!this.config.gateway && error["codexErrorInfo"] === "unauthorized") turn.result.resolve({ error: RequestError.authRequired() });
        else turn.result.resolve({ error: new Error(message) });
      } else if (status === "completed" || status === "interrupted") turn.result.resolve({ stop: status === "interrupted" ? "cancelled" : "end_turn" });
      else turn.result.resolve({ error: new Error("Codex reported an unknown turn outcome.") });
    } else {
      await this.updates.notification(method, params);
    }
  }

  async approval(method: string, params: ObjectValue): Promise<ObjectValue> {
    const turn = this.active;
    const itemId = text(params["itemId"]);
    if (!turn || turn.finished || turn.cancelled || !itemId || (turn.id && params["turnId"] !== turn.id)) return { decision: "cancel" };
    const command = method === "item/commandExecution/requestApproval";
    const choices = Array.isArray(params["availableDecisions"]) ? params["availableDecisions"] : ["accept", "acceptForSession", "decline", "cancel"];
    const options: PermissionOption[] = [];
    if (choices.includes("accept")) options.push({ optionId: "accept", name: "Allow", kind: "allow_once" });
    if (choices.includes("acceptForSession")) options.push({ optionId: "acceptForSession", name: "Always allow in this task", kind: "allow_always" });
    options.push({ optionId: "decline", name: "Don't allow", kind: "reject_once" });
    if (options.length === 1) return { decision: "decline" };
    try {
      const response = await this.client.request("session/request_permission", {
        sessionId: this.id, toolCall: this.updates.permission(itemId, params, command ? "execute" : "edit"), options,
      });
      const outcome = response.outcome;
      if (turn.cancelled || this.active !== turn || outcome.outcome !== "selected") return { decision: "cancel" };
      return { decision: options.some((option) => option.optionId === outcome.optionId) ? outcome.optionId : "decline" };
    } catch {
      return { decision: "cancel" };
    }
  }

  failed(error: Error): void {
    this.active?.result.resolve({ error });
  }
}
