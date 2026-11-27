import type { Api, AssistantMessage, Message, Model, Models, ToolCall, UserMessage } from "@earendil-works/pi-ai";

import type { Workspace } from "./confined/index.ts";
import { providerId, type GatewayModel } from "./models.ts";
import type { Mode, Session, Store, Usage } from "./store.ts";
import type { Cua } from "./tools/computer.ts";
import { findTool, tools, type ToolOutcome } from "./tools/index.ts";

export type AgentEvent =
  | { type: "status"; running: boolean }
  | { type: "text"; delta: string }
  | { type: "thinking"; delta: string }
  | { type: "message"; seq: number; message: Message }
  | { type: "approval"; callId: string; name: string; args: unknown }
  | { type: "question"; callId: string; question: string }
  | { type: "tool"; callId: string; name: string; state: "running" | "done" | "error" | "denied" }
  | { type: "usage"; usage: Usage }
  | { type: "error"; message: string };

type Listener = (event: AgentEvent) => void;

type Run = {
  controller: AbortController;
  approvals: Map<string, (ok: boolean) => void>;
  questions: Map<string, (answer: string) => void>;
};

export class BusyError extends Error {}
export class NotFoundError extends Error {}

const basePrompt = (workspace: string) =>
  [
    "You are loft-agent, an AI agent working for one user inside their own Linux virtual machine.",
    `The workspace is ${workspace}; files there persist between sessions and the user can see them.`,
    "Use the shell and fs tools for files and commands, and the computer tool to drive the Chromium desktop the user can also watch.",
    "Outbound network access goes through an egress proxy that may refuse some hosts.",
    "Ask the user with ask_user when a decision is theirs to make. Be concise.",
  ].join("\n");

export type AgentOptions = {
  store: Store;
  models: Models;
  modelList: GatewayModel[];
  workspace: Workspace;
  cua: Cua;
  stepLimit?: number;
  compactAt?: number;
  keepRecent?: number;
};

export class Agent {
  readonly opts: Required<AgentOptions>;
  readonly runs = new Map<string, Run>();
  readonly listeners = new Map<string, Set<Listener>>();

  constructor(opts: AgentOptions) {
    this.opts = { stepLimit: 50, compactAt: 0.8, keepRecent: 6, ...opts };
  }

  busy(): boolean {
    return this.runs.size > 0;
  }

  running(id: string): boolean {
    return this.runs.has(id);
  }

