import type { PlanEntry, SessionUpdate, ToolCallContent } from "@agentclientprotocol/sdk";
import type { SDKAssistantMessage, SDKPartialAssistantMessage, SDKUserMessage, SDKUserMessageReplay, SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import { boundedInput, inputContent, isPlanTool, record, resultContent, stringField, toolKind, toolLocations, toolTitle, type ToolInput } from "./tools.ts";

type Emit = (update: SessionUpdate) => void;

type OpenTool = { name: string; input: ToolInput; done: boolean };

const planStatuses = ["pending", "in_progress", "completed"] as const;

const syntheticModel = "<synthetic>";
const noResponse = "No response requested.";
const modelSwitch = /<command-name>\/model<\/command-name>|<local-command-stdout>Set model to /;

function planStatus(value: unknown): PlanEntry["status"] {
  return planStatuses.find((status) => status === value) ?? "pending";
}

function blocksOf(content: unknown): Record<string, unknown>[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? content.map(record).filter((block) => block !== undefined) : [];
}

export function visibleUserText(raw: string): string {
  if (modelSwitch.test(raw)) return "";
  const command = /<command-name>([\s\S]*?)<\/command-name>/.exec(raw)?.[1]?.trim();
  if (command !== undefined) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(raw)?.[1]?.trim() ?? "";
    return `${command} ${args}`.trim();
  }
  const text = raw.replace(/<(system-reminder|local-command-[a-z]+|command-[a-z]+)>[\s\S]*?<\/\1>/g, "").trim();
  return text.startsWith("[Request interrupted by user") ? "" : text;
}

function localCommandOutput(raw: string): string {
  return modelSwitch.test(raw) ? "" : /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(raw)?.[1]?.trim() ?? "";
}

export class Updates {
  private readonly emit: Emit;
  private readonly cwd: string;
  private readonly tools = new Map<string, OpenTool>();
  private readonly streamed = new Set<string>();
  private readonly tasks = new Map<string, PlanEntry>();
  private streaming = "";
  private input = 0;
  spokeThisTurn = false;
  contextTokens = 0;
  model: string | undefined;

  constructor(cwd: string, emit: Emit) {
    this.cwd = cwd;
    this.emit = emit;
  }

  startTurn(): void {
    this.spokeThisTurn = false;
    this.streamed.clear();
  }

  say(text: string): void {
    if (text === "") return;
    this.spokeThisTurn = true;
    this.emit({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  }

  partial(message: SDKPartialAssistantMessage): void {
    if (message.parent_tool_use_id !== null) return;
    const { event } = message;
    if (event.type === "message_start") {
      this.streaming = event.message.id;
      this.model = event.message.model;
      const { input_tokens, cache_read_input_tokens, cache_creation_input_tokens } = event.message.usage;
      this.input = input_tokens + (cache_read_input_tokens ?? 0) + (cache_creation_input_tokens ?? 0);
      this.contextTokens = this.input;
    } else if (event.type === "message_delta") {
      this.contextTokens = this.input + event.usage.output_tokens;
    } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
      this.streamed.add(`${this.streaming} text`);
      this.say(event.delta.text);
    } else if (event.type === "content_block_delta" && event.delta.type === "thinking_delta" && event.delta.thinking !== "") {
      this.streamed.add(`${this.streaming} thinking`);
      this.emit({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: event.delta.thinking } });
    }
  }

