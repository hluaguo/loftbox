import { Agent as PiAgent, type AgentEvent as PiEvent, type AgentTool, type BeforeToolCallContext } from "@earendil-works/pi-agent-core";
import type { ToolKind } from "@agentclientprotocol/sdk";
import { clampThinkingLevel, normalizeContext, type Api, type Context, type ImageContent, type Message, type Model, type Models, type TextContent, type UserMessage } from "@earendil-works/pi-ai";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";

import { clipForSummary, cutPoint, resume, summaryAsk } from "./compaction.ts";
import type { Workspace } from "./confined/index.ts";
import { providerId, type GatewayModel } from "./models.ts";
import { respond } from "./respond.ts";
import type { Mode, Session, Store, Usage } from "./store.ts";
import { approvalScope, findTool, baseTools, type Args, type PreparedTool, type ToolOutcome, type ToolSpec } from "./tools/index.ts";

export type AgentEvent =
  | { type: "status"; running: boolean }
  | { type: "text"; delta: string }
  | { type: "thinking"; delta: string }
  | { type: "message"; seq: number; message: Message }
  | { type: "approval"; callId: string; name: string; kind: ToolKind; args: unknown }
  | {
      type: "tool";
      callId: string;
      name: string;
      kind: ToolKind;
      state: "running" | "done" | "error" | "denied";
      args?: unknown;
      outcome?: ToolOutcome;
    }
  | { type: "usage"; usage: Usage; contextTokens: number; contextWindow: number }
  | { type: "max_steps"; limit: number }
  | { type: "cancelled" }
  | { type: "error"; message: string };

type Listener = (event: AgentEvent) => void;

type Run = {
  prompt: UserMessage;
  controller: AbortController;
  approvals: Map<string, (ok: boolean) => void>;
  prepared: Map<string, PreparedTool>;
  denied: Set<string>;
  calls: Map<string, { name: string; args: Args }>;
  runtime?: PiAgent;
  completion?: Promise<void>;
  extraTools: readonly ToolSpec[];
  alwaysAllowed: Set<string>;
  alwaysDenied: Set<string>;
};

export type SendOptions = {
  extraTools?: readonly ToolSpec[];
  alwaysAllowed?: Set<string>;
  alwaysDenied?: Set<string>;
};

export class BusyError extends Error {}
export class NotFoundError extends Error {}

const thinkingLevel = "medium";

const basePrompt = (workspace: string) =>
  [
    "You are loft-agent, an AI agent working for one user inside their own Linux virtual machine.",
    `The workspace is ${workspace}; files there persist between sessions and the user can see them.`,
    "Use the shell and fs tools for files and commands.",
    "Outbound network access goes through an egress proxy that may refuse some hosts.",
    "Be concise.",
  ].join("\n");

export type AgentOptions = {
  store: Store;
  models: Models;
  modelList: GatewayModel[];
  workspace: Workspace;
  maxSteps?: number;
  compactAt?: number;
  keepRecent?: number;
  retryBaseMs?: number;
};

type Defaults = "compactAt" | "keepRecent" | "retryBaseMs";

export class Agent {
  private readonly opts: Omit<AgentOptions, Defaults> & Record<Defaults, number>;
  private readonly runs = new Map<string, Run>();
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(opts: AgentOptions) {
    this.opts = { compactAt: 0.8, keepRecent: 6, retryBaseMs: 1000, ...opts };
  }

  busy(): boolean {
    return this.runs.size > 0;
  }

  running(id: string): boolean {
    return this.runs.has(id);
  }

