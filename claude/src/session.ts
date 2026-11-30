import { randomUUID } from "node:crypto";
import { RequestError, type AvailableCommand, type ContentBlock, type McpServer, type RequestPermissionRequest, type RequestPermissionResponse, type SessionConfigOption, type SessionUpdate, type StopReason } from "@agentclientprotocol/sdk";
import type { CanUseTool, PermissionMode, SDKMessage, SDKResultMessage, SDKUserMessage, SessionMessage, SlashCommand } from "@anthropic-ai/claude-agent-sdk";
import type { Config } from "./config.ts";
import { accountCatalog, accountDefault, contextWindow, matchModel, wireId, type Catalog, type Model } from "./models.ts";
import { decisionFrom, exitPlanTool, permissionOptions, permissionResult, type Decision } from "./permissions.ts";
import { userMessage } from "./prompt.ts";
import { Runner, type QueryFunction } from "./runner.ts";
import { errorText, logFailure, within } from "./timing.ts";
import { boundedInput, inputContent, toolKind, toolLocations, toolTitle } from "./tools.ts";
import { Updates } from "./updates.ts";

export type Client = {
  update: (sessionId: string, update: SessionUpdate) => Promise<void>;
  requestPermission: (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>;
};

export type Timings = { idleRelease: number; interrupt: number; settle: number };

export const defaultTimings: Timings = { idleRelease: 2 * 60_000, interrupt: 10_000, settle: 10_000 };

export type SessionOptions = {
  id: string;
  cwd: string;
  config: Config;
  catalog: Catalog | undefined;
  servers: readonly McpServer[];
  client: Client;
  query: QueryFunction;
  timings: Timings;
};

type Turn = {
  settled: PromiseWithResolvers<StopReason>;
  cancelled: boolean;
  started: boolean;
  result?: SDKResultMessage;
  failure?: { text: string; signedOut: boolean };
  fallback?: NodeJS.Timeout;
};

const modeNames: { value: PermissionMode; name: string; description: string }[] = [
  { value: "default", name: "Ask before actions", description: "Asks before changing files or running commands" },
  { value: "acceptEdits", name: "Accept file edits", description: "Changes files without asking, asks before other actions" },
  { value: "plan", name: "Plan first", description: "Looks around and proposes a plan before doing anything" },
  { value: "auto", name: "Let Claude decide", description: "Claude asks only when an action looks risky" },
  { value: "bypassPermissions", name: "Run automatically", description: "Never asks" },
];

const hiddenCommands = new Set(["cost", "keybindings-help", "login", "logout", "output-style:new", "release-notes", "todos", "clear"]);
const lostTranscript = /No conversation found with session ID/;
const diagnostics = /^\[ede_diagnostic\]/;

function commandsFor(commands: readonly SlashCommand[]): AvailableCommand[] {
  return commands
    .filter(({ name }) => !hiddenCommands.has(name))
    .map(({ name, description, argumentHint }) => ({ name, description, ...(argumentHint ? { input: { hint: argumentHint } } : {}) }));
}

function errorLines(errors: readonly string[]): string {
  return errors.filter((line) => !diagnostics.test(line)).join("\n");
}

function interrupted(result: SDKResultMessage): boolean {
  if (result.terminal_reason === "aborted_tools" || result.terminal_reason === "aborted_streaming") return true;
  return result.subtype !== "success" && /interrupt/i.test(errorLines(result.errors));
}

export class Session {
  readonly id: string;
  readonly cwd: string;
  private readonly opts: SessionOptions;
  private readonly updates: Updates;
  private outbox: Promise<void> = Promise.resolve();
  private nativeId: string;
  private resume: boolean;
  private catalog: Catalog | undefined;
  private model: string | undefined;
  private mode: PermissionMode = "default";
  private runner: Runner | undefined;
  private opening: Promise<Runner> | undefined;
  private closing: Promise<void> | undefined;
  private turn: Turn | undefined;
  private busy = false;
  private background = 0;
  private awaitingAnswer = 0;
  private idleTimer: NodeJS.Timeout | undefined;
  private earlierCost = 0;
  private runnerCost = 0;
  private commands: AvailableCommand[] | undefined;
  private announced: string | undefined;
  private unavailable: string[] = [];
  private readonly reported = new Set<string>();
  private disposed = false;
  private readonly windows = new Map<string, number>();

  constructor(opts: SessionOptions, resume: boolean) {
    this.opts = opts;
    this.id = opts.id;
    this.cwd = opts.cwd;
    this.nativeId = opts.id;
    this.resume = resume;
    this.catalog = opts.catalog;
    this.updates = new Updates(opts.cwd, (update) => this.emit(update));
  }

  get models(): Catalog | undefined {
    return this.catalog;
  }

  configOptions(): SessionConfigOption[] {
    const catalog = this.catalog ?? { models: [{ id: accountDefault, name: "Default" }], preferred: accountDefault };
    return [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: this.currentModel(catalog).id,
        options: catalog.models.map(({ id, name, description }) => ({ value: id, name, description })),
      },
      {
        id: "mode",
        name: "Approval mode",
        category: "mode",
        type: "select",
        currentValue: this.mode,
        options: this.modes(catalog),
      },
    ];
  }

  async open(): Promise<void> {
    await this.ensureOpen();
    this.scheduleRelease();
  }

  announce(): void {
    if (this.commands !== undefined) this.emit({ sessionUpdate: "available_commands_update", availableCommands: this.commands });
  }

  async replay(messages: readonly SessionMessage[]): Promise<void> {
    for (const message of messages) this.updates.history(message);
    this.updates.failOpenTools();
    await this.outbox;
    const { model } = this.updates;
    if (model !== undefined && this.catalog !== undefined) this.model = matchModel(this.catalog, model)?.id;
  }

  async learnModels(): Promise<void> {
    if (this.catalog !== undefined) return;
    const wire = this.updates.model;
    await this.open();
    if (wire !== undefined && this.catalog !== undefined) {
      const match = matchModel(this.catalog, wire);
      if (match !== undefined) await this.setModel(match.id);
    }
  }

  async setConfig(configId: string, value: string): Promise<void> {
    if (configId === "model") return this.setModel(value);
    if (configId === "mode") return this.setMode(value);
    throw RequestError.invalidParams({}, `unknown config option ${configId}`);
  }

  async prompt(blocks: readonly ContentBlock[]): Promise<StopReason> {
    if (this.turn !== undefined) throw RequestError.invalidRequest({}, "Claude Code is still answering the previous message.");
    const message = userMessage(blocks);
    if (message === undefined) throw RequestError.invalidParams({}, "prompt has no supported content blocks");
    const turn: Turn = { settled: Promise.withResolvers<StopReason>(), cancelled: false, started: false };
    this.turn = turn;
    clearTimeout(this.idleTimer);
    this.updates.startTurn();
    if (this.runner !== undefined && this.opening === undefined) this.reportTools();
    try {
      const [reason] = await Promise.all([turn.settled.promise, this.begin(turn, message)]);
      return reason;
    } finally {
      await this.outbox;
      this.scheduleRelease();
    }
  }

  private async begin(turn: Turn, message: SDKUserMessage): Promise<void> {
    try {
      const runner = await this.ensureOpen();
      if (this.turn !== turn) return;
      turn.started = true;
      runner.push(message);
    } catch (err) {
      this.settle(turn, err);
    }
  }

  async cancel(): Promise<void> {
    const { turn } = this;
    if (turn === undefined || turn.cancelled) return;
    turn.cancelled = true;
    const { runner } = this;
    if (runner !== undefined && turn.started) {
      const { interrupt } = this.opts.timings;
      try {
        await within(runner.query.interrupt(), interrupt, "Claude Code did not answer the stop request.");
        await within(turn.settled.promise, interrupt, "Claude Code did not stop in time.");
      } catch (err) {
        logFailure("stop")(err);
      }
    }
    this.settle(turn);
    await this.release();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.turn !== undefined) {
      this.turn.cancelled = true;
      this.settle(this.turn);
    }
    await this.release();
  }

  private currentModel(catalog: Catalog): Model {
    return (
      catalog.models.find(({ id }) => id === (this.model ?? catalog.preferred)) ??
      catalog.models.find(({ id }) => id === catalog.preferred) ?? { id: accountDefault, name: "Default" }
    );
  }

  private modes(catalog: Catalog) {
    const auto = this.currentModel(catalog).supportsAuto === true;
    return modeNames.filter(({ value }) => value !== "auto" || auto || this.mode === "auto");
  }

  private queryModel(): string | undefined {
    const id = this.model ?? (this.opts.config.gateway === undefined ? undefined : this.catalog?.preferred);
    return id === accountDefault ? undefined : id;
  }

  private async setModel(value: string): Promise<void> {
    const model = this.catalog?.models.find(({ id }) => id === value);
    if (model === undefined) throw RequestError.invalidParams({}, `unknown model ${value}`);
    await this.runner?.query.setModel(value === accountDefault ? undefined : value);
    this.model = value;
    if (this.mode === "auto" && model.supportsAuto !== true) await this.setMode("default");
  }

  private async setMode(value: string): Promise<void> {
    const mode = modeNames.find((known) => known.value === value)?.value;
    if (mode === undefined || (this.catalog !== undefined && !this.modes(this.catalog).some((known) => known.value === mode))) {
      throw RequestError.invalidParams({}, `unknown mode ${value}`);
    }
    await this.runner?.query.setPermissionMode(mode);
    this.mode = mode;
  }

  private emit(update: SessionUpdate): void {
    this.outbox = this.outbox.then(() => this.opts.client.update(this.id, update)).catch(logFailure("session update"));
  }

  private async ensureOpen(): Promise<Runner> {
    while (this.closing !== undefined) await this.closing;
    if (this.disposed) throw RequestError.internalError({}, "This task is closed.");
    if (this.opening !== undefined) return this.opening;
    if (this.runner !== undefined) return this.runner;
    this.opening = this.start().finally(() => {
      this.opening = undefined;
    });
    return this.opening;
  }

  private async start(): Promise<Runner> {
    let lost = false;
    const runner = new Runner({
      config: this.opts.config,
      cwd: this.cwd,
      nativeId: this.nativeId,
      resume: this.resume,
      model: this.queryModel(),
      mode: this.mode,
      canUseTool: this.canUseTool,
      query: this.opts.query,
      onMessage: (message) => {
        if (message.type === "result" && message.subtype !== "success") lost ||= lostTranscript.test(errorLines(message.errors));
        if (this.runner === runner) this.handle(message);
      },
    });
    this.runner = runner;
    runner.ended.then((failure) => this.onEnded(runner, failure)).catch(logFailure("session end"));
    try {
      const { models, commands, account } = await runner.initialize();
      if (this.opts.config.gateway === undefined) {
        const signedIn = account.tokenSource !== "none" || account.apiKeySource || account.email || account.subscriptionType;
        if (account.apiProvider === "firstParty" && !signedIn) throw RequestError.authRequired();
        this.catalog = accountCatalog(models);
      }
      const unavailable = await runner.connect(this.opts.servers);
      if (this.runner !== runner) throw new Error("Claude Code stopped before it was ready.");
      this.commands = commandsFor(commands);
      this.unavailable = unavailable.filter((name) => !this.reported.has(name));
      if (this.turn !== undefined) this.reportTools();
      return runner;
    } catch (err) {
      if (this.runner === runner) this.runner = undefined;
      await runner.close();
      lost ||= lostTranscript.test(runner.stderr());
      if (lost && this.resume && !this.disposed) {
        this.resume = false;
        this.nativeId = randomUUID();
        return this.start();
      }
      if (err instanceof RequestError) throw err;
      throw RequestError.internalError({}, [errorText(err), runner.stderr()].filter((part) => part !== "").join("\n"));
    }
  }

  private reportTools(): void {
    const commands = JSON.stringify(this.commands);
    if (commands !== this.announced) this.announce();
    this.announced = commands;
    for (const name of this.unavailable.splice(0)) {
      this.reported.add(name);
      this.emit({
        sessionUpdate: "tool_call",
        toolCallId: `connector-${randomUUID()}`,
        title: `Connect to ${name}`,
        kind: "other",
        status: "failed",
        content: [{ type: "content", content: { type: "text", text: `${name} could not be started, so it can't be used in this task. Everything else still works.` } }],
      });
    }
  }

  private release(): Promise<void> {
    clearTimeout(this.idleTimer);
    const { runner } = this;
    if (runner === undefined) return this.closing ?? Promise.resolve();
    this.runner = undefined;
    this.finishRunner();
    this.closing = runner.close().finally(() => {
      this.closing = undefined;
    });
    return this.closing;
  }

  private finishRunner(): void {
    this.earlierCost += this.runnerCost;
    this.runnerCost = 0;
    this.background = 0;
    this.busy = false;
  }

  private scheduleRelease(): void {
    clearTimeout(this.idleTimer);
    if (this.runner === undefined || this.turn !== undefined || this.busy || this.background > 0 || this.awaitingAnswer > 0) return;
    this.idleTimer = setTimeout(() => {
      this.release().catch(logFailure("idle release"));
    }, this.opts.timings.idleRelease);
    this.idleTimer.unref();
  }

  private onEnded(runner: Runner, failure: string | undefined): void {
    if (this.runner !== runner) return;
    this.runner = undefined;
    this.finishRunner();
    const { turn } = this;
    if (turn === undefined || this.opening !== undefined) return;
    if (turn.result !== undefined || turn.cancelled) this.settle(turn);
    else this.settle(turn, RequestError.internalError({}, failure ?? ["Claude Code stopped unexpectedly.", runner.stderr()].filter((part) => part !== "").join("\n")));
  }

  private handle(message: SDKMessage): void {
    switch (message.type) {
      case "stream_event":
        this.updates.partial(message);
        if (message.parent_tool_use_id === null && message.event.type === "message_delta") this.reportUsage();
        return;
      case "assistant": {
        const { error } = message;
        if (error !== undefined && message.parent_tool_use_id === null) {
          const text = message.message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
          if (this.turn !== undefined) this.turn.failure = { text, signedOut: error === "authentication_failed" && !/\b403\b/.test(text) };
        } else {
          this.updates.assistant(message);
        }
        return;
      }
      case "user":
        this.updates.user(message);
        return;
      case "result":
        this.handleResult(message);
        return;
      case "conversation_reset":
        this.nativeId = message.new_conversation_id;
        return;
      case "system":
        this.handleSystem(message);
        return;
      default:
        return;
    }
  }

  private handleSystem(message: Extract<SDKMessage, { type: "system" }>): void {
    switch (message.subtype) {
      case "init":
        this.nativeId = message.session_id;
        this.resume = true;
        this.adoptMode(message.permissionMode);
        return;
      case "status":
        if (message.permissionMode !== undefined) this.adoptMode(message.permissionMode);
        return;
      case "session_state_changed":
        this.busy = message.state !== "idle";
        if (message.state === "idle" && this.turn?.result !== undefined) this.settle(this.turn);
        if (message.state === "idle") this.scheduleRelease();
        return;
      case "background_tasks_changed":
        this.background = message.tasks.length;
        this.scheduleRelease();
        return;
      case "commands_changed":
        this.commands = commandsFor(message.commands);
        this.announce();
        return;
      case "informational":
        if (message.level === "warning") this.updates.say(message.content);
        return;
      case "local_command_output":
      case "model_refusal_fallback":
      case "model_refusal_no_fallback":
        this.updates.say(message.content);
        return;
      default:
        return;
    }
  }

  private adoptMode(mode: PermissionMode): void {
    if (mode === this.mode || !modeNames.some(({ value }) => value === mode)) return;
    this.mode = mode;
    this.emit({ sessionUpdate: "config_option_update", configOptions: this.configOptions() });
  }

  private handleResult(message: SDKResultMessage): void {
    this.runnerCost = message.total_cost_usd;
    this.reportUsage(message);
    const { turn } = this;
    if (turn === undefined || message.origin?.kind === "task-notification") return;
    turn.result = message;
    clearTimeout(turn.fallback);
    turn.fallback = setTimeout(() => {
      if (this.background === 0) this.settle(turn);
    }, this.opts.timings.settle);
  }

  private reportUsage(result?: SDKResultMessage): void {
    const { contextTokens, model } = this.updates;
    if (contextTokens === 0 || model === undefined) return;
    for (const [id, usage] of Object.entries(result?.modelUsage ?? {})) this.windows.set(wireId(id), usage.contextWindow);
    const known = this.catalog === undefined ? undefined : matchModel(this.catalog, model, this.currentModel(this.catalog));
    const size = this.opts.config.gateway === undefined ? (this.windows.get(wireId(model)) ?? contextWindow(known)) : contextWindow(known);
    if (size === undefined) return;
    const amount = this.earlierCost + this.runnerCost;
    this.emit({
      sessionUpdate: "usage_update",
      used: contextTokens,
      size,
      ...(this.opts.config.gateway === undefined ? {} : { cost: { amount, currency: "USD" } }),
    });
  }

  private settle(turn: Turn, failure?: unknown): void {
    if (this.turn !== turn) return;
    this.turn = undefined;
    clearTimeout(turn.fallback);
    this.updates.failOpenTools();
    if (turn.cancelled) {
      turn.settled.resolve("cancelled");
      return;
    }
    const error = failure ?? this.turnError(turn);
    if (error !== undefined) {
      turn.settled.reject(error);
      return;
    }
    turn.settled.resolve(this.stopReason(turn));
  }

  private stopReason({ result, failure }: Turn): StopReason {
    if (result === undefined) return "cancelled";
    if (interrupted(result)) return "cancelled";
    if (failure !== undefined) this.updates.say(failure.text);
    if (result.subtype === "error_max_turns") return "max_turn_requests";
    if (result.subtype === "success" && !this.updates.spokeThisTurn) this.updates.say(result.result);
    if (result.stop_reason === "refusal") return "refusal";
    return result.stop_reason === "max_tokens" ? "max_tokens" : "end_turn";
  }

  private turnError({ result, failure }: Turn): RequestError | undefined {
    if (result === undefined) return undefined;
    if (interrupted(result)) return undefined;
    if (failure?.signedOut === true && this.opts.config.gateway === undefined) return RequestError.authRequired();
    if (result.subtype === "error_max_turns") return undefined;
    if (result.subtype === "success") {
      if (!result.is_error) return undefined;
      const text = failure?.text ?? result.result;
      const status = result.api_error_status;
      const prefix = typeof status === "number" && !text.includes(String(status)) ? `${status}: ` : "";
      return RequestError.internalError({}, `${prefix}${text || "Claude Code could not finish this reply."}`);
    }
    const text = errorLines(result.errors);
    return RequestError.internalError({}, text || failure?.text || "Claude Code could not finish this reply.");
  }

  private readonly canUseTool: CanUseTool = async (toolName, toolInput, options) => {
    const { toolUseID, suggestions, signal } = options;
    if (this.mode === "bypassPermissions" && toolName !== exitPlanTool) return permissionResult({ toolName, toolInput, toolUseID, decision: "allow" });
    this.updates.toolUse(toolUseID, toolName, toolInput);
    if (toolName === exitPlanTool && typeof toolInput["plan"] === "string") this.updates.say(toolInput["plan"]);
    await this.outbox;
    this.awaitingAnswer++;
    try {
      const decision = await this.ask(toolName, toolInput, toolUseID, signal);
      return permissionResult({ toolName, toolInput, toolUseID, decision, ...(suggestions === undefined ? {} : { suggestions }) });
    } finally {
      this.awaitingAnswer--;
      this.scheduleRelease();
    }
  };

  private async ask(toolName: string, toolInput: Record<string, unknown>, toolUseID: string, signal: AbortSignal): Promise<Decision> {
    if (signal.aborted) return "cancel";
    const locations = toolLocations(toolInput, this.cwd);
    const content = inputContent(toolName, toolInput, this.cwd);
    const aborted = Promise.withResolvers<Decision>();
    const abort = () => aborted.resolve("cancel");
    signal.addEventListener("abort", abort, { once: true });
    const answered = this.opts.client
      .requestPermission({
        sessionId: this.id,
        toolCall: {
          toolCallId: toolUseID,
          title: toolTitle(toolName, toolInput, this.cwd),
          kind: toolKind(toolName),
          rawInput: boundedInput(toolInput),
          ...(locations === undefined ? {} : { locations }),
          ...(content.length === 0 ? {} : { content }),
        },
        options: permissionOptions(toolName),
      })
      .then(({ outcome }) => decisionFrom(outcome));
    try {
      return await Promise.race([answered, aborted.promise]);
    } catch (err) {
      logFailure("permission request")(err);
      return "cancel";
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
}