  subscribe(id: string, fn: Listener): () => void {
    const set = this.listeners.get(id) ?? new Set<Listener>();
    set.add(fn);
    this.listeners.set(id, set);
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

  send(id: string, text: string): Promise<void> {
    const session = this.session(id);
    if (this.runs.has(id)) throw new BusyError("session is already running");
    const run: Run = { controller: new AbortController(), approvals: new Map(), questions: new Map() };
    this.runs.set(id, run);
    if (this.opts.store.messages(id, true).length === 0) {
      this.opts.store.updateSession(id, { title: text.split("\n")[0]?.slice(0, 60) || "New session" });
    }
    const user: UserMessage = { role: "user", content: text, timestamp: Date.now() };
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

  answer(id: string, callId: string, answer: string): boolean {
    const resolve = this.runs.get(id)?.questions.get(callId);
    resolve?.(answer);
    return resolve !== undefined;
  }

  record(id: string, message: Message): void {
    this.emit(id, { type: "message", seq: this.opts.store.append(id, message), message });
  }

  context(session: Session) {
    return {
      systemPrompt: session.systemPrompt,
      tools: tools.map((t) => t.tool),
      messages: this.opts.store.messages(session.id).map((m) => m.message),
    };
  }

  async loop(initial: Session, run: Run): Promise<void> {
    const id = initial.id;
    const signal = run.controller.signal;
    for (let step = 0; step < this.opts.stepLimit; step++) {
      const session = this.session(id);
      const model = this.model(session.model);
      await this.compact(session, model, signal);
      const stream = this.opts.models.stream(model, this.context(session), { signal, sessionId: id, cacheRetention: "short" });
      for await (const event of stream) {
        if (event.type === "text_delta") this.emit(id, { type: "text", delta: event.delta });
        if (event.type === "thinking_delta") this.emit(id, { type: "thinking", delta: event.delta });
      }
      const reply = await stream.result();
      this.record(id, reply);
      this.emit(id, { type: "usage", usage: this.opts.store.usage(id) });
      if (reply.stopReason === "error") {
        this.emit(id, { type: "error", message: reply.errorMessage ?? "model request failed" });
        return;
      }
      const calls = reply.content.filter((b): b is ToolCall => b.type === "toolCall");
      if (reply.stopReason === "aborted" || calls.length === 0) return;
      for (const call of calls) {
        const outcome = signal.aborted ? { content: [{ type: "text" as const, text: "cancelled by the user" }], isError: true } : await this.runTool(session, run, call);
        this.record(id, { role: "toolResult", toolCallId: call.id, toolName: call.name, content: outcome.content, isError: outcome.isError, timestamp: Date.now() });
      }
      if (signal.aborted) return;
    }
    this.emit(id, { type: "error", message: `stopped after ${this.opts.stepLimit} steps` });
  }

  async runTool(session: Session, run: Run, call: ToolCall): Promise<ToolOutcome> {
    const id = session.id;
    const store = this.opts.store;
    const spec = findTool(call.name);
    if (spec === undefined) return { content: [{ type: "text", text: `unknown tool ${call.name}` }], isError: true };
    const args = call.arguments as Record<string, unknown>;
    const mode = this.session(id).mode;
    if (mode === "ask" && spec.needsApproval(args)) {
      store.recordToolCall(id, call.id, call.name, args, "pending");
      this.emit(id, { type: "approval", callId: call.id, name: call.name, args });
      const ok = await this.wait(run, run.approvals, call.id, false);
      run.approvals.delete(call.id);
      if (!ok) {
        store.recordToolCall(id, call.id, call.name, args, "denied");
        this.emit(id, { type: "tool", callId: call.id, name: call.name, state: "denied" });
        return { content: [{ type: "text", text: "the user denied this tool call" }], isError: true };
      }
      store.recordToolCall(id, call.id, call.name, args, "approved");
    }
    this.emit(id, { type: "tool", callId: call.id, name: call.name, state: "running" });
    const outcome = await spec
      .run(args, {
        workspace: this.opts.workspace,
        cua: this.opts.cua,
        signal: run.controller.signal,
        askUser: async (question) => {
          this.emit(id, { type: "question", callId: call.id, question });
          const answer = await this.wait(run, run.questions, call.id, "");
          run.questions.delete(call.id);
          return answer === "" ? "the user did not answer" : answer;
        },
      })
      .catch((err: unknown): ToolOutcome => ({ content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }], isError: true }));
    const state = outcome.isError ? "error" : "done";
    store.recordToolCall(id, call.id, call.name, args, state);
    this.emit(id, { type: "tool", callId: call.id, name: call.name, state });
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

  async compact(session: Session, model: Model<Api>, signal: AbortSignal): Promise<void> {
    const stored = this.opts.store.messages(session.id);
    const lastAssistant = stored
      .map((m) => m.message)
      .filter((m): m is AssistantMessage => m.role === "assistant")
      .at(-1);
    if (lastAssistant === undefined) return;
    const u = lastAssistant.usage;
    if (u.input + u.cacheRead + u.cacheWrite + u.output < model.contextWindow * this.opts.compactAt) return;
    let cut = -1;
    for (let i = stored.length - this.opts.keepRecent; i > 0; i--) {
      if (stored[i]?.message.role === "user") {
        cut = i;
        break;
      }
    }
    const first = stored[cut];
    if (cut <= 0 || first === undefined || first.message.role !== "user") return;
    const older = stored.slice(0, cut).map((m) => m.message);
    const ask: UserMessage = {
      role: "user",
      content: "Summarize the conversation so far for your own future reference: the user's goals, decisions made, files touched, and open tasks. Reply with the summary only.",
      timestamp: Date.now(),
    };
    const summary = await this.opts.models.complete(model, { systemPrompt: session.systemPrompt, tools: tools.map((t) => t.tool), messages: [...older, ask] }, { signal, sessionId: session.id, cacheRetention: "short" });
    this.record(session.id, summary);
    if (summary.stopReason !== "stop") return;
    const text = summary.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n");
    const kept = stored.slice(cut).map((m) => m.message);
    this.opts.store.hideThrough(session.id, this.opts.store.messages(session.id, true).at(-1)?.seq ?? 0);
    const original = first.message.content;
    const merged: UserMessage = {
      role: "user",
      content: typeof original === "string" ? `Summary of the earlier conversation:\n${text}\n\n${original}` : [{ type: "text", text: `Summary of the earlier conversation:\n${text}` }, ...original],
      timestamp: first.message.timestamp,
    };
    this.opts.store.append(session.id, merged);
    for (const m of kept.slice(1)) this.opts.store.append(session.id, m);
  }
}
