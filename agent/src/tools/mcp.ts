import type { McpServer, ToolKind } from "@agentclientprotocol/sdk";
import type { ImageContent, TextContent, Tool } from "@earendil-works/pi-ai";
import { StringDecoder } from "node:string_decoder";
import { spawnStdio, type StdioProcess } from "./shell/index.ts";
import type { Store } from "../store.ts";
import { McpDiscovery, officeServer, type CatalogEntry } from "./mcp-discovery.ts";
import type { ToolSpec } from "./index.ts";
import { officeTools } from "./office/index.ts";

type RpcResponse = {
  jsonrpc: string;
  id?: number;
  result?: unknown;
  error?: { code: number; message: string };
};

type McpToolDef = {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
};

type McpToolsListResult = {
  tools?: McpToolDef[];
  nextCursor?: string;
};

type McpContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | { type: string; [key: string]: unknown };

type McpCallResult = {
  structuredContent?: unknown;
  content?: McpContent[];
  isError?: boolean;
};

const textLimit = 1024 * 1024;
const contentLimit = 4 * 1024 * 1024;
const messageLimit = 16 * 1024 * 1024;

export class McpClient {
  private readonly proc: StdioProcess;
  private readonly decoder = new StringDecoder("utf8");
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  private buffer = "";
  private closed = false;

  private constructor(proc: StdioProcess) {
    this.proc = proc;
    proc.stdout.on("data", (chunk: Buffer | string) => {
      this.onChunk(typeof chunk === "string" ? chunk : this.decoder.write(chunk));
    });
    void proc.exited.then(
      (code) => this.failAll(new Error(`mcp server exited with code ${String(code)}`)),
      (err: unknown) => this.failAll(err instanceof Error ? err : new Error(String(err))),
    );
  }

  static async connect(server: McpServer, cwd: string): Promise<{ client: McpClient; tools: ToolSpec[] }> {
    if ("url" in server) {
      throw new Error(`unsupported non-stdio MCP server: ${server.name}`);
    }
    const env: Record<string, string | undefined> = {
      PATH: process.env["PATH"],
      TMPDIR: process.env["TMPDIR"],
      HOME: process.env["HOME"],
      HTTP_PROXY: process.env["HTTP_PROXY"],
      HTTPS_PROXY: process.env["HTTPS_PROXY"],
      http_proxy: process.env["http_proxy"],
      https_proxy: process.env["https_proxy"],
      NO_PROXY: process.env["NO_PROXY"],
      no_proxy: process.env["no_proxy"],
    };
    for (const pair of server.env) {
      env[pair.name] = pair.value;
    }
    const proc = spawnStdio(server.command, server.args, env, cwd);
    const client = new McpClient(proc);
    try {
      await client.request(
        "initialize",
        {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "loft-agent", version: "1.0.0" },
        },
        AbortSignal.timeout(15_000),
      );
      await client.notify("notifications/initialized", {});
      const defs: McpToolDef[] = [];
      let cursor: string | undefined;
      const cursors = new Set<string>();
      const deadline = AbortSignal.timeout(15_000);
      for (;;) {
        const res = await client.request<McpToolsListResult>(
          "tools/list",
          cursor === undefined ? {} : { cursor },
          deadline,
        );
        if (res.tools) defs.push(...res.tools);
        if (defs.length > 10_000) throw new Error("MCP tool catalog is too large");
        if (!res.nextCursor) break;
        if (cursors.has(res.nextCursor)) throw new Error("MCP tool catalog repeated a cursor");
        cursors.add(res.nextCursor);
        cursor = res.nextCursor;
      }
      const names = new Set<string>();
      for (const def of defs) {
        if (typeof def.name !== "string" || def.name.length === 0 || def.name.length > 256 || names.has(def.name)) throw new Error("invalid or duplicate MCP tool name");
        names.add(def.name);
      }
      const tools = defs.map((def): ToolSpec => {
        const readOnly = def.annotations?.readOnlyHint === true;
        const kind: ToolKind = readOnly ? "read" : "execute";
        return {
          kind,
          tool: {
            name: def.name,
            description: def.description ?? def.name,
            parameters: (def.inputSchema ?? { type: "object", properties: {} }) as unknown as Tool["parameters"],
          },
          needsApproval: () => !readOnly,
          run: async (args, ctx) => {
            const callRes = await client.request<McpCallResult>(
              "tools/call",
              { name: def.name, arguments: args },
              ctx.signal,
            );
            return translateResult(callRes);
          },
        };
      });
      return { client, tools };
    } catch (err) {
      client.close();
      throw err;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failAll(new Error("mcp client closed"));
    this.proc.close();
  }

