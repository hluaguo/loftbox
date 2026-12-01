import path from "node:path";
import { z } from "zod";
import type { Args, ToolContext, ToolOutcome, ToolSpec } from "../index.ts";
import { runFilter } from "../shell/index.ts";
import { maxOfficeFileBytes, maxOfficeInputBytes, readSheetSchema, slidesSchema, wordSchema, workbookSchema } from "./schema.ts";

type Output = { outPath: string; overwrite?: boolean };

function text(value: unknown): ToolOutcome {
  return { content: [{ type: "text", text: JSON.stringify(value) }], isError: false };
}

function validPath(target: string, extension: string): void {
  if (path.isAbsolute(target) || path.extname(target).toLowerCase() !== extension) throw new Error(`Use a workspace-relative path ending in ${extension}`);
}

function author<T extends Output>(name: string, description: string, extension: string, schema: z.ZodType<T>, build: (input: T, ctx: ToolContext) => Promise<Buffer>): ToolSpec {
  return {
    kind: "edit",
    tool: { name, description, parameters: z.toJSONSchema(schema, { io: "input" }) },
    needsApproval: () => true,
    run: async (args, ctx) => {
      if (Buffer.byteLength(JSON.stringify(args)) > maxOfficeInputBytes) throw new Error("Office tool input exceeds 2 MiB. Split the work into smaller documents.");
      const input = schema.parse(args);
      validPath(input.outPath, extension);
      await ctx.workspace.resolve(input.outPath);
      ctx.signal.throwIfAborted();
      const buffer = await build(input, ctx);
      if (buffer.length === 0 || buffer.length > maxOfficeFileBytes) throw new Error("Office file is empty or exceeds 32 MiB");
      try {
        await ctx.workspace.write(input.outPath, buffer, { overwrite: input.overwrite ?? false, signal: ctx.signal });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`${input.outPath} already exists. Choose another filename, or request overwrite explicitly.`, { cause: err });
        throw err;
      }
      return text({ path: input.outPath, format: extension.slice(1), bytes: buffer.length, message: "Saved to your workspace. Open or download the original editable file." });
    },
  };
}

function reader<T>(name: string, description: string, schema: z.ZodType<T>, run: (input: T, ctx: ToolContext) => Promise<ToolOutcome>): ToolSpec {
  return {
    kind: "read",
    tool: { name, description, parameters: z.toJSONSchema(schema, { io: "input" }) },
    needsApproval: () => false,
    run: (args: Args, ctx) => run(schema.parse(args), ctx),
  };
}

const pdfSchema = z.strictObject({
  path: z.string().min(1).max(4096).describe("Workspace-relative PDF path."),
  startPage: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).max(20).optional().describe("How many pages to inspect, default 5."),
});

export const officeTools: ToolSpec[] = [
  author("make_docx", "Create an editable Word document (.docx) from Markdown, with a named theme, semantic headings, lists, tables and optional cover. Use for reports, proposals and written deliverables people will revise.", ".docx", wordSchema, async (input) => {
    const { markdownToDocxBuffer } = await import("./markdown-docx.ts");
    return markdownToDocxBuffer(input.markdown, input);
  }),
  author("make_xlsx", "Create an editable Excel workbook (.xlsx) with multiple sheets, typed cells, cached formulas, readable column widths, frozen headers and filters. Use numbers as numbers; provide formula results.", ".xlsx", workbookSchema, async (input) => {
    const { workbookBuffer } = await import("./xlsx.ts");
    return workbookBuffer(input);
  }),
  author("make_pptx", "Create an editable widescreen PowerPoint (.pptx) using cover, section, content, comparison, metrics and image layouts. Use one takeaway per slide, concise bullets and optional speaker notes.", ".pptx", slidesSchema, async (input, ctx) => {
    const { slidesBuffer } = await import("./pptx.ts");
    return slidesBuffer(input, ctx);
  }),
  reader("read_sheet", "Read a workbook's sheet names, cell addresses, values and cached formula results from an Excel .xlsx file. Select a sheet and page through rows.", readSheetSchema, async (input, ctx) => {
    validPath(input.path, ".xlsx");
    const { readSpreadsheet } = await import("./read.ts");
    return text(await readSpreadsheet(await ctx.workspace.read(input.path, maxOfficeFileBytes), input, ctx.signal));
  }),
  reader("inspect_pdf", "Inspect a local PDF: page count and text for a bounded page range. Use after creating or receiving a PDF; scanned pages may have no extractable text.", pdfSchema, async (input, ctx) => {
    validPath(input.path, ".pdf");
    const data = await ctx.workspace.read(input.path, maxOfficeFileBytes);
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(60_000)]);
    const info = await runFilter("pdfinfo", ["-"], data, { maxBytes: 16 * 1024, signal });
    const pages = Number(/^Pages:\s+(\d+)/m.exec(info.output.toString("utf8"))?.[1]);
    if (info.exitCode !== 0 || !Number.isSafeInteger(pages) || pages < 1) throw new Error("PDF could not be opened");
    const first = input.startPage ?? 1;
    if (first > pages) throw new Error(`The PDF has only ${pages} pages`);
    const last = Math.min(pages, first + (input.limit ?? 5) - 1);
    const result = await runFilter("pdftotext", ["-q", "-layout", "-enc", "UTF-8", "-f", String(first), "-l", String(last), "-", "-"], data, { maxBytes: 128 * 1024, signal });
    if (!result.truncated && result.exitCode !== 0) throw new Error("PDF text could not be extracted");
    return text({ pages, firstPage: first, lastPage: last, text: result.output.toString("utf8"), truncated: result.truncated, ...(last < pages ? { nextPage: last + 1 } : {}) });
  }),
];
