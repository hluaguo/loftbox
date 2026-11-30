import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { client, type ClientContext, type McpServer, type RequestPermissionRequest, type RequestPermissionResponse, type SessionUpdate } from "@agentclientprotocol/sdk";
import type { McpServerConfig, Options, PermissionMode, Query, SDKControlInitializeResponse, SDKMessage, SDKSessionInfo, SDKUserMessage, SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import { createServer } from "../src/acp.ts";
import { loadConfig, type Config } from "../src/config.ts";
import type { QueryFunction } from "../src/runner.ts";
import { defaultTimings, type Timings } from "../src/session.ts";

export const gatewayModels = [
  { id: "fast-model", name: "Fast", api: "anthropic-messages", contextWindow: 200_000 },
  { id: "deep-model", name: "Deep", api: "anthropic-messages", contextWindow: 1_000_000 },
  { id: "other-model", name: "Other", api: "openai-responses", contextWindow: 1000 },
];

const account = { tokenSource: "none", apiKeySource: "ANTHROPIC_API_KEY", apiProvider: "firstParty" } as const;

export type Turn = (claude: FakeClaude, text: string) => Promise<void> | void;

export class FakeClaude {
  readonly options: Options;
  readonly calls: string[] = [];
  servers: Record<string, McpServerConfig> = {};
  closed = false;
  interrupted = Promise.withResolvers<void>();
  private readonly script: Script;
  private readonly outbox: SDKMessage[] = [];
  private wake: (() => void) | undefined;

  constructor(prompt: AsyncIterable<SDKUserMessage>, options: Options, script: Script) {
    this.options = options;
    this.script = script;
    void this.consume(prompt);
  }

  send(message: object): void {
    this.outbox.push({ uuid: randomUUID(), session_id: this.id, ...message } as SDKMessage);
    this.wake?.();
  }

  state(state: "idle" | "running"): void {
    this.send({ type: "system", subtype: "session_state_changed", state });
  }

  init(): void {
    this.send({ type: "system", subtype: "init", permissionMode: this.mode });
  }

  stream(text: string, id = "msg_1"): void {
    const event = (value: object) => this.send({ type: "stream_event", parent_tool_use_id: null, event: value });
    event({ type: "message_start", message: { id, model: "fast-model", usage: { input_tokens: 100, cache_read_input_tokens: 5, cache_creation_input_tokens: 0 } } });
    event({ type: "content_block_delta", delta: { type: "text_delta", text } });
    this.assistant([{ type: "text", text }], { id });
    event({ type: "message_delta", usage: { output_tokens: 7 } });
  }

  assistant(content: object[], extra: { id?: string; error?: string; parent?: string } = {}): void {
    this.send({
      type: "assistant",
      parent_tool_use_id: extra.parent ?? null,
      message: { id: extra.id ?? randomUUID(), model: "fast-model", content },
      ...(extra.error === undefined ? {} : { error: extra.error }),
    });
  }

  toolResult(id: string, content: unknown, extra: { failed?: boolean; structured?: unknown } = {}): void {
    this.send({
      type: "user",
      parent_tool_use_id: null,
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: extra.failed ?? false }] },
      tool_use_result: extra.structured,
    });
  }

  result(extra: object = {}): void {
    this.send({ type: "result", subtype: "success", is_error: false, result: "", stop_reason: "end_turn", total_cost_usd: 0.01, modelUsage: {}, ...extra });
  }

  finish(extra: object = {}): void {
    this.result(extra);
    this.state("idle");
  }

  async ask(name: string, input: Record<string, unknown>, id: string, signal = new AbortController().signal) {
    return this.options.canUseTool?.(name, input, { signal, toolUseID: id, requestId: randomUUID() });
  }

  die(): void {
    this.closed = true;
    this.wake?.();
  }

  query(): Query {
    const { script } = this;
    const started: SDKControlInitializeResponse = {
      commands: [{ name: "review", description: "Review the work", argumentHint: "<what>" }, { name: "login", description: "Sign in", argumentHint: "" }],
      agents: [],
      output_style: "default",
      available_output_styles: [],
      models: [
        { value: "default", resolvedModel: "big-1[1m]", displayName: "Default", description: "Recommended" },
        { value: "small", resolvedModel: "small-1", displayName: "Small", description: "", supportsAutoMode: true },
      ],
      account: script.account ?? account,
    };
    const iterator = this.messages();
    const control = {
      initializationResult: async () => {
        if (script.lostTranscript === true && this.options.resume !== undefined) {
          this.send({ type: "result", subtype: "error_during_execution", is_error: true, errors: [`No conversation found with session ID: ${this.id}`], total_cost_usd: 0, modelUsage: {} });
          this.die();
          throw new Error("Query closed before response received");
        }
        return started;
      },
      setMcpServers: async (servers: Record<string, McpServerConfig>) => {
        this.servers = servers;
        return { added: Object.keys(servers), removed: [], errors: "broken" in servers ? { broken: "ENOENT" } : {} };
      },
      setModel: async (model?: string) => void this.calls.push(`model ${model ?? "default"}`),
      setPermissionMode: async (mode: PermissionMode) => {
        this.mode = mode;
        this.calls.push(`mode ${mode}`);
      },
      interrupt: async () => {
        this.calls.push("interrupt");
        this.interrupted.resolve();
        return script.interrupt?.(this);
      },
      close: () => this.die(),
    };
    return Object.assign(iterator, control) as unknown as Query;
  }

  private get id(): string {
    return this.options.resume ?? this.options.sessionId ?? "";
  }

  private mode: PermissionMode = "default";

  private async consume(prompt: AsyncIterable<SDKUserMessage>): Promise<void> {
    for await (const message of prompt) {
      const { content } = message.message;
      const text = typeof content === "string" ? content : content.map((block) => (block.type === "text" ? block.text : "")).join("");
      this.state("running");
      this.init();
      await this.script.turn?.(this, text);
    }
  }

  private async *messages(): AsyncGenerator<SDKMessage, void> {
    for (;;) {
      const next = this.outbox.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (this.closed) return;
      const waiting = Promise.withResolvers<void>();
      this.wake = waiting.resolve;
      await waiting.promise;
    }
  }
}

