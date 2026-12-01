import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { client, PROTOCOL_VERSION, type RequestPermissionRequest, type SessionNotification } from "@agentclientprotocol/sdk";
import { fauxAssistantMessage, fauxToolCall, type JsonObject, type ToolResultMessage } from "@earendil-works/pi-ai";
import ExcelJS from "exceljs";
import JSZip from "jszip";

import { Workspace } from "../src/confined/index.ts";
import { baseTools } from "../src/tools/index.ts";
import { officeServer } from "../src/tools/mcp-discovery.ts";
import { officeTools } from "../src/tools/office/index.ts";
import { readSpreadsheet } from "../src/tools/office/read.ts";
import { acpHarness, tempDir } from "./helpers.ts";

const init = { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } };
const call = (name: string, args: Record<string, unknown>) => fauxAssistantMessage([fauxToolCall(name, JSON.parse(JSON.stringify(args)) as JsonObject)], { stopReason: "toolUse" });

const doc = {
  outPath: "reports/brief.docx",
  title: "Quarterly brief",
  cover: false,
  markdown: "# Results\n\nRevenue is **up**.\n\n| Item | Result |\n| --- | --- |\n| Revenue | 42 |\n\n1. Review\n2. Share",
};
const workbook = {
  outPath: "reports/results.xlsx",
  sheets: [
    { name: "Sales", header: ["Product", "Amount", "Rate"], rows: [["A", 100, 0.5], ["B", 200, 0.8], ["Total", { formula: "SUM(B2:B3)", result: 300 }, null]] },
    { name: "Summary", rows: [["Approved", true]] },
  ],
};
const slides = {
  outPath: "reports/deck.pptx",
  title: "Quarterly brief",
  slides: [
    { title: "Quarterly brief", layout: "cover", subtitle: "December" },
    { title: "Revenue is up", layout: "metrics", metrics: [{ label: "Revenue", value: 300 }, { label: "Orders", value: 42 }] },
    { title: "Next steps", layout: "comparison", columns: [{ title: "Today", bullets: ["Review"] }, { title: "Tomorrow", body: "Share" }], notes: "Review before presenting" },
  ],
};

function spec(name: string) {
  const tool = officeTools.find((item) => item.tool.name === name);
  assert.ok(tool, `missing ${name}`);
  return tool;
}

async function part(zip: JSZip, name: string): Promise<string> {
  const file = zip.file(name);
  assert.ok(file, name);
  return file.async("string");
}

test("Office tools are discoverable, require approval and deliver real editable files in ACP", async () => {
  const h = await acpHarness();
  const updates: SessionNotification[] = [];
  const approvals: RequestPermissionRequest[] = [];
  const cli = client({ name: "office" })
    .onNotification("session/update", ({ params }) => { updates.push(params); })
    .onRequest("session/request_permission", async ({ params }) => {
      approvals.push(params);
      return { outcome: { outcome: "selected", optionId: "allow_once" } };
    });
  const jobs = [
    ["make_docx", doc],
    ["make_xlsx", workbook],
    ["make_pptx", slides],
  ] as const;
  h.faux.setResponses([...jobs.flatMap(([tool, args]) => [
    call("mcp_list_tools", { server: officeServer, tool }),
    call("mcp_call_tool", { server: officeServer, tool, arguments: args }),
  ]), fauxAssistantMessage("The documents are ready.")]);
  try {
    await cli.connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", init);
      const { sessionId } = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [] });
      const result = await ctx.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "Prepare the quarterly report, workbook and deck." }] });
      assert.equal(result.stopReason, "end_turn");
      const calls = h.store.messages(sessionId).map((m) => m.message).filter((m): m is ToolResultMessage => m.role === "toolResult" && m.toolName === "mcp_call_tool");
      assert.equal(calls.length, 3);
      for (const entry of calls) assert.equal(entry.isError, false, JSON.stringify(entry.content));

      const expectedPaths = jobs.map(([, input]) => path.join(h.workspaceDir, input.outPath));
      assert.deepEqual(approvals.map((request) => request.toolCall.locations?.[0]?.path), expectedPaths);
      assert.deepEqual(approvals.map((request) => request.toolCall.kind), ["edit", "edit", "edit"]);
      assert.deepEqual(updates.flatMap(({ update }) => update.sessionUpdate === "tool_call" && update.kind === "edit" ? [update.locations?.[0]?.path] : []), expectedPaths);

      updates.length = 0;
      await ctx.request("session/load", { sessionId, cwd: h.workspaceDir, mcpServers: [] });
      assert.deepEqual(updates.flatMap(({ update }) => update.sessionUpdate === "tool_call" && update.kind === "edit" && update.status === "completed" ? [update.locations?.[0]?.path] : []), expectedPaths);
    });

    const workspace = new Workspace(h.workspaceDir);
    const word = await JSZip.loadAsync(await workspace.read(doc.outPath));
    const document = await part(word, "word/document.xml");
    assert.match(document, /Quarterly brief/);
    assert.match(document, /w:pStyle w:val="Heading1"/);
    assert.match(document, /<w:tbl>/);
    assert.match(document, /<w:b\/>/);

    const sheet = new ExcelJS.Workbook();
    await sheet.xlsx.load(Uint8Array.from(await workspace.read(workbook.outPath)).buffer);
    const sales = sheet.getWorksheet("Sales");
    assert.ok(sales);
    assert.equal(sales.getCell("B2").value, 100);
    assert.equal(sales.getCell("C2").numFmt, "0.0%");
    assert.deepEqual(sales.getCell("B4").value, { formula: "SUM(B2:B3)", result: 300 });
    assert.equal(sales.views[0]?.state, "frozen");
    assert.equal(sheet.getWorksheet("Summary")?.getCell("B1").value, true);

    const pptx = await JSZip.loadAsync(await workspace.read(slides.outPath));
    assert.match(await part(pptx, "ppt/slides/slide2.xml"), /Revenue is up/);
    assert.match(await part(pptx, "ppt/slides/slide3.xml"), /Tomorrow/);
    const types = await part(pptx, "[Content_Types].xml");
    for (const match of types.matchAll(/<Override\b[^>]*\bPartName="\/([^"]+)"/g)) assert.ok(pptx.file(match[1] ?? ""), `missing ${match[1]}`);

    const fs = baseTools.find((entry) => entry.tool.name === "fs");
    assert.ok(fs);
    const ctx = { workspace, signal: new AbortController().signal };
    const wordRead = await fs.run({ action: "read", path: doc.outPath }, ctx);
    assert.match(JSON.stringify(wordRead), /Revenue is up/);
    const deckRead = await fs.run({ action: "read", path: slides.outPath }, ctx);
    assert.match(JSON.stringify(deckRead), /Slide 2/);
    assert.match(JSON.stringify(deckRead), /Next steps/);
    const rows = await readSpreadsheet(await workspace.read(workbook.outPath), { path: workbook.outPath, sheet: "Sales", startRow: 2, limit: 1 }, ctx.signal);
    assert.deepEqual(rows.sheets, ["Sales", "Summary"]);
    assert.equal(rows.rows[0]?.cells["B2"], 100);
    assert.equal(rows.nextRow, 3);
    const totals = await readSpreadsheet(await workspace.read(workbook.outPath), { path: workbook.outPath, sheet: "Sales", startRow: 4 }, ctx.signal);
    assert.deepEqual(totals.rows[0]?.cells["B4"], { formula: "SUM(B2:B3)", result: 300 });
  } finally {
    h.close();
  }
});

