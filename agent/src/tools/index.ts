import type { ImageContent, TextContent, Tool } from "@earendil-works/pi-ai";

import type { Workspace } from "../confined/index.ts";
import type { Cua } from "./computer.ts";
import { runShell } from "./shell/index.ts";

export type ToolContext = {
  workspace: Workspace;
  cua: Cua;
  signal: AbortSignal;
  askUser: (question: string) => Promise<string>;
};

export type ToolOutcome = { content: (TextContent | ImageContent)[]; isError: boolean };

export type Args = Record<string, unknown>;

export type ToolSpec = {
  tool: Tool;
  needsApproval: (args: Args) => boolean;
  run: (args: Args, ctx: ToolContext) => Promise<ToolOutcome>;
};

const text = (t: string, isError = false): ToolOutcome => ({ content: [{ type: "text", text: t }], isError });

function str(args: Args, key: string): string {
  const v = args[key];
  if (typeof v !== "string") throw new Error(`argument ${key} must be a string`);
  return v;
}

function num(args: Args, key: string): number {
  const v = args[key];
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`argument ${key} must be a number`);
  return v;
}

const maxRead = 256 * 1024;

const shell: ToolSpec = {
  tool: {
    name: "shell",
    description: "Run a bash command in the workspace as the loft user. Output (stdout and stderr) is capped at 64 KiB.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "The bash command to run" },
        timeoutSeconds: { type: "number", description: "Kill the command after this many seconds (default 120, max 1800)" },
      },
      required: ["command"],
    },
  },
  needsApproval: () => true,
  run: async (args, ctx) => {
    const timeout = typeof args["timeoutSeconds"] === "number" ? Math.min(Math.max(args["timeoutSeconds"], 1), 1800) : 120;
    const res = await runShell(str(args, "command"), { cwd: ctx.workspace.root, timeoutMs: timeout * 1000, signal: ctx.signal });
    const notes = [res.timedOut ? `timed out after ${timeout}s` : `exit ${res.exitCode}`, res.truncated ? "output truncated" : ""].filter(Boolean).join(", ");
    return text(`${res.output}\n[${notes}]`, res.timedOut || res.exitCode !== 0);
  },
};

const fsWrites = new Set(["write", "edit", "delete"]);

const fsTool: ToolSpec = {
  tool: {
    name: "fs",
    description: "Read, list, search, write, edit or delete files inside the workspace. Paths are relative to the workspace root.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["read", "list", "search", "write", "edit", "delete"] },
        path: { type: "string", description: "File or directory path relative to the workspace" },
        content: { type: "string", description: "write: the full new file content" },
        old: { type: "string", description: "edit: exact text to replace; must occur exactly once" },
        new: { type: "string", description: "edit: replacement text" },
        pattern: { type: "string", description: "search: a JavaScript regular expression" },
      },
      required: ["action", "path"],
    },
  },
  needsApproval: (args) => fsWrites.has(String(args["action"])),
  run: async (args, ctx) => {
    const action = str(args, "action");
    const target = str(args, "path");
    const ws = ctx.workspace;
    switch (action) {
      case "read": {
        const data = await ws.read(target);
        const body = data.subarray(0, maxRead).toString("utf8");
        return text(data.length > maxRead ? `${body}\n[truncated at ${maxRead} bytes of ${data.length}]` : body);
      }
      case "list":
        return text(
          (await ws.list(target))
            .map((e) => `${e.dir ? "d" : "f"} ${e.size}\t${e.name}`)
            .join("\n") || "(empty)",
        );
      case "search": {
        const re = new RegExp(str(args, "pattern"));
        const hits: string[] = [];
        await ws.walk(target, async (file) => {
          const lines = (await ws.read(file)).subarray(0, maxRead).toString("utf8").split("\n");
          lines.forEach((line, i) => {
            if (hits.length < 200 && re.test(line)) hits.push(`${file}:${i + 1}: ${line.slice(0, 300)}`);
          });
          return hits.length < 200;
        });
        return text(hits.join("\n") || "no matches");
      }
      case "write":
        await ws.write(target, str(args, "content"));
        return text(`wrote ${target}`);
      case "edit": {
        const before = (await ws.read(target)).toString("utf8");
        const old = str(args, "old");
        const count = before.split(old).length - 1;
        if (count !== 1) return text(`old text occurs ${count} times in ${target}; it must occur exactly once`, true);
        await ws.write(target, before.replace(old, () => str(args, "new")));
        return text(`edited ${target}`);
      }
      case "delete":
        await ws.remove(target);
        return text(`deleted ${target}`);
    }
    return text(`unknown fs action ${action}`, true);
  },
};

const observeActions = new Set(["screenshot", "screen_size", "cursor_position"]);

const computer: ToolSpec = {
  tool: {
    name: "computer",
    description:
      "Drive the desktop (a Chromium browser on a 1280x800 screen). Take a screenshot first to see the screen. Input fails with human_has_control while a person holds the desktop.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["screenshot", "screen_size", "cursor_position", "click", "double_click", "right_click", "move", "drag", "type", "key", "hotkey", "scroll"],
        },
        x: { type: "number" },
        y: { type: "number" },
        text: { type: "string", description: "type: text to type" },
        key: { type: "string", description: "key: a key name such as Return or ctrl+l" },
        keys: { type: "array", items: { type: "string" }, description: "hotkey: keys pressed together" },
        dx: { type: "number", description: "scroll: horizontal amount" },
        dy: { type: "number", description: "scroll: vertical amount" },
      },
      required: ["action"],
    },
  },
  needsApproval: (args) => !observeActions.has(String(args["action"])),
  run: async (args, ctx) => {
    const action = str(args, "action");
    const point = () => ({ x: num(args, "x"), y: num(args, "y") });
    const commands: Record<string, () => [string, Args]> = {
      screenshot: () => ["screenshot", {}],
      screen_size: () => ["get_screen_size", {}],
      cursor_position: () => ["get_cursor_position", {}],
      click: () => ["left_click", point()],
      double_click: () => ["double_click", point()],
      right_click: () => ["right_click", point()],
      move: () => ["move_cursor", point()],
      drag: () => ["drag_to", point()],
      type: () => ["type_text", { text: str(args, "text") }],
      key: () => ["press_key", { key: str(args, "key") }],
      hotkey: () => ["hotkey", { keys: Array.isArray(args["keys"]) ? args["keys"].map(String) : [] }],
      scroll: () => ["scroll", { x: num(args, "dx"), y: num(args, "dy") }],
    };
    const build = commands[action];
    if (build === undefined) return text(`unknown computer action ${action}`, true);
    const [command, params] = build();
    const reply = await ctx.cua.command(command, params, ctx.signal);
    if (!reply.success) return text(reply.error ?? "computer command failed", true);
    if (typeof reply.image_data === "string") {
      return { content: [{ type: "image", data: reply.image_data, mimeType: "image/png" }], isError: false };
    }
    const { success: _ok, ...rest } = reply;
    return text(JSON.stringify(rest));
  },
};

const askUser: ToolSpec = {
  tool: {
    name: "ask_user",
    description: "Ask the user a question and wait for their answer.",
    parameters: { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
  },
  needsApproval: () => false,
  run: async (args, ctx) => text(await ctx.askUser(str(args, "question"))),
};

export const tools: ToolSpec[] = [shell, fsTool, computer, askUser];

export function findTool(name: string): ToolSpec | undefined {
  return tools.find((t) => t.tool.name === name);
}
