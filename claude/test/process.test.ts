import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeProcess, runCli } from "../src/process.ts";

test("aborting kills the process together with what it started", async () => {
  const controller = new AbortController();
  const child = claudeProcess();
  const program = `
    const { spawn } = require("node:child_process");
    const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    process.stdout.write(String(grandchild.pid));
    process.stderr.write("noise".repeat(1000) + "the end");
    setInterval(() => {}, 1000);
  `;
  const proc = child.spawn({ command: process.execPath, args: ["-e", program], env: process.env, signal: controller.signal });
  const [chunk] = await proc.stdout.take(1).toArray();
  const pid = Number(String(chunk));
  assert.ok(pid > 0);
  const deadline = AbortSignal.timeout(5000);
  while (!child.stderr().endsWith("the end") && !deadline.aborted) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(child.stderr().endsWith("the end"));
  assert.ok(child.stderr().length <= 2048);
  controller.abort();
  await child.exited();
  const alive = () => {
    try {
      return process.kill(pid, 0);
    } catch (err) {
      assert.equal((err as NodeJS.ErrnoException).code, "ESRCH");
      return false;
    }
  };
  while (alive() && !deadline.aborted) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(alive(), false);
});

test("a program that cannot start still counts as exited", async () => {
  const child = claudeProcess();
  const proc = child.spawn({ command: "/fixture/missing", args: [], env: {}, signal: new AbortController().signal });
  const failed = new Promise((resolve) => proc.once("error", resolve));
  await child.exited();
  assert.ok((await failed) instanceof Error);
});

test("the sign-in program's exit code is passed on", async () => {
  assert.equal(await runCli(process.execPath, ["-e", "process.exit(7)"]), 7);
});
