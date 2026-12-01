import path from "node:path";
import { SaxesParser, type SaxesTagPlain } from "saxes";
import { fromBufferPromise } from "yauzl";
import { maxOfficeFileBytes, type ReadSheetInput } from "./schema.ts";

const maxArchiveEntries = 4096;
const maxXmlBytes = 16 * 1024 * 1024;
const maxTotalXmlBytes = 32 * 1024 * 1024;
const maxRows = 200;
const maxColumns = 100;
const maxCellChars = 4000;
const maxPreviewChars = 200_000;
type Parts = ReadonlyMap<string, string>;
type Format = ".docx" | ".xlsx" | ".pptx";

function format(target: string): Format | undefined {
  const ext = path.extname(target).toLowerCase();
  return ext === ".docx" || ext === ".xlsx" || ext === ".pptx" ? ext : undefined;
}

export function isOfficeFile(target: string): boolean {
  return format(target) !== undefined;
}

function relevant(ext: Format, name: string): boolean {
  if (ext === ".docx") return name === "word/document.xml";
  if (ext === ".pptx") return name === "ppt/presentation.xml" || name === "ppt/_rels/presentation.xml.rels" || /^ppt\/slides\/[^/]+\.xml$/.test(name);
  return name === "xl/workbook.xml" || name === "xl/_rels/workbook.xml.rels" || name === "xl/sharedStrings.xml" || /^xl\/worksheets\/[^/]+\.xml$/.test(name);
}

async function partsOf(data: Buffer, ext: Format, signal: AbortSignal): Promise<Parts> {
  if (data.length > maxOfficeFileBytes) throw new Error("Office file exceeds 32 MiB");
  const zip = await fromBufferPromise(data, { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true });
  const parts = new Map<string, string>();
  let total = 0;
  try {
    if (zip.entryCount > maxArchiveEntries) throw new Error("Office file has too many package parts");
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted();
      if (!relevant(ext, entry.fileName)) continue;
      if (parts.has(entry.fileName)) throw new Error("Office file has duplicate package parts");
      if (entry.uncompressedSize > maxXmlBytes || total + entry.uncompressedSize > maxTotalXmlBytes) throw new Error("Office file has too much expanded XML to read");
      const stream = await zip.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of stream) {
        signal.throwIfAborted();
        const bytes = chunk as Buffer;
        size += bytes.length;
        if (size > maxXmlBytes || total + size > maxTotalXmlBytes) throw new Error("Office file exceeds the XML reading limit");
        chunks.push(bytes);
      }
      total += size;
      parts.set(entry.fileName, Buffer.concat(chunks).toString("utf8"));
    }
  } finally {
    zip.close();
  }
  return parts;
}

function localName(name: string): string {
  return name.split(":").at(-1) ?? "";
}

function parse(xml: string, callbacks: { open?: (tag: SaxesTagPlain, name: string) => void; close?: (name: string) => void; text?: (value: string) => void }): void {
  const parser = new SaxesParser({ xmlns: false });
  parser.on("doctype", () => { throw new Error("Document type declarations are not supported in Office files"); });
  parser.on("error", (err) => { throw err; });
  parser.on("opentag", (tag) => callbacks.open?.(tag, localName(tag.name)));
  parser.on("closetag", (tag) => callbacks.close?.(localName(tag.name)));
  parser.on("text", (value) => callbacks.text?.(value));
  parser.on("cdata", (value) => callbacks.text?.(value));
  parser.write(xml).close();
}

function required(parts: Parts, name: string): string {
  const xml = parts.get(name);
  if (xml === undefined) throw new Error(`Office package is missing ${name}`);
  return xml;
}

function paragraphs(xml: string): string {
  let output = "";
  let line = "";
  let capture = false;
  parse(xml, {
    open: (_tag, name) => {
      if (name === "p") line = "";
      if (name === "t") capture = true;
      if (name === "tab") line += "\t";
      if (name === "br") line += "\n";
    },
    text: (value) => {
      if (capture && line.length < maxPreviewChars) line += value.slice(0, maxPreviewChars - line.length);
    },
    close: (name) => {
      if (name === "t") capture = false;
      if (name === "p" && output.length < maxPreviewChars) output += `${line}\n`.slice(0, maxPreviewChars - output.length);
    },
  });
  return output.trim();
}

function relations(xml: string, root: string, prefix: string): Map<string, string> {
  const result = new Map<string, string>();
  parse(xml, { open: (tag, name) => {
    if (name !== "Relationship" || tag.attributes["TargetMode"] === "External") return;
    const id = tag.attributes["Id"];
    const target = tag.attributes["Target"];
    if (!id || !target) return;
    const part = target.startsWith("/") ? path.posix.normalize(target.slice(1)) : path.posix.join(root, target);
    if (part.startsWith(prefix) && !part.slice(prefix.length).includes("/") && part.endsWith(".xml")) result.set(id, part);
  } });
  return result;
}

function slideText(parts: Parts): string {
  const rels = relations(required(parts, "ppt/_rels/presentation.xml.rels"), "ppt", "ppt/slides/");
  const ids: string[] = [];
  parse(required(parts, "ppt/presentation.xml"), { open: (tag, name) => {
    if (name === "sldId" && tag.attributes["r:id"]) ids.push(tag.attributes["r:id"]);
  } });
  if (ids.length === 0) throw new Error("Presentation has no slides");
  const output: string[] = [];
  let size = 0;
  for (const [index, id] of ids.entries()) {
    const part = rels.get(id);
    if (!part) throw new Error("Presentation has an unreadable slide reference");
    const text = `Slide ${index + 1}\n${paragraphs(required(parts, part))}`;
    if (size + text.length > maxPreviewChars) {
      output.push("[Presentation text truncated; use the original file for later slides.]");
      break;
    }
    size += text.length;
    output.push(text);
  }
  return output.join("\n\n");
}

