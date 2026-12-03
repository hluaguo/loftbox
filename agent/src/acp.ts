import { randomUUID } from "node:crypto";
import { Writable, Readable } from "node:stream";
import path from "node:path";
import {
  agent as createSdkAgent,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type AgentApp,
  type ContentBlock,
  type McpServer,
  type RequestPermissionRequest,
  type SessionConfigOption,
  type SessionUpdate,
  type ToolCallContent,
} from "@agentclientprotocol/sdk";
import type { ImageContent, TextContent, ToolCall } from "@earendil-works/pi-ai";
import type { Agent, AgentEvent } from "./agent.ts";
import type { GatewayModel } from "./models.ts";
import type { Mode, Session, Store } from "./store.ts";
import { approvalScope } from "./tools/index.ts";
import { officeServer } from "./tools/mcp-discovery.ts";
import { McpRegistry } from "./tools/mcp.ts";

export type AcpServerOptions = {
  agent: Agent;
  store: Store;
  modelList: GatewayModel[];
  workspaceDir: string;
  mcp?: McpRegistry;
};

export function createAcpApp(opts: AcpServerOptions): { app: AgentApp; mcp: McpRegistry } {
  const mcp = opts.mcp ?? new McpRegistry(opts.store);
  const alwaysAllowedBySession = new Map<string, Set<string>>();
  const alwaysDeniedBySession = new Map<string, Set<string>>();

  const configOptionsFor = (session: Session): SessionConfigOption[] => [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: session.model,
      options: opts.modelList.map((m) => ({ value: m.id, name: m.name, description: m.description })),
    },
    {
      id: "mode",
      name: "Approval mode",
      category: "mode",
      type: "select",
      currentValue: session.mode,
      options: [
        { value: "ask", name: "Ask before actions" },
        { value: "auto", name: "Run automatically" },
      ],
    },
  ];

  const attach = async (sessionId: string, servers: readonly McpServer[], cwd: string) => {
    alwaysAllowedBySession.delete(sessionId);
    alwaysDeniedBySession.delete(sessionId);
    for (const { server, reason } of await mcp.attach(sessionId, servers, cwd || opts.workspaceDir)) {
      process.stderr.write(`connector ${server} is not available in session ${sessionId}: ${reason}\n`);
    }
  };

  const app = createSdkAgent({ name: "loft-agent" })
    .onRequest("initialize", async () => ({
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { list: {} },
        promptCapabilities: { image: true },
      },
      agentInfo: {
        name: "loft-agent",
        version: "1.0.0",
      },
    }))
    .onRequest("session/list", async ({ params }) => ({
      sessions: params.cwd && path.resolve(params.cwd) !== path.resolve(opts.workspaceDir) ? [] : opts.store.sessionSummaries().map((session) => ({
        sessionId: session.id,
        cwd: opts.workspaceDir,
        title: session.title,
        updatedAt: new Date(session.updated).toISOString(),
      })),
    }))
    .onRequest("session/new", async ({ params }) => {
      const session = await opts.agent.createSession({});
      await attach(session.id, params.mcpServers ?? [], params.cwd);
      return {
        sessionId: session.id,
        configOptions: configOptionsFor(session),
      };
    })
    .onRequest("session/load", async ({ params, client }) => {
      const session = opts.store.session(params.sessionId);
      if (session === undefined) {
        throw RequestError.resourceNotFound(`session ${params.sessionId} not found`);
      }
      if (opts.agent.running(session.id)) throw RequestError.invalidParams("session is already running");
      await attach(session.id, params.mcpServers ?? [], params.cwd);
      const history = opts.store.messages(session.id);
      const recordedCalls = new Map(opts.store.toolCalls(session.id).map((c) => [c.callId, c]));
      for (const item of history) {
        const msg = item.message;
        if (msg.role === "user") {
          const blocks = typeof msg.content === "string" ? [{ type: "text" as const, text: msg.content }] : msg.content;
          for (const block of blocks) {
            await client.notify("session/update", {
              sessionId: session.id,
              update: {
                sessionUpdate: "user_message_chunk",
                content: toAcpContent(block),
              },
            });
          }
        } else if (msg.role === "assistant") {
          for (const block of msg.content) {
            if (block.type === "thinking") {
              await client.notify("session/update", {
                sessionId: session.id,
                update: {
                  sessionUpdate: "agent_thought_chunk",
                  content: { type: "text", text: block.thinking },
                },
              });
            } else if (block.type === "text") {
              await client.notify("session/update", {
                sessionId: session.id,
                update: {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: block.text },
                },
              });
            } else if (block.type === "toolCall") {
              const tc = block as ToolCall;
              await client.notify("session/update", {
                sessionId: session.id,
                update: {
                  sessionUpdate: "tool_call",
                  toolCallId: tc.id,
                  title: toolCallTitle(tc.name, tc.arguments),
                  status: replayStatus(recordedCalls.get(tc.id)?.status),
                  kind: recordedCalls.get(tc.id)?.kind,
                  ...toolLocation(tc.name, tc.arguments, opts.workspaceDir),
                  rawInput: tc.arguments,
                },
              });
            }
          }
        } else if (msg.role === "toolResult") {
          await client.notify("session/update", {
            sessionId: session.id,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: msg.toolCallId,
              status: msg.isError ? "failed" : "completed",
              content: msg.content.map(toAcpToolContent),
            },
          });
        }
      }
      return {
        configOptions: configOptionsFor(session),
      };
    })
    .onRequest("session/set_config_option", async ({ params }) => {
      if (opts.store.session(params.sessionId) === undefined) {
        throw RequestError.resourceNotFound(`session ${params.sessionId} not found`);
      }
      if (typeof params.value !== "string") {
        throw RequestError.invalidParams("expected string config value");
      }
      if (params.configId === "model") {
        try {
          const updated = opts.agent.setModel(params.sessionId, params.value);
          return { configOptions: configOptionsFor(updated) };
        } catch (err) {
          throw RequestError.invalidParams(err instanceof Error ? err.message : String(err));
        }
      }
      if (params.configId === "mode") {
        if (params.value !== "ask" && params.value !== "auto") {
          throw RequestError.invalidParams(`invalid mode ${params.value}`);
        }
        const mode: Mode = params.value;
        try {
          const updated = opts.agent.setMode(params.sessionId, mode);
          return { configOptions: configOptionsFor(updated) };
        } catch (err) {
          throw RequestError.invalidParams(err instanceof Error ? err.message : String(err));
        }
      }
      throw RequestError.invalidParams(`unknown config option ${params.configId}`);
    })
    .onRequest("session/prompt", async ({ params, client }) => {
      const session = opts.store.session(params.sessionId);
      if (session === undefined) {
        throw RequestError.resourceNotFound(`session ${params.sessionId} not found`);
      }
      const promptBlocks = toPiPrompt(params.prompt);
      if (promptBlocks.length === 0) {
        throw RequestError.invalidParams("prompt has no supported content blocks");
      }

      let alwaysAllowed = alwaysAllowedBySession.get(session.id);
      if (!alwaysAllowed) {
        alwaysAllowed = new Set();
        alwaysAllowedBySession.set(session.id, alwaysAllowed);
      }
      let alwaysDenied = alwaysDeniedBySession.get(session.id);
      if (!alwaysDenied) {
        alwaysDenied = new Set();
        alwaysDeniedBySession.set(session.id, alwaysDenied);
      }

      let notifyChain = Promise.resolve();
      const pendingPerms = new Set<Promise<void>>();
      const startedCalls = new Set<string>();
      const titles = new Map<string, string>();
      const titleFor = (callId: string, name: string, args: unknown): string => {
        const known = titles.get(callId);
        if (known !== undefined) return known;
        const derived = toolCallTitle(name, args);
        titles.set(callId, derived);
        return derived;
      };
      let turnError: string | undefined;
      let maxStepsHit = false;
      let truncated = false;
      let cancelled = false;

      const pushUpdate = (update: SessionUpdate) => {
        notifyChain = notifyChain.then(
          () => client.notify("session/update", { sessionId: session.id, update }),
          () => undefined,
        );
      };

      for (const { server } of mcp.takeFailures(session.id)) {
        pushUpdate({
          sessionUpdate: "tool_call",
          toolCallId: `connector-${randomUUID()}`,
          title: `Connect to ${server}`,
          kind: "other",
          status: "failed",
          content: [{ type: "content", content: { type: "text", text: `${server} could not be started, so it can't be used in this task. Everything else still works.` } }],
        });
      }

      const off = opts.agent.subscribe(session.id, (ev: AgentEvent) => {
        if (ev.type === "text") {
          pushUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: ev.delta } });
        } else if (ev.type === "thinking") {
          pushUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: ev.delta } });
        } else if (ev.type === "approval") {
          startedCalls.add(ev.callId);
          const title = titleFor(ev.callId, ev.name, ev.args);
          pushUpdate({
            sessionUpdate: "tool_call",
            toolCallId: ev.callId,
            title,
            kind: ev.kind,
            status: "pending",
            ...toolLocation(ev.name, ev.args, opts.workspaceDir),
            rawInput: ev.args,
          });
          const task = (async () => {
            try {
              await notifyChain;
              const permission: RequestPermissionRequest = {
                sessionId: session.id,
                toolCall: { toolCallId: ev.callId, title, kind: ev.kind, ...toolLocation(ev.name, ev.args, opts.workspaceDir), rawInput: ev.args },
                options: [
                  { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
                  { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
                  { optionId: "reject_once", name: "Deny", kind: "reject_once" },
                  { optionId: "reject_always", name: "Always deny", kind: "reject_always" },
                ],
              };
              const res = await client.request("session/request_permission", permission);
              if (res.outcome.outcome === "cancelled") {
                cancelled = true;
                opts.agent.approve(session.id, ev.callId, false);
                return;
              }
              const opt = res.outcome.optionId;
              const scope = approvalScope(ev.name, ev.args);
              if (opt === "allow_always") alwaysAllowed.add(scope.allow);
              if (opt === "reject_always") alwaysDenied.add(scope.deny);
              opts.agent.approve(session.id, ev.callId, opt === "allow_once" || opt === "allow_always");
            } catch {
              opts.agent.approve(session.id, ev.callId, false);
            }
          })();
          pendingPerms.add(task);
          void task.finally(() => pendingPerms.delete(task));
        } else if (ev.type === "tool") {
          const title = titleFor(ev.callId, ev.name, ev.args);
          if (ev.state === "running") {
            if (!startedCalls.has(ev.callId)) {
              startedCalls.add(ev.callId);
              pushUpdate({
                sessionUpdate: "tool_call",
                toolCallId: ev.callId,
                title,
                kind: ev.kind,
                status: "in_progress",
                ...toolLocation(ev.name, ev.args, opts.workspaceDir),
                rawInput: ev.args,
              });
            } else {
              pushUpdate({
                sessionUpdate: "tool_call_update",
                toolCallId: ev.callId,
                title,
                status: "in_progress",
              });
            }
          } else {
            if (!startedCalls.has(ev.callId)) {
              startedCalls.add(ev.callId);
              pushUpdate({
                sessionUpdate: "tool_call",
                toolCallId: ev.callId,
                title,
                kind: ev.kind,
                status: "pending",
                ...toolLocation(ev.name, ev.args, opts.workspaceDir),
                rawInput: ev.args,
              });
            }
            pushUpdate({
              sessionUpdate: "tool_call_update",
              toolCallId: ev.callId,
              title,
              status: ev.state === "done" ? "completed" : "failed",
              ...(ev.outcome ? { content: ev.outcome.content.map(toAcpToolContent) } : {}),
            });
          }
        } else if (ev.type === "usage") {
          pushUpdate({
            sessionUpdate: "usage_update",
            used: ev.contextTokens,
            size: ev.contextWindow,
            cost: { amount: ev.usage.costUsd, currency: "USD" },
          });
        } else if (ev.type === "max_steps") {
          maxStepsHit = true;
        } else if (ev.type === "cancelled") {
          cancelled = true;
        } else if (ev.type === "error") {
          turnError = ev.message;
        } else if (ev.type === "message" && ev.message.role === "assistant") {
          truncated = ev.message.stopReason === "length";
        }
      });

      try {
        await opts.agent.send(session.id, promptBlocks, {
          extraTools: mcp.tools(session.id),
          alwaysAllowed,
          alwaysDenied,
        });
        await Promise.all(pendingPerms);
        await notifyChain;
      } catch (err) {
        throw turnFailure(err);
      } finally {
        off();
      }

      if (cancelled) {
        return { stopReason: "cancelled" };
      }
      if (turnError !== undefined) {
        throw turnFailure(turnError);
      }
      if (maxStepsHit) {
        return { stopReason: "max_turn_requests" };
      }
      if (truncated) {
        return { stopReason: "max_tokens" };
      }
      return { stopReason: "end_turn" };
    })
    .onNotification("session/cancel", async ({ params }) => {
      opts.agent.cancel(params.sessionId);
    });

  return { app, mcp };
}

