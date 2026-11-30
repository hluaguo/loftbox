import type { McpServer } from "@agentclientprotocol/sdk";
import type {
  CanUseTool,
  McpServerConfig,
  Options,
  PermissionMode,
  Query,
  SDKControlInitializeResponse,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { Config } from "./config.ts";
import { claudeProcess, type ClaudeProcess } from "./process.ts";
import { PromptQueue } from "./prompt.ts";
import { errorText, within } from "./timing.ts";

const bootTimeout = 5 * 60_000;
const connectorTimeout = 90_000;

export type QueryFunction = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => Query;

export type RunnerOptions = {
  config: Config;
  cwd: string;
  nativeId: string;
  resume: boolean;
  model: string | undefined;
  mode: PermissionMode;
  canUseTool: CanUseTool;
  query: QueryFunction;
  onMessage: (message: SDKMessage) => void;
};

const gatewayOnlyDenied = ["WebSearch", "WebFetch"];

export function queryOptions(opts: Omit<RunnerOptions, "query" | "onMessage">, child: ClaudeProcess): Options {
  const { config, cwd, nativeId, resume, model, mode, canUseTool } = opts;
  return {
    cwd,
    ...(model === undefined ? {} : { model }),
    ...(resume ? { resume: nativeId } : { sessionId: nativeId }),
    pathToClaudeCodeExecutable: config.executable,
    spawnClaudeCodeProcess: child.spawn,
    tools: { type: "preset", preset: "claude_code" },
    systemPrompt: { type: "preset", preset: "claude_code" },
    settingSources: ["user", "project", "local"],
    settings: { showThinkingSummaries: true },
    extraArgs: { "thinking-display": "summarized" },
    includePartialMessages: true,
    permissionMode: mode,
    allowDangerouslySkipPermissions: true,
    disallowedTools: ["AskUserQuestion", ...(config.gateway === undefined ? [] : gatewayOnlyDenied)],
    canUseTool,
    env: { ...config.env, ...(resume ? { MCP_CONNECTION_NONBLOCKING: "0" } : {}) },
  };
}

function pairs(list: readonly { name: string; value: string }[]): Record<string, string> {
  return Object.fromEntries(list.map(({ name, value }) => [name, value]));
}

export function connectorConfigs(servers: readonly McpServer[]): Record<string, McpServerConfig> {
  return Object.fromEntries(
    servers.flatMap((server): [string, McpServerConfig][] => {
      if (!("type" in server)) return [[server.name, { type: "stdio", command: server.command, args: server.args, env: pairs(server.env) }]];
      if (server.type === "http" || server.type === "sse") return [[server.name, { type: server.type, url: server.url, headers: pairs(server.headers) }]];
      return [];
    }),
  );
}

export class Runner {
  readonly query: Query;
  readonly ended: Promise<string | undefined>;
  private readonly child: ClaudeProcess = claudeProcess();
  private readonly prompts = new PromptQueue();

  constructor(opts: RunnerOptions) {
    this.query = opts.query({ prompt: this.prompts, options: queryOptions(opts, this.child) });
    this.ended = this.pump(opts.onMessage);
  }

  async initialize(): Promise<SDKControlInitializeResponse> {
    return within(this.query.initializationResult(), bootTimeout, "Claude Code did not start in time.");
  }

  async connect(servers: readonly McpServer[]): Promise<string[]> {
    if (servers.length === 0) return [];
    const configs = connectorConfigs(servers);
    const unsupported = servers.map(({ name }) => name).filter((name) => !(name in configs));
    try {
      const { errors } = await within(this.query.setMcpServers(configs), connectorTimeout, "The connectors did not start in time.");
      return [...unsupported, ...Object.keys(errors)];
    } catch (err) {
      process.stderr.write(`connectors are not available: ${errorText(err)}\n`);
      return servers.map(({ name }) => name);
    }
  }

  push(message: SDKUserMessage): void {
    this.prompts.push(message);
  }

  stderr(): string {
    return this.child.stderr();
  }

  async close(): Promise<void> {
    this.prompts.close();
    this.query.close();
    await this.ended;
    await this.child.exited();
  }

  private async pump(onMessage: (message: SDKMessage) => void): Promise<string | undefined> {
    try {
      for await (const message of this.query) onMessage(message);
      return undefined;
    } catch (err) {
      return errorText(err);
    }
  }
}