export type Script = {
  turn?: Turn;
  interrupt?: (claude: FakeClaude) => undefined | Promise<undefined>;
  account?: SDKControlInitializeResponse["account"];
  lostTranscript?: boolean;
};

export type Harness = {
  agent: ClientContext;
  cwd: string;
  opened: FakeClaude[];
  updates: SessionUpdate[];
  permissions: RequestPermissionRequest[];
  answer: (request: RequestPermissionRequest) => RequestPermissionResponse | Promise<RequestPermissionResponse>;
};

type Setup = {
  script?: Script;
  account?: boolean;
  timings?: Partial<Timings>;
  listed?: SDKSessionInfo[];
  history?: SessionMessage[];
};

export function choose(kind: string) {
  return (request: RequestPermissionRequest): RequestPermissionResponse => {
    const option = request.options.find((candidate) => candidate.kind === kind);
    return option === undefined ? { outcome: { outcome: "cancelled" } } : { outcome: { outcome: "selected", optionId: option.optionId } };
  };
}

export async function withAgent(setup: Setup, run: (harness: Harness) => Promise<void>): Promise<void> {
  const cwd = await mkdtemp(path.join(tmpdir(), "loft-claude-"));
  const modelsFile = path.join(cwd, "models.json");
  await writeFile(modelsFile, JSON.stringify(gatewayModels));
  const config: Config = loadConfig({
    LOFT_CLAUDE_EXECUTABLE: "/fixture/claude",
    LOFT_WORKSPACE: cwd,
    ...(setup.account === true ? {} : { LOFT_GATEWAY_KEY: "fixture-key", LOFT_MODELS_FILE: modelsFile, LOFT_DEFAULT_MODEL: "deep-model" }),
  });
  const opened: FakeClaude[] = [];
  const query: QueryFunction = ({ prompt, options }) => {
    const claude = new FakeClaude(prompt, options, setup.script ?? {});
    opened.push(claude);
    return claude.query();
  };
  const { app, dispose } = createServer({
    config,
    query,
    timings: { ...defaultTimings, ...setup.timings },
    transcripts: { list: async () => setup.listed ?? [], messages: async () => setup.history ?? [] },
  });
  const harness: Omit<Harness, "agent"> = { cwd, opened, updates: [], permissions: [], answer: choose("allow_once") };
  const connection = client({ name: "fixture-client" })
    .onNotification("session/update", ({ params }) => {
      harness.updates.push(params.update);
    })
    .onRequest("session/request_permission", ({ params }) => {
      harness.permissions.push(params);
      return harness.answer(params);
    });
  try {
    await connection.connectWith(app, async (agent) => {
      await agent.request("initialize", { protocolVersion: 1, clientCapabilities: { auth: { terminal: true } } });
      await run(Object.assign(harness, { agent }));
    });
  } finally {
    await dispose();
    await rm(cwd, { recursive: true, force: true });
  }
}

export async function newSession(harness: Harness, mcpServers: McpServer[] = []): Promise<string> {
  const { sessionId } = await harness.agent.request("session/new", { cwd: harness.cwd, mcpServers });
  return sessionId;
}

export function ask(harness: Harness, sessionId: string, text: string) {
  return harness.agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
}

export function spoken(updates: readonly SessionUpdate[]): string {
  return updates.map((update) => (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text" ? update.content.text : "")).join("");
}