export async function serveAcp(opts: AcpServerOptions): Promise<void> {
  const { app, mcp } = createAcpApp(opts);
  const stream = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
  const conn = app.connect(stream);
  await conn.closed;
  await opts.agent.shutdown();
  mcp.closeAll();
}

const maxTitleText = 80;

const fsVerbs: Record<string, string> = {
  read: "Read",
  list: "List",
  search: "Search",
  write: "Write",
  edit: "Edit",
  delete: "Delete",
};

export function toolCallTitle(name: string, args: unknown): string {
  if (name === "shell") {
    const command = stringArg(args, "command");
    return command === undefined ? name : `Run \`${clip(oneLine(command))}\``;
  }
  if (name === "fs") {
    const action = stringArg(args, "action");
    const verb = action === undefined ? undefined : fsVerbs[action];
    const target = stringArg(args, "path");
    return verb === undefined || target === undefined ? name : `${verb} \`${clip(oneLine(target))}\``;
  }
  if (name === "mcp_list_tools") {
    const server = stringArg(args, "server");
    const tool = stringArg(args, "tool");
    if (server && tool) return `Inspect ${clip(oneLine(server))} · ${clip(oneLine(tool))}`;
    return server ? `Find tools in ${clip(oneLine(server))}` : "Find connected tools";
  }
  if (name === "mcp_call_tool") {
    const server = stringArg(args, "server");
    const tool = stringArg(args, "tool");
    if (server === officeServer && tool) {
      const target = stringArg(argsRecord(args)?.["arguments"], "outPath");
      const label = officeFormats[tool];
      if (target && label) return `Save ${label} \`${clip(oneLine(target))}\``;
    }
    if (server && tool) return `${clip(oneLine(server))} · ${clip(oneLine(humanise(tool) ?? tool))}`;
  }
  if (Object.keys(argsRecord(args) ?? {}).length === 0) return name;
  return humanise(name) ?? name;
}

