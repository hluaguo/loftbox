import path from "node:path";

import type { ToolKind } from "@agentclientprotocol/sdk";
import type { ImageContent, TextContent, Tool } from "@earendil-works/pi-ai";

import type { Workspace } from "../confined/index.ts";
import { isOfficeFile } from "./office/read.ts";
import { maxOfficeFileBytes } from "./office/schema.ts";
import { readFileContent } from "./content.ts";
import { runShell } from "./shell/index.ts";

export type ToolContext = {
  workspace: Workspace;
  signal: AbortSignal;
};

export type ToolOutcome = { content: (TextContent | ImageContent)[]; isError: boolean };

export type Args = Record<string, unknown>;

export type PreparedTool = {
  kind: ToolKind;
  args: Args;
  needsApproval: boolean;
  run: (ctx: ToolContext) => Promise<ToolOutcome>;
};

export type ToolSpec = {
  kind?: ToolKind;
  tool: Tool;
  prepare?: (args: Args) => PreparedTool;
  needsApproval: (args: Args) => boolean;
  run: (args: Args, ctx: ToolContext) => Promise<ToolOutcome>;
};

const text = (t: string, isError = false): ToolOutcome => ({ content: [{ type: "text", text: t }], isError });

function str(args: Args, key: string): string {
  const v = args[key];
  if (typeof v !== "string") throw new Error(`argument ${key} must be a string`);
  return v;
}

const maxRead = 256 * 1024;

const shell: ToolSpec = {
  kind: "execute",
  tool: {
    name: "shell",
    description: "Run a bash command in the workspace. Output (stdout and stderr) is capped at 64 KiB.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "The bash command to run" },
        timeoutSeconds: { type: "number", description: "Kill the command after this many seconds (default 120)" },
      },
      required: ["command"],
    },
  },
  needsApproval: () => true,
  run: async (args, ctx) => {
    const rawTimeout = typeof args["timeoutSeconds"] === "number" && Number.isFinite(args["timeoutSeconds"]) ? Math.max(args["timeoutSeconds"], 1) : 120;
    const timeoutMs = Math.min(rawTimeout * 1000, 2_147_483_647);
    const res = await runShell(str(args, "command"), { cwd: ctx.workspace.root, timeoutMs, signal: ctx.signal });
    const notes = [res.timedOut ? `timed out after ${rawTimeout}s` : `exit ${res.exitCode}`, res.truncated ? "output truncated" : ""].filter(Boolean).join(", ");
    return text(`${res.output}\n[${notes}]`, res.timedOut || res.exitCode !== 0);
  },
};

const fsWrites = new Set(["write", "edit", "delete"]);

const fsTool: ToolSpec = {
  tool: {
    name: "fs",
    description:
      "Read, list, search, write, edit or delete files inside the workspace. Paths are relative to the workspace root. Reading a PNG, JPEG, GIF or WebP file shows the image, and reading a PDF, Word or PowerPoint file returns its text. Excel workbooks return first-sheet data; use the loft-office read_sheet tool for more rows and sheets.",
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
      case "read":
        return readFileContent(target, await ws.read(target, isOfficeFile(target) ? maxOfficeFileBytes : undefined), maxRead, ctx.signal);
      case "list":
        return text(
          (await ws.list(target))
            .map((e) => `${e.dir ? "d" : "f"} ${e.size}\t${e.name}`)
            .join("\n") || "(empty)",
        );
      case "search": {
        const re = new RegExp(str(args, "pattern"));
        const hits: string[] = [];
        const prefix = Buffer.allocUnsafe(maxRead);
        await ws.walk(target, async (file) => {
          const lines = (await ws.readPrefix(file, prefix)).toString("utf8").split("\n");
          for (const [i, line] of lines.entries()) {
            if (re.test(line)) hits.push(`${file}:${i + 1}: ${line.slice(0, 300)}`);
            if (hits.length === 200) return false;
          }
          return true;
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

export type ApprovalScope = { allow: string; deny: string };

export function approvalScope(name: string, args: unknown): ApprovalScope {
  const given = (typeof args === "object" && args !== null ? args : {}) as Args;
  if (name === "shell") return { allow: `shell:${String(given["command"])}`, deny: "shell" };
  if (name === "fs") {
    const action = String(given["action"]);
    if (action === "delete") return { allow: `fs:delete:${path.normalize(String(given["path"]))}`, deny: "fs:delete" };
    return { allow: "fs:edit", deny: "fs:edit" };
  }
  const key = name === "mcp_call_tool"
    ? `mcp:${JSON.stringify([given["server"], given["tool"]])}`
    : `tool:${name}`;
  return { allow: key, deny: key };
}

export const baseTools: ToolSpec[] = [shell, fsTool];
export const tools: ToolSpec[] = baseTools;

export function findTool(name: string, extra: readonly ToolSpec[] = []): ToolSpec | undefined {
  return baseTools.find((t) => t.tool.name === name) ?? extra.find((t) => t.tool.name === name);
}