  subscribe(id: string, fn: Listener): () => void {
    let set = this.listeners.get(id);
    if (set === undefined) this.listeners.set(id, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  emit(id: string, event: AgentEvent): void {
    for (const fn of this.listeners.get(id) ?? []) fn(event);
  }

  model(id: string): Model<Api> {
    const found = this.opts.modelList.some((m) => m.id === id) ? this.opts.models.getModel(providerId, id) : undefined;
    if (found === undefined) throw new NotFoundError(`model ${id} is not entitled`);
    return found;
  }

  async createSession(init: { model?: string; mode?: Mode }): Promise<Session> {
    const model = init.model ?? this.opts.modelList[0]?.id;
    if (model === undefined) throw new NotFoundError("no models");
    this.model(model);
    let prompt = basePrompt(this.opts.workspace.root);
    const agentsMd = await this.opts.workspace.read("AGENTS.md").then(
      (b) => b.toString("utf8"),
      (err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") return "";
        throw err;
      },
    );
    if (agentsMd.trim() !== "") prompt += `\n\nThe workspace AGENTS.md says:\n${agentsMd}`;
    return this.opts.store.createSession({ model, mode: init.mode ?? "ask", systemPrompt: prompt });
  }

  session(id: string): Session {
    const s = this.opts.store.session(id);
    if (s === undefined) throw new NotFoundError(`session ${id} not found`);
    return s;
  }

  setModel(id: string, model: string): Session {
    this.model(model);
    const s = this.opts.store.updateSession(id, { model });
    if (s === undefined) throw new NotFoundError(`session ${id} not found`);
    return s;
  }

  setMode(id: string, mode: Mode): Session {
    const s = this.opts.store.updateSession(id, { mode });
    if (s === undefined) throw new NotFoundError(`session ${id} not found`);
    return s;
  }

  send(id: string, input: string | (TextContent | ImageContent)[], sendOpts: SendOptions = {}): Promise<void> {
    const session = this.session(id);
    if (this.runs.has(id)) throw new BusyError("session is already running");
    const user: UserMessage = { role: "user", content: input, timestamp: Date.now() };
    const run: Run = {
      prompt: user,
      controller: new AbortController(),
      approvals: new Map(),
      prepared: new Map(),
      denied: new Set(),
      calls: new Map(),
      extraTools: sendOpts.extraTools ?? [],
      alwaysAllowed: sendOpts.alwaysAllowed ?? new Set(),
      alwaysDenied: sendOpts.alwaysDenied ?? new Set(),
    };
    this.runs.set(id, run);
    if (this.opts.store.messages(id, true).length === 0) {
      this.opts.store.updateSession(id, { title: deriveTitle(input) });
    }
    this.emit(id, { type: "status", running: true });
    const completion = this.prompt(session, run)
      .catch((err: unknown) => this.emit(id, { type: "error", message: err instanceof Error ? err.message : String(err) }))
      .finally(() => {
        this.runs.delete(id);
        this.emit(id, { type: "status", running: false });
      });
    run.completion = completion;
    return completion;
  }

  cancel(id: string): boolean {
    const run = this.runs.get(id);
    run?.controller.abort();
    run?.runtime?.abort();
    return run !== undefined;
  }

  async shutdown(): Promise<void> {
    const runs = [...this.runs.entries()];
    for (const [id] of runs) this.cancel(id);
    await Promise.all(runs.map(([, run]) => run.completion));
  }

  approve(id: string, callId: string, ok: boolean): boolean {
    const resolve = this.runs.get(id)?.approvals.get(callId);
    resolve?.(ok);
    return resolve !== undefined;
  }

  record(id: string, message: Message): void {
    this.emit(id, { type: "message", seq: this.opts.store.append(id, message), message });
  }

  context(session: Session, extraTools: readonly ToolSpec[] = [], messages = this.opts.store.messages(session.id).map((m) => m.message)): Context {
    const discovery = extraTools.some((t) => t.tool.name === "mcp_list_tools");
    const systemPrompt = discovery
      ? `${session.systemPrompt}\nUse mcp_list_tools to find work-app, computer and Office tools and inspect their exact schemas before invoking them through mcp_call_tool. Prefer the built-in loft-office tools for editable Word, Excel and PowerPoint deliverables. For desktop tools, look up the computer server.`
      : session.systemPrompt;
    return { systemPrompt, tools: [...baseTools, ...extraTools].map((t) => t.tool), messages };
  }

  contextTokens(session: Session, extraTools: readonly ToolSpec[]): number {
    const { messages } = normalizeContext(this.context(session, extraTools));
    return estimateContextTokens(messages.map((m) => ({ ...m, timestamp: 0 }))).tokens;
  }

  respond(session: Session, model: Model<Api>, context: () => Context, signal: AbortSignal, recover?: (reply: { errorMessage?: string }) => boolean) {
    const reasoning = clampThinkingLevel(model, thinkingLevel);
    const options = { signal, sessionId: session.id, cacheRetention: "short" as const };
    return respond({
      model,
      open: (onResponse) =>
        model.reasoning
          ? this.opts.models.streamSimple(model, context(), { ...options, onResponse, ...(reasoning === "off" ? {} : { reasoning }) })
          : this.opts.models.stream(model, context(), { ...options, onResponse }),
      signal,
      baseMs: this.opts.retryBaseMs,
      recover,
    });
  }

  nativeTools(run: Run): AgentTool[] {
    return [...baseTools, ...run.extraTools].map((spec) => ({
      ...spec.tool,
      label: spec.tool.name,
      execute: async (callId, _args, signal) => {
        const prepared = run.prepared.get(callId);
        if (prepared === undefined) throw new Error("tool was not prepared");
        const active = signal ?? run.controller.signal;
        active.throwIfAborted();
        return { ...await prepared.run({ workspace: this.opts.workspace, signal: active }), details: undefined };
      },
    }));
  }

  async prompt(initial: Session, run: Run): Promise<void> {
    const id = initial.id;
    const signal = run.controller.signal;
    const tools = this.nativeTools(run);
    let steps = 0;
    let recoveredImages = false;
    const runtime = new PiAgent({
      initialState: {
        model: this.model(initial.model),
        messages: normalizeContext(this.context(initial, run.extraTools)).messages,
        tools,
      },
      sessionId: id,
      identity: { attribution: null },
      toolExecution: "sequential",
      streamFn: (model, context, options) => {
        recoveredImages = false;
        return this.respond(this.session(id), model, () => recoveredImages ? this.context(this.session(id), run.extraTools) : context, options?.signal ?? signal, (reply) => {
          recoveredImages = /\bimage/i.test(reply.errorMessage ?? "") && this.dropUnseenImages(id);
          return recoveredImages;
        });
      },
      prepareRequest: async () => {
        const session = this.session(id);
        const model = this.model(session.model);
        await this.compact(session, model, run);
        return {
          model,
          thinkingLevel: clampThinkingLevel(model, thinkingLevel),
          context: { tools, messages: normalizeContext(this.context(session, run.extraTools)).messages },
        };
      },
      beforeToolCall: (call, active) => this.prepareTool(id, run, call, active ?? signal),
      finishTurn: ({ message, toolResults }) => {
        steps += 1;
        if (signal.aborted) return { action: "end" };
        const limit = this.opts.maxSteps;
        if (message.stopReason !== "error" && message.stopReason !== "aborted" && toolResults.length > 0 && limit !== undefined && steps >= limit) {
          this.emit(id, { type: "max_steps", limit });
          return { action: "end" };
        }
        return undefined;
      },
    });
    run.runtime = runtime;
    const off = runtime.subscribe((event) => this.project(id, run, event));
    try {
      if (!signal.aborted) await runtime.prompt(run.prompt);
    } finally {
      off();
    }
    if (signal.aborted) this.emit(id, { type: "cancelled" });
  }

  project(id: string, run: Run, event: PiEvent): void {
    switch (event.type) {
      case "message_update": {
        const delta = event.assistantMessageEvent;
        if (delta.type === "text_delta") this.emit(id, { type: "text", delta: delta.delta });
        if (delta.type === "thinking_delta") this.emit(id, { type: "thinking", delta: delta.delta });
        break;
      }
      case "message_end": {
        const { message } = event;
        if (message.role === "system") break;
        if (message.role === "assistant" && message.stopReason === "error") break;
        this.record(id, message);
        break;
      }
      case "tool_execution_start":
        run.calls.set(event.toolCallId, { name: event.toolName, args: event.args as Args });
        break;
      case "tool_execution_end": {
        const call = run.calls.get(event.toolCallId);
        const prepared = run.prepared.get(event.toolCallId);
        const args = prepared?.args ?? call?.args ?? {};
        const spec = findTool(event.toolName, run.extraTools);
        const kind = prepared?.kind ?? inferToolKind(spec, event.toolName, args);
        const state = run.denied.has(event.toolCallId) ? "denied" : event.isError ? "error" : "done";
        const result = event.result as { content: ToolOutcome["content"] };
        this.opts.store.recordToolCall(id, event.toolCallId, event.toolName, args, state, kind);
        this.emit(id, { type: "tool", callId: event.toolCallId, name: event.toolName, kind, state, args, outcome: { content: result.content, isError: event.isError } });
        run.prepared.delete(event.toolCallId);
        run.denied.delete(event.toolCallId);
        run.calls.delete(event.toolCallId);
        break;
      }
      case "turn_end": {
        const session = this.session(id);
        const model = this.model(session.model);
        this.emitUsage(session, model, run);
        if (event.message.role === "assistant" && event.message.stopReason === "error" && !run.controller.signal.aborted) {
          this.emit(id, { type: "error", message: event.message.errorMessage ?? "model request failed" });
        }
        break;
      }
    }
  }

  emitUsage(session: Session, model: Model<Api>, run: Run): void {
    const contextTokens = this.contextTokens(session, run.extraTools);
    this.emit(session.id, { type: "usage", usage: this.opts.store.usage(session.id), contextTokens, contextWindow: model.contextWindow });
  }

  dropUnseenImages(id: string): boolean {
    const stored = this.opts.store.messages(id);
    const unseen = stored.slice(stored.findLastIndex((m) => m.message.role === "assistant") + 1);
    let dropped = false;
    for (const { seq, message } of unseen) {
      if (message.role !== "toolResult" || !message.content.some((b) => b.type === "image")) continue;
      dropped = true;
      const content = message.content.map((b) => (b.type === "image" ? { type: "text" as const, text: "[the model could not read this image]" } : b));
      this.opts.store.replace(id, seq, { ...message, content, isError: true });
    }
    return dropped;
  }

  async prepareTool(id: string, run: Run, call: BeforeToolCallContext, signal: AbortSignal): Promise<{ block: true; reason: string } | undefined> {
    const { id: callId, name } = call.toolCall;
    const spec = findTool(name, run.extraTools);
    if (spec === undefined) return { block: true, reason: `unknown tool ${name}` };
    const args = call.args as Args;
    const prepared = spec.prepare?.(args) ?? {
      args,
      kind: inferToolKind(spec, name, args),
      needsApproval: spec.needsApproval(args),
      run: (ctx) => spec.run(args, ctx),
    };
    run.prepared.set(callId, prepared);
    const store = this.opts.store;
    const scope = approvalScope(name, prepared.args);
    if (this.session(id).mode === "ask" && prepared.needsApproval && !run.alwaysAllowed.has(scope.allow)) {
      if (run.alwaysDenied.has(scope.deny)) {
        run.denied.add(callId);
        return { block: true, reason: "the user denied this tool call" };
      }
      store.recordToolCall(id, callId, name, prepared.args, "pending", prepared.kind);
      const pending = this.wait(run, run.approvals, callId, false);
      this.emit(id, { type: "approval", callId, name, kind: prepared.kind, args: prepared.args });
      const ok = await pending;
      run.approvals.delete(callId);
      if (!ok || signal.aborted) {
        run.denied.add(callId);
        return { block: true, reason: "the user denied this tool call" };
      }
      store.recordToolCall(id, callId, name, prepared.args, "approved", prepared.kind);
    }
    if (signal.aborted) return { block: true, reason: "cancelled by the user" };
    this.emit(id, { type: "tool", callId, name, kind: prepared.kind, state: "running", args: prepared.args });
    return undefined;
  }

  wait<T>(run: Run, pending: Map<string, (v: T) => void>, callId: string, onAbort: T): Promise<T> {
    return new Promise<T>((resolve) => {
      const signal = run.controller.signal;
      if (signal.aborted) {
        resolve(onAbort);
        return;
      }
      const abort = () => resolve(onAbort);
      signal.addEventListener("abort", abort, { once: true });
      pending.set(callId, (v) => {
        signal.removeEventListener("abort", abort);
        resolve(v);
      });
    });
  }

  async compact(session: Session, model: Model<Api>, run: Run): Promise<void> {
    const limit = model.contextWindow * this.opts.compactAt;
    if (limit <= 0 || this.contextTokens(session, run.extraTools) < limit) return;
    const stored = this.opts.store.messages(session.id);
    const messages = stored.map((m) => m.message);
    const cut = cutPoint(messages, { keep: this.opts.keepRecent, budget: limit / 2 });
    if (cut === undefined) return;
    const older = clipForSummary(messages.slice(0, cut), limit / 2);
    const context = this.context(session, run.extraTools, [...older, { role: "user", content: summaryAsk, timestamp: Date.now() }]);
    const summary = await this.respond(session, model, () => context, run.controller.signal).result();
    if (summary.stopReason !== "stop") return;
    this.record(session.id, summary);
    this.opts.store.hideThrough(session.id, this.opts.store.messages(session.id, true).at(-1)?.seq ?? 0);
    const text = summary.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
    for (const m of resume(text, messages.slice(cut), run.prompt)) this.opts.store.append(session.id, m);
  }
}

function inferToolKind(spec: ToolSpec | undefined, name: string, args: Record<string, unknown>): ToolKind {
  if (spec?.kind !== undefined) return spec.kind;
  if (name === "fs") {
    const action = typeof args["action"] === "string" ? args["action"] : "";
    if (action === "write" || action === "edit") return "edit";
    if (action === "delete") return "delete";
    if (action === "search" || action === "list") return "search";
    return "read";
  }
  return "other";
}

function deriveTitle(input: string | (TextContent | ImageContent)[]): string {
  if (typeof input === "string") {
    return input.split("\n")[0]?.slice(0, 60) || "New session";
  }
  for (const b of input) {
    if (b.type === "text" && b.text.trim() !== "") {
      return b.text.split("\n")[0]?.slice(0, 60) || "New session";
    }
  }
  return "New session";
}
