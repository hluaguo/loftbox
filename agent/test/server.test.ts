import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";

import { fauxAssistantMessage } from "@earendil-works/pi-ai";

import { serve } from "../src/server.ts";
import { harness, tempDir } from "./helpers.ts";
import { Workspace } from "../src/confined/index.ts";

async function start(t: TestContext, ui?: string) {
  const h = await harness();
  const server = await serve({ agent: h.agent, ui, keepAliveMs: 50 }, "127.0.0.1", 0);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (p: string, init?: RequestInit) => fetch(base + p, { ...init, signal: AbortSignal.timeout(5000) });
  return { ...h, server, base, call };
}

test("health, busy and the session API", async (t) => {
  const { call, faux } = await start(t);
  assert.deepEqual(await (await call("/healthz")).json(), { ok: true });
  assert.deepEqual(await (await call("/busy")).json(), { busy: false });
  assert.deepEqual(((await (await call("/api/models")).json()) as { id: string }[]).map((m) => m.id), ["m1"]);
  const created = await call("/api/sessions", { method: "POST", body: JSON.stringify({ mode: "auto" }) });
  assert.equal(created.status, 201);
  const session = (await created.json()) as { id: string; mode: string };
  assert.equal(session.mode, "auto");

  const events = await call(`/api/sessions/${session.id}/events`);
  const reader = events.body?.getReader();
  assert.ok(reader);
  faux.setResponses([fauxAssistantMessage("hello there")]);
  const sent = await call(`/api/sessions/${session.id}/messages`, { method: "POST", body: JSON.stringify({ text: "hi" }) });
  assert.equal(sent.status, 202);
  let stream = "";
  const decoder = new TextDecoder();
  while (!stream.includes('"type":"status","running":false')) {
    const chunk = await reader.read();
    assert.equal(chunk.done, false);
    stream += decoder.decode(chunk.value);
  }
  await reader.cancel();
  assert.match(stream, /"type":"text"/);
  const view = (await (await call(`/api/sessions/${session.id}`)).json()) as { messages: unknown[]; running: boolean };
  assert.equal(view.messages.length, 2);
  assert.equal(view.running, false);

  assert.equal((await call(`/api/sessions/${session.id}/approvals/nope`, { method: "POST", body: JSON.stringify({ approve: true }) })).status, 404);
  assert.equal((await call(`/api/sessions/${session.id}`, { method: "PATCH", body: JSON.stringify({ mode: "sometimes" }) })).status, 400);
  assert.equal((await call(`/api/sessions/${session.id}`, { method: "PATCH", body: JSON.stringify({ model: "other" }) })).status, 404);
  assert.equal((await call("/api/sessions/missing")).status, 404);
  assert.equal((await call(`/api/sessions/${session.id}/messages`, { method: "POST", body: "{" })).status, 400);
  assert.equal((await call(`/api/sessions/${session.id}`, { method: "DELETE" })).status, 204);
});

test("the UI is served with an SPA fallback and stays confined", async (t) => {
  const dir = await tempDir("ui-");
  const ui = new Workspace(dir);
  await ui.write("index.html", "<!doctype html><title>ws</title>");
  await ui.write("assets/app.js", "console.log(1)");
  const { call } = await start(t, dir);
  const index = await call("/sessions/abc");
  assert.equal(index.status, 200);
  assert.match(index.headers.get("content-type") ?? "", /text\/html/);
  const asset = await call("/assets/app.js");
  assert.match(asset.headers.get("cache-control") ?? "", /immutable/);
  assert.equal((await call("/assets/missing.js")).status, 404);
  assert.equal((await call("/..%2f..%2fetc%2fpasswd")).status, 403);
});