function sharedStrings(xml: string | undefined): string[] {
  const strings: string[] = [];
  if (xml === undefined) return strings;
  let current = "";
  let capture = false;
  parse(xml, {
    open: (_tag, name) => {
      if (name === "si") current = "";
      if (name === "t") capture = true;
    },
    text: (value) => {
      if (capture) current += value.slice(0, Math.max(0, maxCellChars - current.length));
    },
    close: (name) => {
      if (name === "t") capture = false;
      if (name === "si") {
        if (strings.length >= 200_000) throw new Error("Workbook has too many shared strings");
        strings.push(current);
      }
    },
  });
  return strings;
}

type CellValue = string | number | boolean | null | { formula: string; result: string | number | boolean | null };
type SheetRow = { row: number; cells: Record<string, CellValue> };
type SheetResult = { sheets: string[]; sheet: string; rows: SheetRow[]; nextRow?: number; truncated?: boolean };

function sheetNames(parts: Parts): { name: string; part: string }[] {
  const rels = relations(required(parts, "xl/_rels/workbook.xml.rels"), "xl", "xl/worksheets/");
  const sheets: { name: string; part: string }[] = [];
  parse(required(parts, "xl/workbook.xml"), { open: (tag, name) => {
    if (name !== "sheet") return;
    const display = tag.attributes["name"];
    const part = rels.get(tag.attributes["r:id"] ?? "");
    if (display && part) sheets.push({ name: display, part });
  } });
  return sheets;
}

function parseCell(type: string, raw: string, strings: readonly string[]): string | number | boolean | null {
  if (type === "s") return strings[Number(raw)] ?? "";
  if (type === "b") return raw === "1";
  if (raw === "") return null;
  if (type === "" || type === "n") {
    const number = Number(raw);
    if (Number.isFinite(number)) return number;
  }
  return raw;
}

function sheetRows(xml: string, strings: readonly string[], start: number, limit: number): Pick<SheetResult, "rows" | "nextRow" | "truncated"> {
  const rows: SheetRow[] = [];
  let row = 0;
  let cells: Record<string, CellValue> | undefined;
  let cell = "";
  let cellType = "";
  let raw = "";
  let formula = "";
  let capture = "";
  let size = 0;
  let columns = 0;
  let nextRow: number | undefined;
  let truncated = false;
  parse(xml, {
    open: (tag, name) => {
      if (name === "row") {
        row = Number(tag.attributes["r"] ?? row + 1);
        if (!Number.isSafeInteger(row) || row < 1) throw new Error("Invalid spreadsheet row number");
        cells = row >= start && rows.length < limit && nextRow === undefined ? {} : undefined;
        if (row >= start && cells === undefined) nextRow ??= row;
        columns = 0;
      }
      if (cells === undefined) return;
      if (name === "c") {
        columns += 1;
        cell = tag.attributes["r"] ?? "";
        if (!/^[A-Z]{1,3}[1-9][0-9]*$/.test(cell) || columns > maxColumns) {
          cell = "";
          truncated = true;
        }
        cellType = tag.attributes["t"] ?? "";
        raw = "";
        formula = "";
      }
      if (cell && (name === "v" || name === "t" || name === "f")) capture = name;
    },
    text: (value) => {
      if (capture === "f") formula += value.slice(0, Math.max(0, maxCellChars - formula.length));
      else if (capture) raw += value.slice(0, Math.max(0, maxCellChars - raw.length));
    },
    close: (name) => {
      if (capture === name) capture = "";
      if (name === "c" && cells && cell) {
        const value = parseCell(cellType, raw, strings);
        cells[cell] = formula ? { formula, result: value } : value;
        cell = "";
      }
      if (name === "row" && cells) {
        const item = { row, cells };
        const bytes = JSON.stringify(item).length;
        if (size + bytes <= maxPreviewChars) {
          rows.push(item);
          size += bytes;
        } else {
          nextRow ??= row;
          truncated = true;
        }
        cells = undefined;
      }
    },
  });
  return { rows, ...(nextRow === undefined ? {} : { nextRow }), ...(truncated ? { truncated } : {}) };
}

export async function readSpreadsheet(data: Buffer, input: ReadSheetInput, signal: AbortSignal): Promise<SheetResult> {
  const parts = await partsOf(data, ".xlsx", signal);
  const sheets = sheetNames(parts);
  const sheet = input.sheet ? sheets.find((item) => item.name === input.sheet) : sheets[0];
  if (!sheet) throw new Error(`Worksheet not found. Available sheets: ${sheets.map((item) => item.name).join(", ")}`);
  const values = sheetRows(required(parts, sheet.part), sharedStrings(parts.get("xl/sharedStrings.xml")), input.startRow ?? 1, Math.min(input.limit ?? 50, maxRows));
  return { sheets: sheets.map((item) => item.name), sheet: sheet.name, ...values };
}

export async function readOffice(target: string, data: Buffer, signal: AbortSignal): Promise<string> {
  const ext = format(target);
  if (!ext) throw new Error("Unsupported Office format");
  if (ext === ".xlsx") return JSON.stringify(await readSpreadsheet(data, { path: target }, signal));
  const parts = await partsOf(data, ext, signal);
  const text = ext === ".docx" ? paragraphs(required(parts, "word/document.xml")) : slideText(parts);
  if (text.length === 0) throw new Error("This Office file contains no readable text");
  return text;
}