  private async notify(method: string, params: unknown): Promise<void> {
    if (this.closed) throw new Error("mcp client closed");
    await this.writeLine(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }

  private request<T = unknown>(method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    if (this.closed) return Promise.reject(new Error("mcp client closed"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        this.pending.delete(id);
        reject(new Error(`mcp request ${method} aborted`));
        if (method === "tools/call") void this.notify("notifications/cancelled", { requestId: id, reason: "cancelled by the user" }).catch(() => { process.stderr.write("MCP cancellation notification could not be sent\n"); });
      };
      if (signal?.aborted) {
        reject(new Error(`mcp request ${method} aborted`));
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        resolve: (v) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(v as T);
        },
        reject: (err) => {
          signal?.removeEventListener("abort", onAbort);
          reject(err);
        },
      });
      void this.writeLine(JSON.stringify({ jsonrpc: "2.0", id, method, params })).catch((err: unknown) => {
        const entry = this.pending.get(id);
        if (entry) {
          this.pending.delete(id);
          entry.reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    });
  }

  private writeLine(line: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.proc.stdin.write(`${line}\n`, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  private onChunk(text: string): void {
    this.buffer += text;
    for (;;) {
      const nl = this.buffer.indexOf("\n");
      if (nl > messageLimit || (nl < 0 && this.buffer.length > messageLimit)) {
        this.failAll(new Error("MCP message exceeds 16 MiB"));
        this.buffer = "";
        this.close();
        return;
      }
      if (nl < 0) break;
      const raw = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (raw.length === 0) continue;
      let msg: RpcResponse;
      try {
        msg = JSON.parse(raw) as RpcResponse;
      } catch {
        continue;
      }
      if (msg.id === undefined) continue;
      const entry = this.pending.get(msg.id);
      if (!entry) continue;
      this.pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(`mcp ${msg.error.code}: ${msg.error.message}`));
      else entry.resolve(msg.result);
    }
  }

  private failAll(err: Error): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      entry.reject(err);
    }
  }
}

export type McpFailure = { server: string; reason: string };

export class McpRegistry {
  private readonly bySession = new Map<string, { clients: McpClient[]; tools: ToolSpec[]; failed: McpFailure[] }>();

  private readonly store?: Store;

  constructor(store?: Store) {
    this.store = store;
  }

  async attach(sessionId: string, servers: readonly McpServer[], cwd: string): Promise<McpFailure[]> {
    this.detach(sessionId);
    const clients: McpClient[] = [];
    const entries: CatalogEntry[] = officeTools.map((spec) => ({ server: officeServer, spec }));
    const failed: McpFailure[] = [];
    const counts = new Map<string, number>();
    for (const server of servers) counts.set(server.name, (counts.get(server.name) ?? 0) + 1);
    const settled = await Promise.allSettled(servers.map(async (s) => {
      if (s.name === officeServer || s.name.length === 0 || s.name.length > 256 || counts.get(s.name) !== 1) throw new Error("invalid, reserved or duplicate MCP server name");
      return McpClient.connect(s, cwd);
    }));
    for (const [i, result] of settled.entries()) {
      if (result.status === "fulfilled") {
        clients.push(result.value.client);
        const server = servers[i]?.name ?? "";
        for (const spec of result.value.tools) entries.push({ server, spec });
      } else {
        const reason: unknown = result.reason;
        failed.push({ server: servers[i]?.name ?? "", reason: reason instanceof Error ? reason.message : String(reason) });
      }
    }
    this.detach(sessionId);
    const tools = new McpDiscovery(sessionId, entries, this.store).tools();
    this.bySession.set(sessionId, { clients, tools, failed });
    return failed;
  }

  takeFailures(sessionId: string): McpFailure[] {
    return this.bySession.get(sessionId)?.failed.splice(0) ?? [];
  }

  tools(sessionId: string): ToolSpec[] {
    return this.bySession.get(sessionId)?.tools ?? [];
  }

  detach(sessionId: string): void {
    const cur = this.bySession.get(sessionId);
    if (!cur) return;
    this.bySession.delete(sessionId);
    for (const c of cur.clients) c.close();
  }

  closeAll(): void {
    for (const sid of Array.from(this.bySession.keys())) {
      this.detach(sid);
    }
  }
}

function translateResult(res: McpCallResult): { content: (TextContent | ImageContent)[]; isError: boolean } {
  const out: (TextContent | ImageContent)[] = [];
  for (const item of res.content ?? []) {
    if (item.type === "text" && typeof item.text === "string") {
      out.push({ type: "text", text: item.text });
    } else if (item.type === "image" && typeof item.data === "string" && typeof item.mimeType === "string") {
      out.push({ type: "image", data: item.data, mimeType: item.mimeType });
    } else {
      out.push({ type: "text", text: JSON.stringify(item) });
    }
  }
  if (out.length === 0) out.push({ type: "text", text: res.structuredContent === undefined ? "" : JSON.stringify(res.structuredContent) });
  const refused = refusalFor(out);
  if (refused !== undefined) return { content: [{ type: "text", text: refused }], isError: true };
  return { content: out, isError: Boolean(res.isError) };
}

function refusalFor(blocks: readonly (TextContent | ImageContent)[]): string | undefined {
  let text = 0;
  let total = 0;
  for (const block of blocks) {
    const size = Buffer.byteLength(block.type === "text" ? block.text : block.data, "utf8");
    total += size;
    if (block.type === "text") text += size;
  }
  const overText = text > textLimit;
  if (!overText && total <= contentLimit) return undefined;
  const what = overText ? "text" : "content";
  const size = mib(overText ? text : total);
  const limit = mib(overText ? textLimit : contentLimit);
  return `tool result refused: ${size} MiB of ${what} is over the ${limit} MiB limit for one result. Write the output to a file in the workspace with the fs or shell tool and reference that path instead.`;
}

function mib(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}
