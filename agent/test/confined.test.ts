import assert from "node:assert/strict";
import { symlink } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

import { EscapeError, Workspace } from "../src/confined/index.ts";
import { tempDir } from "./helpers.ts";

test("paths stay inside the workspace", async () => {
  const ws = new Workspace(await tempDir("ws-"));
  const outside = await tempDir("outside-");
  await ws.write("a/b.txt", "x");
  assert.equal((await ws.read("a/b.txt")).toString(), "x");
  assert.equal((await ws.read(path.join(ws.root, "a/b.txt"))).toString(), "x");
  await assert.rejects(ws.read("../etc/passwd"), EscapeError);
  await assert.rejects(ws.read("/etc/passwd"), EscapeError);
  await symlink(outside, path.join(ws.root, "link"));
  await assert.rejects(ws.write("link/escape.txt", "x"), EscapeError);
  await assert.rejects(ws.list("link"), EscapeError);
  const secret = new Workspace(outside);
  await secret.write("secret.txt", "s");
  await symlink(path.join(outside, "secret.txt"), path.join(ws.root, "file-link"));
  await assert.rejects(ws.read("file-link"), EscapeError);
  await symlink(path.join(outside, "missing.txt"), path.join(ws.root, "dangling"));
  await assert.rejects(ws.read("dangling"), EscapeError);
});

test("list and walk see files but skip .git and node_modules", async () => {
  const ws = new Workspace(await tempDir("ws-"));
  await ws.write("src/a.ts", "a");
  await ws.write(".git/config", "g");
  await ws.write("node_modules/x/index.js", "n");
  const seen: string[] = [];
  await ws.walk(".", async (f) => {
    seen.push(f);
    return true;
  });
  assert.deepEqual(seen, ["src/a.ts"]);
  assert.deepEqual(
    (await ws.list(".")).map((e) => e.name),
    [".git", "node_modules", "src"],
  );
});

test("a name that merely starts with two dots stays inside", async () => {
  const ws = new Workspace(await tempDir("ws-"));
  await ws.write("..notes", "x");
  assert.equal((await ws.read("..notes")).toString(), "x");
  await ws.write("..dir/f.txt", "y");
  assert.deepEqual(
    (await ws.list("..dir")).map((e) => e.name),
    ["f.txt"],
  );
  await assert.rejects(ws.read(".."), EscapeError);
  await assert.rejects(ws.read("../notes"), EscapeError);
});