function argsRecord(args: unknown): Record<string, unknown> | undefined {
  return typeof args === "object" && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : undefined;
}

function stringArg(args: unknown, key: string): string | undefined {
  const value = argsRecord(args)?.[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

const officeFormats: Record<string, string> = {
  make_docx: "Word document",
  make_xlsx: "Excel workbook",
  make_pptx: "PowerPoint presentation",
};

function toolLocation(name: string, args: unknown, workspace: string): { kind?: "edit" | "delete" | "search" | "read"; locations?: { path: string }[] } {
  let target: string | undefined;
  let kind: "edit" | "delete" | "search" | "read";
  if (name === "fs") {
    const action = stringArg(args, "action");
    target = stringArg(args, "path");
    kind = action === "write" || action === "edit" ? "edit" : action === "delete" ? "delete" : action === "search" || action === "list" ? "search" : "read";
  } else if (name === "mcp_call_tool" && stringArg(args, "server") === officeServer && Object.hasOwn(officeFormats, stringArg(args, "tool") ?? "")) {
    target = stringArg(argsRecord(args)?.["arguments"], "outPath");
    kind = "edit";
  } else return {};
  if (!target || path.isAbsolute(target)) return { kind };
  const root = path.resolve(workspace);
  const absolute = path.resolve(root, target);
  const relative = path.relative(root, absolute);
  return relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ? { kind } : { kind, locations: [{ path: absolute }] };
}

function humanise(name: string): string | undefined {
  if (!/^[a-z0-9]+(?:[_-][a-z0-9]+)*$/.test(name)) return undefined;
  const words = name.split(/[_-]/).filter((word) => word !== "");
  const first = words[0];
  if (first === undefined) return undefined;
  return [first.charAt(0).toUpperCase() + first.slice(1), ...words.slice(1)].join(" ");
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function clip(value: string): string {
  return value.length > maxTitleText ? `${value.slice(0, maxTitleText - 1)}…` : value;
}

function replayStatus(status: string | undefined): "completed" | "failed" {
  return status === "done" ? "completed" : "failed";
}

function turnFailure(err: unknown): RequestError {
  if (err instanceof RequestError) return err;
  return RequestError.internalError({}, err instanceof Error ? err.message : String(err));
}

function toPiPrompt(blocks: readonly ContentBlock[]): (TextContent | ImageContent)[] {
  const out: (TextContent | ImageContent)[] = [];
  for (const b of blocks) {
    if (b.type === "text") {
      out.push({ type: "text", text: b.text });
    } else if (b.type === "image") {
      out.push({ type: "image", data: b.data, mimeType: b.mimeType });
    } else if (b.type === "resource_link") {
      out.push({ type: "text", text: b.name ? `${b.name}: ${b.uri}` : b.uri });
    } else if (b.type === "resource" && "text" in b.resource) {
      out.push({ type: "text", text: b.resource.text });
    }
  }
  return out;
}

function toAcpContent(b: TextContent | ImageContent): { type: "text"; text: string } | { type: "image"; data: string; mimeType: string } {
  if (b.type === "image") {
    return { type: "image", data: b.data, mimeType: b.mimeType };
  }
  return { type: "text", text: b.text };
}

function toAcpToolContent(b: TextContent | ImageContent): ToolCallContent {
  return {
    type: "content",
    content: toAcpContent(b),
  };
}
