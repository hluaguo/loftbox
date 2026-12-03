import { randomUUID } from "node:crypto";
import { DatabaseSync, type StatementSync } from "node:sqlite";

import type { ToolKind } from "@agentclientprotocol/sdk";
import type { Message } from "@earendil-works/pi-ai";

export type Mode = "ask" | "auto";

export type Session = {
  id: string;
  title: string;
  model: string;
  mode: Mode;
  systemPrompt: string;
  created: number;
  updated: number;
};

export type StoredMessage = { seq: number; message: Message; hidden: boolean };

export type ToolCallStatus = "pending" | "approved" | "denied" | "done" | "error";

export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd: number };

type SessionRow = { id: string; title: string; model: string; mode: string; system_prompt: string; created: number; updated: number };

// Index the small billing record in sequence order, including hidden history.
// Keep damaged JSON for the reader to report without preventing other sessions from opening.
const billedUsage = `case
  when not json_valid(message) then message
  when json_extract(message, '$.role') = 'assistant' then coalesce(message -> '$.usage', 'null')
end`;

const schema = `
create table if not exists sessions (
  id text primary key,
  title text not null,
  model text not null,
  mode text not null check (mode in ('ask', 'auto')),
  system_prompt text not null,
  created integer not null,
  updated integer not null
);
create table if not exists messages (
  session_id text not null references sessions(id) on delete cascade,
  seq integer not null,
  message text not null,
  hidden integer not null default 0,
  primary key (session_id, seq)
);
create index if not exists visible_messages on messages (session_id, seq) where hidden = 0;
create index if not exists message_usage on messages (session_id, seq, ${billedUsage}) where (${billedUsage}) is not null;
create table if not exists mcp_disclosures (
  session_id text not null references sessions(id) on delete cascade,
  server text not null,
  tool text not null,
  fingerprint text not null,
  primary key (session_id, server, tool)
);
create table if not exists tool_calls (
  session_id text not null references sessions(id) on delete cascade,
  call_id text not null,
  name text not null,
  args text not null,
  status text not null,
  kind text,
  created integer not null,
  primary key (session_id, call_id)
);
`;

function toSession(r: SessionRow): Session {
  return { id: r.id, title: r.title, model: r.model, mode: r.mode === "auto" ? "auto" : "ask", systemPrompt: r.system_prompt, created: r.created, updated: r.updated };
}

export class Store {
  readonly db: DatabaseSync;
  readonly now: () => number;
  private readonly insertMessage: StatementSync;
  private readonly touchSession: StatementSync;

  constructor(file: string, now: () => number = Date.now) {
    this.db = new DatabaseSync(file);
    this.now = now;
    this.db.exec("pragma journal_mode = wal; pragma foreign_keys = on;");
    this.db.exec(schema);
    this.insertMessage = this.db.prepare(`
      insert into messages (session_id, seq, message)
      select ?, coalesce(max(seq), 0) + 1, ? from messages where session_id = ?
      returning seq`);
    this.touchSession = this.db.prepare("update sessions set updated = ? where id = ?");
    const toolColumns = this.db.prepare("pragma table_info(tool_calls)").all() as { name: string }[];
    if (!toolColumns.some((column) => column.name === "kind")) this.db.exec("alter table tool_calls add column kind text");
  }

  close(): void {
    this.db.close();
  }

  createSession(init: { model: string; mode: Mode; systemPrompt: string; title?: string }): Session {
    const t = this.now();
    const s: Session = { id: randomUUID(), title: init.title ?? "New session", model: init.model, mode: init.mode, systemPrompt: init.systemPrompt, created: t, updated: t };
    this.db.prepare("insert into sessions (id, title, model, mode, system_prompt, created, updated) values (?, ?, ?, ?, ?, ?, ?)").run(s.id, s.title, s.model, s.mode, s.systemPrompt, s.created, s.updated);
    return s;
  }

  session(id: string): Session | undefined {
    const row = this.db.prepare("select * from sessions where id = ?").get(id) as SessionRow | undefined;
    return row === undefined ? undefined : toSession(row);
  }

  sessions(): Session[] {
    return (this.db.prepare("select * from sessions order by updated desc").all() as SessionRow[]).map(toSession);
  }

