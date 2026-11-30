import path from "node:path";
import type { ToolCallContent, ToolCallLocation, ToolKind } from "@agentclientprotocol/sdk";
import { declinedMessage } from "./permissions.ts";

const maxTitleText = 80;
const textLimit = 1024 * 1024;
const imageLimit = 4 * 1024 * 1024;
const diffLimit = 1024 * 1024;

const kinds: Record<string, ToolKind> = {
  Agent: "think",
  Bash: "execute",
  Edit: "edit",
  EnterPlanMode: "switch_mode",
  ExitPlanMode: "switch_mode",
  Glob: "search",
  Grep: "search",
  Monitor: "execute",
  MultiEdit: "edit",
  NotebookEdit: "edit",
  Read: "read",
  Task: "think",
  ToolSearch: "search",
  WebFetch: "fetch",
  WebSearch: "fetch",
  Write: "edit",
};

const names: Record<string, string> = {
  EnterPlanMode: "Make a plan first",
  ExitPlanMode: "Start this plan",
  Skill: "Use a skill",
  TaskOutput: "Check a background command",
  TaskStop: "Stop a background command",
  ToolSearch: "Find the right tool",
};

const planTools = new Set(["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet"]);

export type ToolInput = Record<string, unknown>;

export function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

export function stringField(value: unknown, key: string): string | undefined {
  const field = record(value)?.[key];
  return typeof field === "string" && field.trim() !== "" ? field : undefined;
}

export function isPlanTool(name: string): boolean {
  return planTools.has(name);
}

export function toolKind(name: string): ToolKind {
  return kinds[name] ?? "other";
}

function clip(value: string): string {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length > maxTitleText ? `${line.slice(0, maxTitleText - 1)}…` : line;
}

function sentence(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function humanise(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[\s_-]+/).filter((word) => word !== "");
  return words.length === 0 ? name : sentence(words.join(" ").toLowerCase());
}

function relativePath(file: string, cwd: string): string {
  const rel = path.relative(cwd, path.resolve(cwd, file));
  return rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? file : rel;
}

function targetPath(input: ToolInput): string | undefined {
  return stringField(input, "file_path") ?? stringField(input, "notebook_path");
}

const fileVerbs: Record<string, string> = { Read: "Read", Edit: "Edit", MultiEdit: "Edit", NotebookEdit: "Edit", Write: "Write" };

export function toolTitle(name: string, input: ToolInput, cwd: string): string {
  const command = stringField(input, "command");
  if ((name === "Bash" || name === "Monitor") && command !== undefined) return `Run \`${clip(command)}\``;
  const verb = fileVerbs[name];
  const file = targetPath(input);
  if (verb !== undefined && file !== undefined) return `${verb} \`${clip(relativePath(file, cwd))}\``;
  const pattern = stringField(input, "pattern");
  if ((name === "Glob" || name === "Grep") && pattern !== undefined) return `Search for \`${clip(pattern)}\``;
  const url = stringField(input, "url");
  if (name === "WebFetch" && url !== undefined) return `Visit ${clip(url)}`;
  const query = stringField(input, "query");
  if (name === "WebSearch" && query !== undefined) return `Search the web for ${clip(query)}`;
  const description = stringField(input, "description");
  if ((name === "Task" || name === "Agent") && description !== undefined) return clip(sentence(description));
  const connector = /^mcp__(.+?)__(.+)$/.exec(name);
  if (connector !== null) return `${humanise(connector[2] ?? name)} (${connector[1] ?? ""})`;
  return names[name] ?? humanise(name);
}

export function toolLocations(input: ToolInput, cwd: string): ToolCallLocation[] | undefined {
  const file = targetPath(input);
  return file === undefined ? undefined : [{ path: path.resolve(cwd, file) }];
}

function diff(file: string, oldText: string | null, newText: string): ToolCallContent[] {
  return (oldText?.length ?? 0) + newText.length > diffLimit ? [] : [{ type: "diff", path: file, oldText, newText }];
}

function rawString(input: ToolInput, key: string): string | undefined {
  const value = input[key];
  return typeof value === "string" ? value : undefined;
}

export function inputContent(name: string, input: ToolInput, cwd: string): ToolCallContent[] {
  const file = targetPath(input);
  if (file === undefined) return [];
  const target = path.resolve(cwd, file);
  if (name === "Write") {
    const content = rawString(input, "content");
    return content === undefined ? [] : diff(target, null, content);
  }
  if (name === "Edit") {
    const before = rawString(input, "old_string");
    const after = rawString(input, "new_string");
    return before === undefined || after === undefined ? [] : diff(target, before, after);
  }
  return [];
}

export function boundedInput(input: ToolInput): ToolInput {
  return JSON.stringify(input).length <= textLimit
    ? input
    : Object.fromEntries(Object.entries(input).map(([key, value]) => [key, typeof value === "string" ? value.slice(0, maxTitleText) : undefined]));
}

function patchDiffs(result: unknown, cwd: string): ToolCallContent[] {
  const file = stringField(result, "filePath");
  const patch = record(result)?.["structuredPatch"];
  if (file === undefined || !Array.isArray(patch)) return [];
  const out: ToolCallContent[] = [];
  for (const hunk of patch) {
    const lines = record(hunk)?.["lines"];
    if (!Array.isArray(lines)) continue;
    const texts = lines.filter((line): line is string => typeof line === "string" && !line.startsWith("\\"));
    const side = (other: string) => texts.filter((line) => !line.startsWith(other)).map((line) => line.slice(1)).join("\n");
    out.push(...diff(path.resolve(cwd, file), side("+"), side("-")));
  }
  return out;
}

function clipText(value: string): string {
  return value.length > textLimit ? `${value.slice(0, textLimit)}\n…` : value;
}

function resultBlocks(content: unknown): ToolCallContent[] {
  if (typeof content === "string") return content === "" ? [] : [{ type: "content", content: { type: "text", text: clipText(content) } }];
  if (!Array.isArray(content)) return [];
  return content.flatMap((block: unknown): ToolCallContent[] => {
    const kind = stringField(block, "type");
    const text = stringField(block, "text");
    if (kind === "text" && text !== undefined) return [{ type: "content", content: { type: "text", text: clipText(text) } }];
    if (kind !== "image") return [];
    const source = record(block)?.["source"];
    const data = stringField(source, "data");
    const mimeType = stringField(source, "media_type");
    if (data === undefined || mimeType === undefined || data.length > imageLimit) return [];
    return [{ type: "content", content: { type: "image", data, mimeType } }];
  });
}

function failureText(raw: string): string {
  if (raw.startsWith("The user doesn't want to proceed with this tool use")) return "You stopped this step.";
  if (raw === declinedMessage) return "You declined this step.";
  return raw.replace(/^<tool_use_error>([\s\S]*)<\/tool_use_error>$/, "$1");
}

export function resultContent(name: string, content: unknown, structured: unknown, failed: boolean, cwd: string): ToolCallContent[] | undefined {
  const blocks = resultBlocks(content).map((block): ToolCallContent => {
    if (!failed || block.type !== "content" || block.content.type !== "text") return block;
    const text = failureText(block.content.text);
    return { type: "content", content: { type: "text", text } };
  });
  if (toolKind(name) !== "edit" || failed) return blocks;
  const diffs = patchDiffs(structured, cwd);
  return diffs.length === 0 ? undefined : diffs;
}
