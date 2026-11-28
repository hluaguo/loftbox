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

test("a process killed after a write leaves no torn record", { timeout: 30_000 }, async () => {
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
