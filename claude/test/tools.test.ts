import assert from "node:assert/strict";
import { test } from "node:test";
import { permissionResult, sessionUpdates } from "../src/permissions.ts";
import { userMessage } from "../src/prompt.ts";
import { boundedInput, inputContent, resultContent, toolLocations, toolTitle } from "../src/tools.ts";
import { visibleUserText } from "../src/updates.ts";

const cwd = "/work";

test("steps are titled by what they do", () => {
  const cases: [string, Record<string, unknown>, string][] = [
    ["Bash", { command: "npm   test\n--all" }, "Run `npm test --all`"],
    ["Write", { file_path: "/work/notes/a.md" }, "Write `notes/a.md`"],
    ["Edit", { file_path: "/etc/hosts" }, "Edit `/etc/hosts`"],
    ["Read", {}, "Read"],
    ["Grep", { pattern: "total" }, "Search for `total`"],
    ["WebSearch", { query: "news" }, "Search the web for news"],
    ["Task", { description: "check the invoices" }, "Check the invoices"],
    ["mcp__crm__find_contact", {}, "Find contact (crm)"],
    ["SomethingNew", {}, "Something new"],
  ];
  for (const [name, input, title] of cases) assert.equal(toolTitle(name, input, cwd), title);
  assert.ok(toolTitle("Bash", { command: "x".repeat(500) }, cwd).length < 100);
});

test("file steps carry their place and their change", () => {
  assert.deepEqual(toolLocations({ file_path: "a.md" }, cwd), [{ path: "/work/a.md" }]);
  assert.equal(toolLocations({ command: "ls" }, cwd), undefined);
  assert.deepEqual(inputContent("Write", { file_path: "/work/a.md", content: "" }, cwd), [{ type: "diff", path: "/work/a.md", oldText: null, newText: "" }]);
  assert.deepEqual(inputContent("Edit", { file_path: "/work/a.md", old_string: "a", new_string: "" }, cwd), [{ type: "diff", path: "/work/a.md", oldText: "a", newText: "" }]);
  assert.deepEqual(inputContent("Write", { file_path: "/work/a.md", content: "x".repeat(2 << 20) }, cwd), []);
});

test("a finished edit shows the lines that changed and keeps the preview when none are reported", () => {
  const patch = { filePath: "/work/a.md", structuredPatch: [{ lines: [" keep", "-old", "+new", "\\ No newline at end of file"] }] };
  assert.deepEqual(resultContent("Edit", "done", patch, false, cwd), [{ type: "diff", path: "/work/a.md", oldText: "keep\nold", newText: "keep\nnew" }]);
  assert.equal(resultContent("Write", "done", { filePath: "/work/a.md", structuredPatch: [] }, false, cwd), undefined);
});

function text(content: ReturnType<typeof resultContent>): string | undefined {
  const first = content?.[0];
  return first?.type === "content" && first.content.type === "text" ? first.content.text : undefined;
}

test("results are bounded and stopped steps read as plain language", () => {
  assert.ok((text(resultContent("Bash", "x".repeat(3 << 20), undefined, false, cwd))?.length ?? 0) < (1 << 20) + 10);
  assert.equal(text(resultContent("Bash", "The user doesn't want to proceed with this tool use. STOP", undefined, true, cwd)), "You stopped this step.");
  assert.equal(text(resultContent("Bash", "User declined tool execution.", undefined, true, cwd)), "You declined this step.");
  assert.equal(text(resultContent("Edit", "<tool_use_error>No match</tool_use_error>", undefined, true, cwd)), "No match");
  const image = [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AA" } }];
  assert.deepEqual(resultContent("Read", image, undefined, false, cwd), [{ type: "content", content: { type: "image", data: "AA", mimeType: "image/png" } }]);
  assert.ok(JSON.stringify(boundedInput({ content: "x".repeat(2 << 20) })).length < 200);
});

test("remembered permissions never reach a settings file", () => {
  const suggestions = [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "ls:*" }], behavior: "allow", destination: "localSettings" }] as const;
  assert.deepEqual(sessionUpdates("Bash", suggestions.map((s) => ({ ...s, rules: [...s.rules] }))).map(({ destination }) => destination), ["session"]);
  assert.equal(permissionResult({ toolName: "Bash", toolInput: {}, toolUseID: "t", decision: "reject" }).behavior, "deny");
});

test("prompts keep text, images and attached files", () => {
  const message = userMessage([
    { type: "text", text: "look" },
    { type: "image", data: "AA", mimeType: "image/png" },
    { type: "image", data: "AA", mimeType: "image/tiff" },
    { type: "resource_link", uri: "file:///work/a.md", name: "a.md" },
    { type: "resource", resource: { uri: "file:///work/b.md", text: "b" } },
  ]);
  assert.deepEqual(message?.message.content, [
    { type: "text", text: "look" },
    { type: "image", source: { type: "base64", media_type: "image/png", data: "AA" } },
    { type: "text", text: "[@a.md](file:///work/a.md)" },
    { type: "text", text: '<context ref="file:///work/b.md">\nb\n</context>' },
  ]);
  assert.equal(userMessage([{ type: "image", data: "AA", mimeType: "image/tiff" }]), undefined);
});

test("replayed messages hide what the person did not write", () => {
  assert.equal(visibleUserText("<command-name>/review</command-name><command-args>all</command-args>"), "/review all");
  assert.equal(visibleUserText("<system-reminder>x</system-reminder>hello"), "hello");
  assert.equal(visibleUserText("<local-command-stdout>x</local-command-stdout>"), "");
  assert.equal(visibleUserText("[Request interrupted by user for tool use]"), "");
});