  sessionSummaries(): Pick<Session, "id" | "title" | "updated">[] {
    return this.db.prepare("select id, title, updated from sessions order by updated desc").all() as Pick<Session, "id" | "title" | "updated">[];
  }

  updateSession(id: string, patch: { title?: string; model?: string; mode?: Mode }): Session | undefined {
    const s = this.session(id);
    if (s === undefined) return undefined;
    const next = { ...s, ...patch, updated: this.now() };
    this.db.prepare("update sessions set title = ?, model = ?, mode = ?, updated = ? where id = ?").run(next.title, next.model, next.mode, next.updated, id);
    return next;
  }

  deleteSession(id: string): boolean {
    return this.db.prepare("delete from sessions where id = ?").run(id).changes > 0;
  }

  lastSequence(id: string): number {
    const row = this.db.prepare("select coalesce(max(seq), 0) as seq from messages where session_id = ?").get(id) as { seq: number };
    return row.seq;
  }

  append(id: string, message: Message): number {
    const json = JSON.stringify(message);
    const updated = this.now();
    this.db.exec("savepoint append_message");
    try {
      const row = this.insertMessage.get(id, json, id) as { seq: number };
      this.touchSession.run(updated, id);
      this.db.exec("release append_message");
      return row.seq;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("rollback to append_message; release append_message");
      throw error;
    }
  }

  messages(id: string, includeHidden = false): StoredMessage[] {
    const rows = this.db.prepare(`select seq, message, hidden from messages where session_id = ? ${includeHidden ? "" : "and hidden = 0"} order by seq`).all(id) as { seq: number; message: string; hidden: number }[];
    return rows.map((r) => ({ seq: r.seq, message: JSON.parse(r.message) as Message, hidden: r.hidden === 1 }));
  }

  replace(id: string, seq: number, message: Message): void {
    this.db.prepare("update messages set message = ? where session_id = ? and seq = ?").run(JSON.stringify(message), id, seq);
  }

  hideThrough(id: string, seq: number): void {
    this.db.prepare("update messages set hidden = 1 where session_id = ? and hidden = 0 and seq <= ?").run(id, seq);
  }

  recordToolCall(id: string, callId: string, name: string, args: unknown, status: ToolCallStatus, kind?: ToolKind): void {
    this.db
      .prepare("insert into tool_calls (session_id, call_id, name, args, status, kind, created) values (?, ?, ?, ?, ?, ?, ?) on conflict (session_id, call_id) do update set status = excluded.status, kind = excluded.kind")
      .run(id, callId, name, JSON.stringify(args), status, kind ?? null, this.now());
  }

  toolCalls(id: string): { callId: string; name: string; status: ToolCallStatus; kind?: ToolKind }[] {
    return (this.db.prepare("select call_id, name, status, kind from tool_calls where session_id = ? order by created").all(id) as { call_id: string; name: string; status: ToolCallStatus; kind: ToolKind | null }[]).map((r) => ({
      callId: r.call_id,
      name: r.name,
      status: r.status,
      kind: r.kind ?? undefined,
    }));
  }

  discloseMcpTool(id: string, server: string, tool: string, fingerprint: string): void {
    this.db.prepare("insert into mcp_disclosures (session_id, server, tool, fingerprint) values (?, ?, ?, ?) on conflict (session_id, server, tool) do update set fingerprint = excluded.fingerprint").run(id, server, tool, fingerprint);
  }

  hasMcpDisclosure(id: string, server: string, tool: string, fingerprint: string): boolean {
    return this.db.prepare("select 1 from mcp_disclosures where session_id = ? and server = ? and tool = ? and fingerprint = ?").get(id, server, tool, fingerprint) !== undefined;
  }

  usage(id: string): Usage {
    const total: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
    const rows = this.db.prepare(`select ${billedUsage} as usage from messages where session_id = ? and (${billedUsage}) is not null order by seq`).iterate(id);
    for (const row of rows) {
      const usage = JSON.parse(row.usage as string) as Extract<Message, { role: "assistant" }>["usage"];
      total.input += usage.input;
      total.output += usage.output;
      total.cacheRead += usage.cacheRead;
      total.cacheWrite += usage.cacheWrite;
      total.costUsd += usage.cost.total;
    }
    return total;
  }
}
