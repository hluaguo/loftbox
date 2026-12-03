import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { Store } from "../src/store.ts";
import { tempDir } from "./helpers.ts";

function run(source: string, file: string): Promise<NodeJS.Signals | null> {
  const child = spawn(process.execPath, [source, file], { stdio: ["ignore", "ignore", "ignore"] });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (_code, signal) => resolve(signal));
  });
}

test("a process killed after a write leaves no torn record", async () => {
  const dir = await tempDir("loft-store-");
  const file = path.join(dir, "agent.db");
  new Store(file).close();
  const script = path.join(dir, "writer.mjs");
  await writeFile(
    script,
    `import { Store } from ${JSON.stringify(new URL("../src/store.ts", import.meta.url).href)};
const store = new Store(process.argv[2]);
const session = store.createSession({ model: "m1", mode: "ask", systemPrompt: "system" });
store.append(session.id, { role: "user", content: "survives a kill", timestamp: 1 });
process.kill(process.pid, "SIGKILL");
`,
  );
  assert.equal(await run(script, file), "SIGKILL");

  const store = new Store(file);
  try {
    const sessions = store.sessions();
    assert.equal(sessions.length, 1);
    const session = sessions[0];
    assert.ok(session);
    const messages = store.messages(session.id);
    assert.deepEqual(
      messages.map((m) => m.message),
      [{ role: "user", content: "survives a kill", timestamp: 1 }],
    );
    store.append(session.id, { role: "user", content: "and still writes", timestamp: 2 });
    assert.equal(store.messages(session.id).length, 2);
  } finally {
    store.close();
  }
});

test("opening an old database indexes hidden usage and keeps later edits in sync", async () => {
  const dir = await tempDir("loft-store-");
  const file = path.join(dir, "agent.db");
  const old = new Store(file);
  const s = old.createSession({ model: "m1", mode: "ask", systemPrompt: "" });
  const damaged = old.createSession({ model: "m1", mode: "ask", systemPrompt: "" });
  old.db.exec("drop index message_usage; drop index visible_messages");
  const usage = { input: 13, output: 5, cacheRead: 2, cacheWrite: 3, cost: { total: 0.125 } };
  const add = old.db.prepare("insert into messages (session_id, seq, message, hidden) values (?, 1, ?, 1)");
  add.run(s.id, JSON.stringify({ role: "assistant", usage }));
  add.run(damaged.id, "{");
  old.close();

  const store = new Store(file);
  try {
    assert.equal(store.lastSequence(s.id), 1);
    assert.deepEqual(store.messages(s.id), []);
    assert.deepEqual(store.usage(s.id), { input: 13, output: 5, cacheRead: 2, cacheWrite: 3, costUsd: 0.125 });
    assert.throws(() => store.usage(damaged.id), SyntaxError);
    store.replace(s.id, 1, { role: "user", content: "replacement", timestamp: 1 });
    assert.deepEqual(store.usage(s.id), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
    assert.equal(store.append(s.id, { role: "user", content: "visible", timestamp: 2 }), 2);
    assert.deepEqual(store.messages(s.id).map((m) => m.seq), [2]);
  } finally {
    store.close();
  }
});

test("an append rolls back its message when the session timestamp update fails", () => {
  const store = new Store(":memory:");
  try {
    const session = store.createSession({ model: "m1", mode: "ask", systemPrompt: "" });
    store.db.exec("create trigger fail_touch before update on sessions begin select raise(abort, 'touch failed'); end");
    const message = { role: "user" as const, content: "retry", timestamp: 1 };
    assert.throws(() => store.append(session.id, message), /touch failed/);
    assert.equal(store.lastSequence(session.id), 0);
    store.db.exec("drop trigger fail_touch");
    assert.equal(store.append(session.id, message), 1);
    assert.equal(store.messages(session.id).length, 1);
  } finally {
    store.close();
  }
});
