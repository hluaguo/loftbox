import assert from "node:assert/strict";
import test from "node:test";

import { toolCallTitle } from "../src/acp.ts";

test("a shell call is titled with its command on one line", () => {
  assert.equal(toolCallTitle("shell", { command: "ls -la" }), "Run `ls -la`");
  assert.equal(toolCallTitle("shell", { command: "  pnpm   test \n" }), "Run `pnpm test`");
  assert.equal(toolCallTitle("shell", { command: "printf 'a'\nprintf 'b'" }), "Run `printf 'a' printf 'b'`");
  assert.equal(toolCallTitle("shell", { command: "printf '%s\\n' \"hi there\"" }), "Run `printf '%s\\n' \"hi there\"`");
});

test("a long shell command is clipped at eighty characters with an ellipsis", () => {
  const command = `echo ${"x".repeat(200)}`;
  const title = toolCallTitle("shell", { command });
  assert.equal(title, `Run \`${command.slice(0, 79)}…\``);
  assert.equal(title.length, 86);
  assert.equal(toolCallTitle("shell", { command: "y".repeat(80) }), `Run \`${"y".repeat(80)}\``);
  assert.equal(toolCallTitle("shell", { command: "y".repeat(81) }), `Run \`${"y".repeat(79)}…\``);
});

test("an fs call is titled with its operation and path", () => {
  assert.equal(toolCallTitle("fs", { action: "read", path: "notes.md" }), "Read `notes.md`");
  assert.equal(toolCallTitle("fs", { action: "write", path: "notes.md", content: "hi" }), "Write `notes.md`");
  assert.equal(toolCallTitle("fs", { action: "edit", path: "src/a.ts", old: "a", new: "b" }), "Edit `src/a.ts`");
  assert.equal(toolCallTitle("fs", { action: "delete", path: "old.txt" }), "Delete `old.txt`");
  assert.equal(toolCallTitle("fs", { action: "list", path: "." }), "List `.`");
  assert.equal(toolCallTitle("fs", { action: "search", path: "docs", pattern: "x" }), "Search `docs`");
});

test("an MCP tool name is humanised only when it is unambiguous", () => {
  assert.equal(toolCallTitle("computer_click", { x: 10, y: 20 }), "Computer click");
  assert.equal(toolCallTitle("computer-screenshot", { display: 1 }), "Computer screenshot");
  assert.equal(toolCallTitle("screenshot", { display: 1 }), "Screenshot");
  assert.equal(toolCallTitle("getUserProfile", { id: 1 }), "getUserProfile");
  assert.equal(toolCallTitle("WebFetch", { url: "https://example.test" }), "WebFetch");
  assert.equal(toolCallTitle("näive_tool", { x: 1 }), "näive_tool");
});

test("a call without arguments keeps its name", () => {
  assert.equal(toolCallTitle("computer_screenshot", {}), "computer_screenshot");
  assert.equal(toolCallTitle("computer_screenshot", undefined), "computer_screenshot");
  assert.equal(toolCallTitle("shell", {}), "shell");
  assert.equal(toolCallTitle("fs", { action: "read" }), "fs");
  assert.equal(toolCallTitle("fs", { path: "notes.md" }), "fs");
  assert.equal(toolCallTitle("shell", { command: "   " }), "shell");
});
