import { z } from "zod";
import { DOCS_THEME_NAMES } from "./themes.ts";

export const maxOfficeFileBytes = 32 * 1024 * 1024;
export const maxOfficeInputBytes = 2 * 1024 * 1024;
export const maxImageBytes = 12 * 1024 * 1024;
export const maxImagesBytes = 24 * 1024 * 1024;

const output = {
  outPath: z.string().min(1).max(4096).describe("Relative destination path in the workspace, including the requested extension."),
  overwrite: z.boolean().optional().describe("Replace an existing file only when explicitly true. Defaults to false."),
  theme: z.enum(DOCS_THEME_NAMES).optional().describe("Document colors: light (default), dark or navy."),
};

export const wordSchema = z.strictObject({
  ...output,
  markdown: z.string().min(1).max(1024 * 1024).describe("Markdown body: headings, paragraphs, emphasis, lists, tables, quotations, code and links."),
  title: z.string().max(500).optional(),
  subtitle: z.string().max(1000).optional(),
  cover: z.boolean().optional().describe("Use a separate cover when a title is given (default true)."),
});

const cellText = z.string().max(32767);
export const formulaSchema = z.strictObject({
  formula: z.string().min(1).max(8192).describe("An Excel formula, without a leading equals sign. Use local workbook references."),
  result: z.union([z.number(), z.boolean(), cellText]).describe("Required cached result, so the value is visible before recalculation."),
});
const cellSchema = z.union([z.number(), z.boolean(), cellText, z.null(), formulaSchema]);
export const sheetSchema = z.strictObject({
  name: z.string().min(1).max(31),
  header: z.array(cellText).max(128).optional(),
  rows: z.array(z.array(cellSchema).max(128)).max(5000),
});
export const workbookSchema = z.strictObject({
  ...output,
  sheets: z.array(sheetSchema).min(1).max(32),
  zebra: z.boolean().optional().describe("Alternate row shading (default true)."),
});

const title = z.string().min(1).max(200);
const body = z.string().max(4000);
const bullets = z.array(z.string().min(1).max(500)).max(12);
const columnSchema = z.strictObject({
  title,
  bullets: bullets.optional(),
  body: body.optional(),
});
const metricSchema = z.strictObject({
  value: z.union([z.number(), z.string().min(1).max(100)]),
  label: title,
  detail: z.string().max(300).optional(),
});
export const slideSchema = z.strictObject({
  title: title.describe("One takeaway per slide."),
  layout: z.enum(["cover", "section", "content", "comparison", "metrics", "image"]).optional().describe("Defaults to content. comparison requires two columns; metrics requires 2–4 metrics; image requires imagePath."),
  subtitle: z.string().max(300).optional(),
  bullets: bullets.optional(),
  body: body.optional(),
  columns: z.array(columnSchema).length(2).optional(),
  metrics: z.array(metricSchema).min(2).max(4).optional(),
  imagePath: z.string().min(1).max(4096).optional().describe("Workspace PNG, JPEG or GIF. Only content and image layouts."),
  notes: z.string().max(8000).optional(),
});
export const slidesSchema = z.strictObject({
  ...output,
  title: z.string().max(200).optional(),
  footer: z.boolean().optional().describe("Page numbers and footer label (default true)."),
  slides: z.array(slideSchema).min(1).max(100),
});

export const readSheetSchema = z.strictObject({
  path: z.string().min(1).max(4096).describe("Workspace .xlsx file."),
  sheet: z.string().min(1).max(256).optional().describe("Exact sheet name. If omitted, read the first sheet and list all sheet names."),
  startRow: z.number().int().min(1).max(1048576).optional().describe("One-based starting row, default 1."),
  limit: z.number().int().min(1).max(200).optional().describe("Maximum rows to return, default 50."),
});

export type WordInput = z.infer<typeof wordSchema>;
export type Formula = z.infer<typeof formulaSchema>;
export type Cell = z.infer<typeof cellSchema>;
export type WorkbookInput = z.infer<typeof workbookSchema>;
export type SlideInput = z.infer<typeof slideSchema>;
export type SlidesInput = z.infer<typeof slidesSchema>;
export type ReadSheetInput = z.infer<typeof readSheetSchema>;