  assistant(message: Pick<SDKAssistantMessage, "parent_tool_use_id"> & { message: unknown }): void {
    const id = stringField(message.message, "id") ?? "";
    const main = message.parent_tool_use_id === null;
    for (const block of blocksOf(record(message.message)?.["content"])) {
      const { type } = block;
      if (type === "tool_use" || type === "mcp_tool_use" || type === "server_tool_use") {
        this.toolUse(stringField(block, "id") ?? "", stringField(block, "name") ?? "", record(block["input"]) ?? {});
      } else if (main && type === "text" && !this.streamed.has(`${id} text`)) {
        this.say(typeof block["text"] === "string" ? block["text"] : "");
      } else if (main && type === "thinking" && !this.streamed.has(`${id} thinking`)) {
        const text = stringField(block, "thinking");
        if (text !== undefined) this.emit({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text } });
      }
    }
  }

  user(message: SDKUserMessage | SDKUserMessageReplay): void {
    if ("isReplay" in message) return;
    for (const block of blocksOf(message.message.content)) {
      if (block["type"] === "tool_result") this.toolResult(block, message.tool_use_result);
    }
  }

  history(message: SessionMessage): void {
    if (message.parent_tool_use_id !== null) return;
    const body = record(message.message);
    if (message.type === "assistant") {
      const model = stringField(body, "model");
      if (model === syntheticModel && blocksOf(body?.["content"]).some((block) => block["text"] === noResponse)) return;
      if (model !== undefined && model !== syntheticModel) this.model = model;
      this.assistant({ message: message.message, parent_tool_use_id: null });
      return;
    }
    if (message.type !== "user") return;
    for (const block of blocksOf(body?.["content"])) {
      if (block["type"] === "tool_result") {
        this.toolResult(block, undefined);
      } else if (block["type"] === "text" && typeof block["text"] === "string") {
        this.say(localCommandOutput(block["text"]));
        const text = visibleUserText(block["text"]);
        if (text !== "") this.emit({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
      } else if (block["type"] === "image") {
        const data = stringField(block["source"], "data");
        const mimeType = stringField(block["source"], "media_type");
        if (data !== undefined && mimeType !== undefined) this.emit({ sessionUpdate: "user_message_chunk", content: { type: "image", data, mimeType } });
      }
    }
  }

  toolUse(id: string, name: string, input: ToolInput): void {
    if (id === "" || this.tools.has(id)) return;
    this.tools.set(id, { name, input, done: false });
    if (name === "TodoWrite") {
      this.todos(input);
      return;
    }
    if (isPlanTool(name)) return;
    const locations = toolLocations(input, this.cwd);
    const content = inputContent(name, input, this.cwd);
    this.emit({
      sessionUpdate: "tool_call",
      toolCallId: id,
      title: toolTitle(name, input, this.cwd),
      kind: toolKind(name),
      status: "in_progress",
      rawInput: boundedInput(input),
      ...(locations === undefined ? {} : { locations }),
      ...(content.length === 0 ? {} : { content }),
    });
  }

  failOpenTools(): void {
    for (const [id, tool] of this.tools) {
      if (!tool.done && !isPlanTool(tool.name)) this.emit({ sessionUpdate: "tool_call_update", toolCallId: id, status: "failed" });
      this.tools.delete(id);
    }
  }

  private toolResult(block: Record<string, unknown>, structured: unknown): void {
    const id = stringField(block, "tool_use_id") ?? "";
    const tool = this.tools.get(id);
    if (tool === undefined || tool.done) return;
    tool.done = true;
    const failed = block["is_error"] === true;
    if (isPlanTool(tool.name)) {
      if (!failed) this.taskResult(tool, block, structured);
      return;
    }
    const content: ToolCallContent[] | undefined = resultContent(tool.name, block["content"], structured, failed, this.cwd);
    this.emit({
      sessionUpdate: "tool_call_update",
      toolCallId: id,
      status: failed ? "failed" : "completed",
      ...(content === undefined ? {} : { content }),
    });
  }

  private todos(input: ToolInput): void {
    const todos = input["todos"];
    if (!Array.isArray(todos)) return;
    const entries = todos.flatMap((todo: unknown): PlanEntry[] => {
      const content = stringField(todo, "content");
      return content === undefined ? [] : [{ content, priority: "medium", status: planStatus(record(todo)?.["status"]) }];
    });
    this.emit({ sessionUpdate: "plan", entries });
  }

  private taskResult(tool: OpenTool, block: Record<string, unknown>, structured: unknown): void {
    if (tool.name === "TaskCreate") {
      const text = blocksOf(block["content"]).map((part) => stringField(part, "text") ?? "").join("\n");
      const id = stringField(record(structured)?.["task"], "id") ?? /Task #(\S+) created/.exec(text)?.[1];
      const content = stringField(tool.input, "subject");
      if (id === undefined || content === undefined) return;
      this.tasks.set(id, { content, priority: "medium", status: "pending" });
    } else if (tool.name === "TaskUpdate") {
      const id = stringField(tool.input, "taskId") ?? "";
      const task = this.tasks.get(id);
      if (task === undefined) return;
      const status = stringField(tool.input, "status");
      if (status === "deleted") this.tasks.delete(id);
      else this.tasks.set(id, { ...task, content: stringField(tool.input, "subject") ?? task.content, status: status === undefined ? task.status : planStatus(status) });
    } else {
      return;
    }
    this.emit({ sessionUpdate: "plan", entries: [...this.tasks.values()] });
  }
}
