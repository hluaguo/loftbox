import { createHash } from "node:crypto";
import { validateToolArguments, type JsonObject } from "@earendil-works/pi-ai";
import type { Store } from "../store.ts";
import type { Args, PreparedTool, ToolOutcome, ToolSpec } from "./index.ts";

export const listMcpTool = "mcp_list_tools";
export const callMcpTool = "mcp_call_tool";
export const officeServer = "loft-office";

export type CatalogEntry = { server: string; spec: ToolSpec };

const pageSize = 50;
const descriptionLimit = 240;
const definitionLimit = 256 * 1024;
const nameSchema = { type: "string", minLength: 1, maxLength: 256 };

function text(value: unknown): ToolOutcome {
  return { content: [{ type: "text", text: JSON.stringify(value) }], isError: false };
}

function requiredString(args: Args, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value === "") throw new Error(`Missing ${key}; use ${listMcpTool} to find the exact tool.`);
  return value;
}

function identity(server: string, tool: string): string {
  return JSON.stringify([server, tool]);
}

function describe(entry: CatalogEntry) {
  return {
    server: entry.server,
    tool: entry.spec.tool.name,
    description: entry.spec.tool.description,
    readOnly: entry.spec.kind === "read" || entry.spec.kind === "search",
    inputSchema: entry.spec.tool.parameters,
  };
}

function fingerprint(entry: CatalogEntry): string {
  return createHash("sha256").update(JSON.stringify(describe(entry))).digest("hex");
}

export class McpDiscovery {
  private readonly entries: CatalogEntry[];
  private readonly byIdentity: Map<string, CatalogEntry>;
  private readonly disclosed = new Map<string, string>();
  private readonly sessionId: string;
  private readonly store?: Store;

  constructor(sessionId: string, entries: readonly CatalogEntry[], store?: Store) {
    this.sessionId = sessionId;
    this.store = store;
    this.entries = entries.toSorted((a, b) => a.server.localeCompare(b.server) || a.spec.tool.name.localeCompare(b.spec.tool.name));
    this.byIdentity = new Map(this.entries.map((entry) => [identity(entry.server, entry.spec.tool.name), entry]));
  }

  private lookup(server: string, tool: string): CatalogEntry {
    const entry = this.byIdentity.get(identity(server, tool));
    if (!entry) throw new Error(`Unknown tool ${server}/${tool}. Use ${listMcpTool} to find available tools.`);
    return entry;
  }

  private discover(args: Args): ToolOutcome {
    if (args["tool"] !== undefined) {
      const server = requiredString(args, "server");
      const tool = requiredString(args, "tool");
      const entry = this.lookup(server, tool);
      const definition = describe(entry);
      const serialized = JSON.stringify(definition);
      if (Buffer.byteLength(serialized) > definitionLimit) throw new Error("This tool's definition is too large to inspect. Choose another tool.");
      const hash = fingerprint(entry);
      this.disclosed.set(identity(server, tool), hash);
      this.store?.discloseMcpTool(this.sessionId, server, tool, hash);
      return { content: [{ type: "text", text: serialized }], isError: false };
    }

    const server = typeof args["server"] === "string" ? args["server"] : undefined;
    const terms = typeof args["query"] === "string" ? args["query"].toLowerCase().split(/\s+/).filter(Boolean) : [];
    const offset = typeof args["offset"] === "number" ? args["offset"] : 0;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("offset must be a nonnegative integer");
    const entries = this.entries.filter((entry) => {
      if (server !== undefined && entry.server !== server) return false;
      const searchable = `${entry.server} ${entry.spec.tool.name} ${entry.spec.tool.description}`.toLowerCase();
      return terms.every((term) => searchable.includes(term));
    });
    const tools = entries.slice(offset, offset + pageSize).map((entry) => ({
      server: entry.server,
      tool: entry.spec.tool.name,
      description: entry.spec.tool.description.slice(0, descriptionLimit),
      readOnly: entry.spec.kind === "read" || entry.spec.kind === "search",
    }));
    return text({
      tools,
      total: entries.length,
      ...(offset + tools.length < entries.length ? { nextOffset: offset + tools.length } : {}),
      next: `To inspect a definition, call ${listMcpTool} with its exact server and tool.`,
    });
  }

  private prepare(args: Args): PreparedTool {
    const server = requiredString(args, "server");
    const tool = requiredString(args, "tool");
    const entry = this.lookup(server, tool);
    const hash = fingerprint(entry);
    if (this.disclosed.get(identity(server, tool)) !== hash && !this.store?.hasMcpDisclosure(this.sessionId, server, tool, hash)) {
      throw new Error(`Inspect ${server}/${tool} first with ${listMcpTool}({server:${JSON.stringify(server)},tool:${JSON.stringify(tool)}}). No action was taken.`);
    }
    const raw = args["arguments"];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("arguments must be an object matching the inspected definition");
    const validated = validateToolArguments(entry.spec.tool, { id: "mcp", type: "toolCall", name: tool, arguments: raw as JsonObject }) as Args;
    return {
      kind: entry.spec.kind ?? "other",
      args: { server, tool, arguments: validated },
      needsApproval: entry.spec.needsApproval(validated),
      run: (ctx) => entry.spec.run(validated, ctx),
    };
  }

  tools(): ToolSpec[] {
    if (this.entries.length === 0) return [];
    return [
      {
        kind: "search",
        tool: {
          name: listMcpTool,
          description: "Discover available connected-app, desktop and Office tools. List or search summaries (50 per page); supply exact server and tool to inspect one complete schema before calling it.",
          parameters: {
            type: "object",
            properties: {
              server: { ...nameSchema, description: "Optional exact server name" },
              query: { type: "string", maxLength: 256, description: "Optional words to search in names and descriptions" },
              tool: { ...nameSchema, description: "Exact tool name for full schema inspection; requires server" },
              offset: { type: "integer", minimum: 0, description: "nextOffset from a previous listing" },
            },
            additionalProperties: false,
          },
        },
        needsApproval: () => false,
        run: async (args) => this.discover(args),
      },
      {
        tool: {
          name: callMcpTool,
          description: "Call an inspected tool on an exact server using its input schema. Inspect it with mcp_list_tools before the first call. The selected tool's own approval policy applies.",
          parameters: {
            type: "object",
            properties: {
              server: nameSchema,
              tool: nameSchema,
              arguments: { type: "object", description: "Arguments matching the inspected tool schema" },
            },
            required: ["server", "tool", "arguments"],
            additionalProperties: false,
          },
        },
        prepare: (args) => this.prepare(args),
        needsApproval: () => true,
        run: async () => {
          throw new Error("MCP calls must pass through the selected tool's approval hook");
        },
      },
    ];
  }
}
