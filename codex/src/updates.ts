import path from "node:path";
import type { ContentBlock, SessionUpdate, ToolCallContent, ToolCallUpdate, ToolKind, ToolCallStatus } from "@agentclientprotocol/sdk";
import { number, object, objects, strings, text, type ObjectValue } from "./wire.ts";

const outputLimit = 64 * 1024;
const toolTypes = new Set(["commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "webSearch", "imageView", "contextCompaction"]);
type Emit = (update: SessionUpdate) => Promise<void>;

function bounded(value: string): string {
  return value.length <= outputLimit ? value : value.slice(0, outputLimit) + "\n[Output truncated]";
}

function content(value: string): ToolCallContent[] {
  return value ? [{ type: "content", content: { type: "text", text: bounded(value) } }] : [];
}

function status(item: ObjectValue): ToolCallStatus {
  if (["failed", "declined", "cancelled", "interrupted"].includes(text(item["status"])) || item["success"] === false) return "failed";
  if (item["type"] === "commandExecution" && typeof item["exitCode"] === "number" && item["exitCode"] !== 0) return "failed";
  return "completed";
}

function toolPresentation(item: ObjectValue, cwd: string): { title: string; kind: ToolKind; rawInput?: unknown; locations?: { path: string }[] } {
  switch (item["type"]) {
    case "commandExecution": {
      const command = text(item["command"]);
      return { title: command ? "Run " + bounded(command) : "Run a command", kind: "execute", rawInput: { command, cwd: text(item["cwd"]) || cwd } };
    }
    case "fileChange": {
      const changes = objects(item["changes"]);
      const paths = changes.map((change) => text(change["path"])).filter(Boolean);
      return {
        title: paths.length === 1 ? "Edit " + paths[0] : "Edit files",
        kind: "edit",
        rawInput: { paths, changes: changes.map((change) => ({ path: text(change["path"]), diff: bounded(text(change["diff"])) })) },
        locations: paths.map((file) => ({ path: path.resolve(cwd, file) })),
      };
    }
    case "mcpToolCall":
      return { title: [text(item["server"]), text(item["tool"])].filter(Boolean).join(" · ") || "Use a connected tool", kind: "other", rawInput: item["arguments"] };
    case "dynamicToolCall":
      return { title: text(item["tool"]) || "Use a tool", kind: "other", rawInput: item["arguments"] };
    case "imageView":
      return { title: "View image", kind: "read", locations: [{ path: path.resolve(cwd, text(item["path"])) }] };
    case "webSearch":
      return { title: "Search the web", kind: "search", rawInput: { query: text(item["query"]) } };
    default:
      return { title: "Compact context", kind: "other" };
  }
}

function resultContent(item: ObjectValue): ToolCallContent[] {
  if (item["type"] === "commandExecution") return content(text(item["aggregatedOutput"]));
  if (item["type"] === "fileChange") return content(objects(item["changes"]).map((change) => text(change["diff"])).filter(Boolean).join("\n"));
  const result = object(item["result"]);
  const blocks = objects(result["content"] ?? item["contentItems"]);
  const mapped = blocks.flatMap((block): ToolCallContent[] => {
    if (block["type"] === "text" || block["type"] === "inputText") return content(text(block["text"]));
    if (block["type"] === "image" && text(block["data"]).length <= 8 * 1024 * 1024) {
      return [{ type: "content", content: { type: "image", data: text(block["data"]), mimeType: text(block["mimeType"]) || "image/png" } }];
    }
    return [];
  });
  return mapped.length ? mapped : content(text(object(item["error"])["message"]));
}

function userContent(input: ObjectValue): ContentBlock[] {
  if (input["type"] === "text") return [{ type: "text", text: text(input["text"]) }];
  if (input["type"] === "localImage") return [{ type: "text", text: text(input["path"]) }];
  const image = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(text(input["url"]));
  if (input["type"] === "image" && image?.[1] && image[2]) return [{ type: "image", mimeType: image[1], data: image[2] }];
  return [];
}

export class Updates {
  private readonly cwd: string;
  private readonly emit: Emit;
  private readonly streamed = new Set<string>();
  private readonly tools = new Map<string, ObjectValue>();
  private readonly output = new Map<string, string>();

  constructor(cwd: string, emit: Emit) {
    this.cwd = cwd;
    this.emit = emit;
  }

  start(): void {
    this.streamed.clear();
    this.tools.clear();
    this.output.clear();
  }

  private async say(kind: "agent_message_chunk" | "agent_thought_chunk", value: string): Promise<void> {
    if (value) await this.emit({ sessionUpdate: kind, content: { type: "text", text: value } });
  }

  permission(itemId: string, params: ObjectValue, kind: "execute" | "edit"): ToolCallUpdate {
    const known = this.tools.get(itemId);
    const item = known ?? (kind === "execute" ? { ...params, type: "commandExecution" } : { type: "fileChange", changes: params["grantRoot"] ? [{ path: params["grantRoot"] }] : [] });
    return { toolCallId: itemId, status: "pending", ...toolPresentation(item, this.cwd), ...(kind === "edit" ? { content: resultContent(item) } : {}) };
  }

  private async toolStart(item: ObjectValue): Promise<void> {
    const id = text(item["id"]);
    if (!id || this.tools.has(id)) return;
    this.tools.set(id, item);
    await this.emit({ sessionUpdate: "tool_call", toolCallId: id, status: "in_progress", ...toolPresentation(item, this.cwd) });
  }

  async item(item: ObjectValue, finished: boolean, replay = false): Promise<void> {
    const id = text(item["id"]);
    const type = text(item["type"]);
    if (toolTypes.has(type)) {
      await this.toolStart(item);
      if (finished && id) {
        const result = resultContent(item);
        await this.emit({
          sessionUpdate: "tool_call_update", toolCallId: id, status: status(item), content: result,
          ...(type === "commandExecution" ? { rawOutput: { output: bounded(text(item["aggregatedOutput"])), exitCode: item["exitCode"] } } : {}),
        });
        this.tools.delete(id);
        this.output.delete(id);
      }
    } else if (finished && type === "userMessage" && replay) {
      for (const input of objects(item["content"])) {
        for (const block of userContent(input)) await this.emit({ sessionUpdate: "user_message_chunk", content: block });
      }
    } else if (finished && type === "agentMessage" && !this.streamed.has(id)) {
      await this.say("agent_message_chunk", text(item["text"]));
    } else if (finished && type === "plan" && !this.streamed.has(id)) {
      await this.say("agent_message_chunk", text(item["text"]));
    } else if (finished && type === "reasoning" && !this.streamed.has(id)) {
      await this.say("agent_thought_chunk", [...strings(item["summary"]), ...strings(item["content"])].join("\n"));
    }
  }

  async notification(method: string, params: ObjectValue): Promise<void> {
    const id = text(params["itemId"]);
    if (method === "item/started" || method === "item/completed") {
      await this.item(object(params["item"]), method === "item/completed");
    } else if (method === "item/agentMessage/delta" || method === "item/plan/delta" || method === "item/reasoning/summaryTextDelta" || method === "item/reasoning/textDelta") {
      this.streamed.add(id);
      await this.say(method.includes("reasoning") ? "agent_thought_chunk" : "agent_message_chunk", text(params["delta"]));
    } else if (method === "item/commandExecution/outputDelta" && this.tools.has(id)) {
      const previous = this.output.get(id) ?? "";
      const output = (previous + text(params["delta"])).slice(-outputLimit);
      this.output.set(id, output);
      await this.emit({ sessionUpdate: "tool_call_update", toolCallId: id, status: "in_progress", content: content(output) });
    } else if (method === "turn/plan/updated") {
      await this.emit({
        sessionUpdate: "plan",
        entries: objects(params["plan"]).map((entry) => ({
          content: text(entry["step"]),
          priority: "medium",
          status: entry["status"] === "completed" ? "completed" : entry["status"] === "inProgress" ? "in_progress" : "pending",
        })),
      });
    } else if (method === "thread/tokenUsage/updated") {
      const usage = object(params["tokenUsage"]);
      const last = object(usage["last"]);
      const used = number(last["totalTokens"]);
      const size = number(usage["modelContextWindow"]);
      if (used !== undefined && size !== undefined && used >= 0 && size > 0) await this.emit({ sessionUpdate: "usage_update", used, size });
    }
  }

  async finish(): Promise<void> {
    for (const id of this.tools.keys()) await this.emit({ sessionUpdate: "tool_call_update", toolCallId: id, status: "failed" });
    this.start();
  }
}
