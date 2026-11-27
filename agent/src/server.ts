import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";

import { type Agent, BusyError, NotFoundError } from "./agent.ts";
import { EscapeError, Workspace } from "./confined/index.ts";
import type { Mode } from "./store.ts";

const maxBody = 1 << 20;

const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBody) throw new HttpError(413, "request body too large");
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return {};
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new HttpError(400, "expected a JSON object");
  return parsed as Record<string, unknown>;
}

function mode(v: unknown): Mode | undefined {
  if (v === undefined) return undefined;
  if (v === "ask" || v === "auto") return v;
  throw new HttpError(400, "mode must be ask or auto");
}

function optString(v: unknown, name: string): string | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw new HttpError(400, `${name} must be a string`);
  return v;
}

export type ServerOptions = { agent: Agent; ui: string | undefined; keepAliveMs?: number };

export function handler(opts: ServerOptions) {
  const { agent } = opts;
  const ui = opts.ui === undefined ? undefined : new Workspace(opts.ui);
  const keepAliveMs = opts.keepAliveMs ?? 15_000;

  const sessionView = (id: string) => ({
    session: agent.session(id),
    running: agent.running(id),
    messages: agent.opts.store.messages(id),
    toolCalls: agent.opts.store.toolCalls(id),
    usage: agent.opts.store.usage(id),
  });

  const events = (req: IncomingMessage, res: ServerResponse, id: string) => {
    agent.session(id);
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no" });
    res.write(`event: hello\ndata: ${JSON.stringify({ running: agent.running(id) })}\n\n`);
    const unsubscribe = agent.subscribe(id, (event) => res.write(`data: ${JSON.stringify(event)}\n\n`));
    const ping = setInterval(() => res.write(": keepalive\n\n"), keepAliveMs);
    req.on("close", () => {
      clearInterval(ping);
      unsubscribe();
    });
  };

  const api = async (req: IncomingMessage, res: ServerResponse, parts: string[]): Promise<void> => {
    const method = req.method ?? "GET";
    const [resource, id, sub, subId] = parts;
    if (resource === "models" && parts.length === 1 && method === "GET") {
      return send(res, 200, agent.opts.modelList.map((m) => ({ id: m.id, api: m.api, contextWindow: m.contextWindow, maxTokens: m.maxTokens, cost: m.cost })));
    }
    if (resource !== "sessions") throw new HttpError(404, "not found");
    if (id === undefined) {
      if (method === "GET") return send(res, 200, agent.opts.store.sessions());
      if (method === "POST") {
        const body = await readJson(req);
        const model = optString(body["model"], "model");
        const created = await agent.createSession({ ...(model === undefined ? {} : { model }), ...(body["mode"] === undefined ? {} : { mode: mode(body["mode"]) }) });
        return send(res, 201, created);
      }
      throw new HttpError(405, "method not allowed");
    }
    if (sub === undefined) {
      if (method === "GET") return send(res, 200, sessionView(id));
      if (method === "PATCH") {
        const body = await readJson(req);
        const model = optString(body["model"], "model");
        if (model !== undefined) agent.model(model);
        const m = mode(body["mode"]);
        const title = optString(body["title"], "title");
        const updated = agent.opts.store.updateSession(id, { ...(model === undefined ? {} : { model }), ...(m === undefined ? {} : { mode: m }), ...(title === undefined ? {} : { title }) });
        if (updated === undefined) throw new NotFoundError(`session ${id} not found`);
        return send(res, 200, updated);
      }
      if (method === "DELETE") {
        if (agent.running(id)) throw new BusyError("session is running");
        if (!agent.opts.store.deleteSession(id)) throw new NotFoundError(`session ${id} not found`);
        res.writeHead(204).end();
        return;
      }
      throw new HttpError(405, "method not allowed");
    }
    if (sub === "events" && method === "GET") return events(req, res, id);
    if (method !== "POST") throw new HttpError(405, "method not allowed");
    const body = await readJson(req);
    if (sub === "messages") {
      const text = optString(body["text"], "text");
      if (text === undefined || text.trim() === "") throw new HttpError(400, "text is required");
      void agent.send(id, text);
      return send(res, 202, { running: true });
    }
    if (sub === "cancel") return send(res, 200, { cancelled: agent.cancel(id) });
    if (sub === "approvals" && subId !== undefined) {
      if (typeof body["approve"] !== "boolean") throw new HttpError(400, "approve must be a boolean");
      if (!agent.approve(id, subId, body["approve"])) throw new HttpError(404, "no pending approval");
      return send(res, 200, { ok: true });
    }
    if (sub === "answers" && subId !== undefined) {
      const text = optString(body["text"], "text") ?? "";
      if (!agent.answer(id, subId, text)) throw new HttpError(404, "no pending question");
      return send(res, 200, { ok: true });
    }
    throw new HttpError(404, "not found");
  };

  const serveUi = async (res: ServerResponse, pathname: string) => {
    if (ui === undefined) throw new HttpError(404, "no UI bundled");
    const rel = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
    const ext = path.extname(rel);
    const file = await ui.read(rel).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT" && ext === "") return ui.read("index.html");
      throw err;
    });
    res.writeHead(200, {
      "content-type": contentTypes[ext === "" ? ".html" : ext] ?? "application/octet-stream",
      "cache-control": rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache",
      "x-content-type-options": "nosniff",
    });
    res.end(file);
  };

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://agent");
    try {
      if (url.pathname === "/healthz") return send(res, 200, { ok: true });
      if (url.pathname === "/busy") return send(res, 200, { busy: agent.busy() });
      if (url.pathname.startsWith("/api/")) return await api(req, res, url.pathname.slice(5).split("/").filter(Boolean));
      if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "method not allowed");
      return await serveUi(res, url.pathname);
    } catch (err) {
      const status =
        err instanceof HttpError ? err.status : err instanceof NotFoundError ? 404 : err instanceof BusyError ? 409 : err instanceof EscapeError ? 403 : err instanceof SyntaxError ? 400 : (err as NodeJS.ErrnoException).code === "ENOENT" ? 404 : 500;
      if (res.headersSent) {
        res.end();
        return;
      }
      send(res, status, { error: err instanceof Error ? err.message : String(err) });
    }
  };
}

export function serve(opts: ServerOptions, host: string, port: number): Promise<Server> {
  const server = createServer(handler(opts));
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}
