import assert from "node:assert/strict";
import { test } from "node:test";

import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";

import { Workspace } from "../src/confined/index.ts";
import { baseTools, type ToolOutcome } from "../src/tools/index.ts";
import { harness, tempDir } from "./helpers.ts";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

function pdf(text: string): Buffer {
  const stream = `BT /F1 24 Tf 20 100 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [i, object] of objects.entries()) {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

async function read(name: string, data: Buffer | string): Promise<ToolOutcome> {
  const workspace = new Workspace(await tempDir("loft-files-"));
  await workspace.write(name, data);
  const fs = baseTools.find((t) => t.tool.name === "fs");
  assert.ok(fs);
  return fs.run({ action: "read", path: name }, { workspace, signal: AbortSignal.timeout(10_000) });
}

function textOf(outcome: ToolOutcome): string {
  return outcome.content.map((b) => (b.type === "text" ? b.text : "")).join("\n");
}

test("search reuses only the bytes read and preserves the byte and match limits in traversal order", async () => {
  const workspace = new Workspace(await tempDir("loft-search-"));
  const fs = baseTools.find((t) => t.tool.name === "fs");
  assert.ok(fs);
  const prefix = Buffer.alloc(256 * 1024, "x");
  prefix.write("match one\n");
  await workspace.write("a.log", Buffer.concat([prefix, Buffer.from("\nmatch outside the prefix")]));
  await workspace.write("b.log", "");
  await workspace.write("Z/first", "match two\n");
  await workspace.write("nested/many", "match again\n".repeat(201));
  const out = await fs.run({ action: "search", path: ".", pattern: "match" }, { workspace, signal: AbortSignal.timeout(5000) });
  assert.deepEqual(textOf(out).split("\n"), [
    "a.log:1: match one",
    "Z/first:1: match two",
    ...Array.from({ length: 198 }, (_, i) => `nested/many:${i + 1}: match again`),
  ]);
});

test("an image is read as an image, whatever its extension", async () => {
  for (const name of ["photo.png", "photo.dat"]) {
    const outcome = await read(name, png);
    assert.equal(outcome.isError, false);
    assert.deepEqual(outcome.content.filter((b) => b.type === "image"), [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }]);
  }
});

test("JPEG, GIF and WebP are recognised", async () => {
  const samples: [string, Buffer][] = [
    ["image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])],
    ["image/gif", Buffer.from("GIF89a\0\0", "latin1")],
    ["image/webp", Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1")],
  ];
  for (const [mimeType, data] of samples) {
    const block = (await read("sample", data)).content.find((b) => b.type === "image");
    assert.equal(block?.type === "image" ? block.mimeType : "", mimeType);
  }
});

test("an image over the limit is refused with a way forward", async () => {
  const outcome = await read("huge.png", Buffer.concat([png, Buffer.alloc(4 * 1024 * 1024)]));
  assert.equal(outcome.isError, true);
  assert.match(textOf(outcome), /smaller copy/i);
});

test("a PDF is read as its text", async () => {
  const outcome = await read("report.pdf", pdf("Quarterly revenue 4210"));
  assert.equal(outcome.isError, false, textOf(outcome));
  assert.match(textOf(outcome), /Quarterly revenue 4210/);
  assert.doesNotMatch(textOf(outcome), /%PDF|endobj/);
});

test("a PDF without text says how to look at its pages", async () => {
  const outcome = await read("scan.pdf", pdf(""));
  assert.equal(outcome.isError, true);
  assert.match(textOf(outcome), /pdftoppm/);
});

test("a damaged PDF is an error, not its bytes", async () => {
  const outcome = await read("bad.pdf", "%PDF-1.4\nnot really");
  assert.equal(outcome.isError, true);
  assert.doesNotMatch(textOf(outcome), /not really/);
});

test("other binary files are refused instead of decoded", async () => {
  const outcome = await read("data.bin", Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0xff, 0xfe]));
  assert.equal(outcome.isError, true);
  assert.match(textOf(outcome), /binary/);
});

test("text still reads as text", async () => {
  assert.equal(textOf(await read("notes.md", "# Café ✓")), "# Café ✓");
});

test("an image read reaches the model as an image", async () => {
  const { agent, faux, store, workspace } = await harness();
  await workspace.write("photo.png", png);
  const s = await agent.createSession({});
  faux.setResponses([fauxAssistantMessage([fauxToolCall("fs", { action: "read", path: "photo.png" })], { stopReason: "toolUse" }), fauxAssistantMessage("a pixel")]);
  await agent.send(s.id, "look");
  const result = store.messages(s.id).find((m) => m.message.role === "toolResult")?.message;
  assert.ok(result?.role === "toolResult" && result.content.some((b) => b.type === "image"));
});
