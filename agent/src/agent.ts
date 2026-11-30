import type { ToolKind } from "@agentclientprotocol/sdk";
import { clampThinkingLevel, normalizeContext, type Api, type Context, type ImageContent, type Message, type Model, type Models, type TextContent, type ToolCall, type UserMessage } from "@earendil-works/pi-ai";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";

import { clipForSummary, cutPoint, resume, summaryAsk } from "./compaction.ts";
import type { Workspace } from "./confined/index.ts";
import { providerId, type GatewayModel } from "./models.ts";
import { respond, type Deltas } from "./respond.ts";
import type { Mode, Session, Store, Usage } from "./store.ts";
import { approvalScope, findTool, baseTools, type ToolOutcome, type ToolSpec } from "./tools/index.ts";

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
    "Use the shell and fs tools for files and commands, and any connected MCP tools (such as computer_* when present) to inspect or drive the desktop.",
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
      extraTools: sendOpts.extraTools ?? [],
      alwaysAllowed: sendOpts.alwaysAllowed ?? new Set(),
      alwaysDenied: sendOpts.alwaysDenied ?? new Set(),
    };
    this.runs.set(id, run);
    if (this.opts.store.messages(id, true).length === 0) {
      this.opts.store.updateSession(id, { title: deriveTitle(input) });
    }
    this.emit(id, { type: "message", seq: this.opts.store.append(id, user), message: user });
    this.emit(id, { type: "status", running: true });
    return this.loop(session, run)
      .catch((err: unknown) => this.emit(id, { type: "error", message: err instanceof Error ? err.message : String(err) }))
      .finally(() => {
        this.runs.delete(id);
        this.emit(id, { type: "status", running: false });
      });
  }

  cancel(id: string): boolean {
    const run = this.runs.get(id);
    run?.controller.abort();
    return run !== undefined;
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
    return { systemPrompt: session.systemPrompt, tools: [...baseTools, ...extraTools].map((t) => t.tool), messages };
  }

  contextTokens(session: Session, extraTools: readonly ToolSpec[]): number {
    const { messages } = normalizeContext(this.context(session, extraTools));
    return estimateContextTokens(messages.map((m) => ({ ...m, timestamp: 0 }))).tokens;
  }

  respond(session: Session, model: Model<Api>, context: Context, signal: AbortSignal, deltas?: Deltas) {
    const reasoning = clampThinkingLevel(model, thinkingLevel);
    const options = { signal, sessionId: session.id, cacheRetention: "short" as const };
    return respond({
      open: (onResponse) =>
        model.reasoning
          ? this.opts.models.streamSimple(model, context, { ...options, onResponse, ...(reasoning === "off" ? {} : { reasoning }) })
          : this.opts.models.stream(model, context, { ...options, onResponse }),
      signal,
      baseMs: this.opts.retryBaseMs,
      deltas,
    });
  }

  async loop(initial: Session, run: Run): Promise<void> {
    const id = initial.id;
    const signal = run.controller.signal;
    for (let step = 0; this.opts.maxSteps === undefined || step < this.opts.maxSteps; step++) {
      const session = this.session(id);
      const model = this.model(session.model);
      await this.compact(session, model, run);
      const reply = await this.respond(session, model, this.context(session, run.extraTools), signal, {
        text: (delta) => this.emit(id, { type: "text", delta }),
        thinking: (delta) => this.emit(id, { type: "thinking", delta }),
      });
      if (reply.stopReason === "error") {
        if (/\bimage/i.test(reply.errorMessage ?? "") && this.dropUnseenImages(id)) continue;
        this.emitUsage(session, model, run);
        this.emit(id, { type: "error", message: reply.errorMessage ?? "model request failed" });
        return;
      }
      this.record(id, reply);
      this.emitUsage(session, model, run);
      const calls = reply.content.filter((b): b is ToolCall => b.type === "toolCall");
      if (reply.stopReason === "aborted" || calls.length === 0) {
        if (signal.aborted) this.emit(id, { type: "cancelled" });
        return;
      }
      for (const call of calls) {
        const outcome = signal.aborted
          ? { content: [{ type: "text" as const, text: "cancelled by the user" }], isError: true }
          : await this.runTool(session, run, call);
        this.record(id, { role: "toolResult", toolCallId: call.id, toolName: call.name, content: outcome.content, isError: outcome.isError, timestamp: Date.now() });
      }
      if (signal.aborted) {
        this.emit(id, { type: "cancelled" });
        return;
      }
    }
    if (this.opts.maxSteps !== undefined) {
      this.emit(id, { type: "max_steps", limit: this.opts.maxSteps });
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

  async runTool(session: Session, run: Run, call: ToolCall): Promise<ToolOutcome> {
    const id = session.id;
    const store = this.opts.store;
    const spec = findTool(call.name, run.extraTools);
    if (spec === undefined) return { content: [{ type: "text", text: `unknown tool ${call.name}` }], isError: true };
    const args = call.arguments as Record<string, unknown>;
    const kind = inferToolKind(spec, call.name, args);
    const mode = this.session(id).mode;
    const scope = approvalScope(call.name, args);
    if (mode === "ask" && spec.needsApproval(args) && !run.alwaysAllowed.has(scope.allow)) {
      if (run.alwaysDenied.has(scope.deny)) {
        store.recordToolCall(id, call.id, call.name, args, "denied");
        this.emit(id, { type: "tool", callId: call.id, name: call.name, kind, state: "denied", args });
        return { content: [{ type: "text", text: "the user denied this tool call" }], isError: true };
      }
      store.recordToolCall(id, call.id, call.name, args, "pending");
      this.emit(id, { type: "approval", callId: call.id, name: call.name, kind, args });
      const ok = await this.wait(run, run.approvals, call.id, false);
      run.approvals.delete(call.id);
      if (!ok) {
        store.recordToolCall(id, call.id, call.name, args, "denied");
        this.emit(id, { type: "tool", callId: call.id, name: call.name, kind, state: "denied", args });
        return { content: [{ type: "text", text: "the user denied this tool call" }], isError: true };
      }
      store.recordToolCall(id, call.id, call.name, args, "approved");
    }
    this.emit(id, { type: "tool", callId: call.id, name: call.name, kind, state: "running", args });
    let outcome: ToolOutcome;
    try {
      outcome = await spec.run(args, {
        workspace: this.opts.workspace,
        signal: run.controller.signal,
      });
    } catch (err) {
      outcome = { content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }], isError: true };
    }
    const state = outcome.isError ? "error" : "done";
    store.recordToolCall(id, call.id, call.name, args, state);
    this.emit(id, { type: "tool", callId: call.id, name: call.name, kind, state, outcome });
    return outcome;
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
    const summary = await this.respond(session, model, context, run.controller.signal);
    if (summary.stopReason !== "stop") return;
    this.record(session.id, summary);
    this.opts.store.hideThrough(session.id, this.opts.store.messages(session.id, true).at(-1)?.seq ?? 0);
    const text = summary.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
    for (const m of resume(text, messages.slice(cut), run.prompt)) this.opts.store.append(session.id, m);
  }
}

function inferToolKind(spec: ToolSpec, name: string, args: Record<string, unknown>): ToolKind {
  if (spec.kind !== undefined) return spec.kind;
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