test("Office authoring never clobbers a file without overwrite and never escapes the workspace", async () => {
  const root = await tempDir("loft-docs-");
  const workspace = new Workspace(root);
  const ctx = { workspace, signal: new AbortController().signal };
  const make = spec("make_docx");
  const first = await make.run(doc, ctx);
  assert.equal(first.isError, false);
  const original = await workspace.read(doc.outPath);
  await assert.rejects(make.run({ ...doc, markdown: "revised" }, ctx), /already exists/);
  assert.deepEqual(await workspace.read(doc.outPath), original);
  await assert.rejects(make.run({ ...doc, outPath: "../outside.docx" }, ctx), /outside the workspace/);
  await assert.rejects(make.run({ ...doc, outPath: path.join(root, "absolute.docx") }, ctx), /workspace-relative/);
  await assert.rejects(make.run({ ...doc, outPath: "wrong.pdf" }, ctx), /ending in .docx/);
  const stopped = AbortSignal.abort();
  await assert.rejects(make.run({ ...doc, outPath: "cancelled.docx" }, { workspace, signal: stopped }));
  await assert.rejects(workspace.read("cancelled.docx"), /ENOENT/);
  await make.run({ ...doc, markdown: "revised", overwrite: true }, ctx);
  assert.match(await part(await JSZip.loadAsync(await workspace.read(doc.outPath)), "word/document.xml"), /revised/);
});

test("denied Office generation creates no file", async () => {
  const h = await acpHarness();
  h.faux.setResponses([
    call("mcp_list_tools", { server: officeServer, tool: "make_docx" }),
    call("mcp_call_tool", { server: officeServer, tool: "make_docx", arguments: doc }),
    fauxAssistantMessage("No changes were made."),
  ]);
  try {
    await client({ name: "office-deny" }).onRequest("session/request_permission", async () => ({
      outcome: { outcome: "selected", optionId: "reject_once" },
    })).connectWith(h.app, async (ctx) => {
      await ctx.request("initialize", init);
      const { sessionId } = await ctx.request("session/new", { cwd: h.workspaceDir, mcpServers: [] });
      await ctx.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "save the report" }] });
      const result = h.store.messages(sessionId).map((m) => m.message).findLast((m) => m.role === "toolResult");
      assert.ok(result?.isError);
      await assert.rejects(new Workspace(h.workspaceDir).read(doc.outPath), /ENOENT/);
    });
  } finally {
    h.close();
  }
});

test("expanded Office XML is bounded before reading", async () => {
  const zip = new JSZip();
  zip.file("word/document.xml", "x".repeat(16 * 1024 * 1024 + 1));
  const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const workspace = new Workspace(await tempDir("loft-docs-large-"));
  await workspace.write("large.docx", bytes);
  const fs = baseTools.find((entry) => entry.tool.name === "fs");
  assert.ok(fs);
  const result = await fs.run({ action: "read", path: "large.docx" }, { workspace, signal: new AbortController().signal });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.content), /too much expanded XML/);
});
