import ExcelJS from "exceljs";
import type { Cell, WorkbookInput } from "./schema.ts";
import { resolveDocsTheme, themeToArgb, type DocsTheme } from "./themes.ts";

const maxCells = 100_000;
const widthSampleRows = 200;

function formula(cell: Cell): cell is { formula: string; result: string | number | boolean } {
  return typeof cell === "object" && cell !== null;
}

function normalizedFormula(value: string): string {
  const clean = value.trim().replace(/^=/, "");
  if (clean === "" || /\[[^\]]+\][^!]*!|\|[^!]*!|\b(?:WEBSERVICE|RTD)\s*\(/i.test(clean)) {
    throw new Error("Use a local workbook formula, without external data connections.");
  }
  return clean;
}

function displayed(cell: Cell | undefined): string {
  return cell === null || cell === undefined ? "" : String(formula(cell) ? cell.result : cell);
}

function widthOf(text: string): number {
  let width = 0;
  for (const char of text) width += (char.codePointAt(0) ?? 0) >= 0x2e80 ? 2 : 1;
  return width;
}

function formatFor(header: string, values: readonly (Cell | undefined)[]): string | undefined {
  const nums = values.flatMap((cell) => {
    const value = cell !== undefined && formula(cell) ? cell.result : cell;
    return typeof value === "number" ? [value] : [];
  });
  if (nums.length === 0) return undefined;
  if (/[%％]|率|占比|比例|百分|percent|rate|ratio|share/i.test(header) && nums.every((v) => v >= 0 && v <= 1)) return "0.0%";
  return nums.every(Number.isInteger) ? "#,##0" : "#,##0.00";
}

function paint(row: ExcelJS.Row, columns: number, fill: string, color: string, bold = false): void {
  for (let column = 1; column <= columns; column++) {
    const cell = row.getCell(column);
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: themeToArgb(fill) } };
    cell.font = { name: "Calibri", color: { argb: themeToArgb(color) }, bold };
    cell.alignment = { vertical: "middle", wrapText: true };
  }
}

function formatSheet(ws: ExcelJS.Worksheet, input: WorkbookInput["sheets"][number], columns: number, theme: DocsTheme, zebra: boolean): void {
  if (input.header?.length) {
    const header = ws.addRow(input.header);
    paint(header, columns, theme.accent, theme.accentOn, true);
    header.height = 24;
    ws.views = [{ state: "frozen", ySplit: 1 }];
  }
  for (const [index, values] of input.rows.entries()) {
    const row = ws.addRow(values.map((cell) => formula(cell) ? { formula: normalizedFormula(cell.formula), result: cell.result } : cell));
    const filled = values.filter((cell) => cell !== null && cell !== "");
    const summary = index === input.rows.length - 1 && filled.length > 0 && filled.filter(formula).length * 2 > filled.length;
    paint(row, columns, summary ? theme.surface : zebra && index % 2 === 1 ? theme.zebra : theme.background, theme.body, summary);
    if (summary) row.eachCell({ includeEmpty: true }, (cell) => {
      cell.border = { top: { style: "thin", color: { argb: themeToArgb(theme.accent) } } };
    });
  }
  for (let index = 0; index < columns; index++) {
    const header = input.header?.[index] ?? "";
    const values = input.rows.map((row) => row[index]);
    const numFmt = formatFor(header, values);
    let width = widthOf(header);
    for (const cell of values.slice(0, widthSampleRows)) {
      const value = cell !== undefined && formula(cell) ? cell.result : cell;
      const shown = typeof value === "number" && numFmt
        ? numFmt.includes("%") ? `${(value * 100).toFixed(1)}%` : value.toLocaleString("en-US", { minimumFractionDigits: numFmt.includes(".00") ? 2 : 0, maximumFractionDigits: 2 })
        : displayed(cell);
      width = Math.max(width, widthOf(shown));
    }
    const column = ws.getColumn(index + 1);
    column.width = Math.min(60, Math.max(8, width + 2));
    if (numFmt) column.numFmt = numFmt;
  }
  if (input.header?.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: ws.rowCount, column: columns } };
}

export async function workbookBuffer(input: WorkbookInput): Promise<Buffer> {
  const sizes = input.sheets.map((sheet) => Math.max(sheet.header?.length ?? 0, ...sheet.rows.map((row) => row.length), 1));
  const count = input.sheets.reduce((sum, sheet, i) => sum + (sizes[i] ?? 1) * (sheet.rows.length + (sheet.header?.length ? 1 : 0)), 0);
  if (count > maxCells) throw new Error("The workbook exceeds 100,000 cells. Split it into smaller files.");
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Loftbox";
  const theme = resolveDocsTheme(input.theme);
  const names = new Set<string>();
  for (const [index, sheet] of input.sheets.entries()) {
    if (/[:\\/?*[\]]/.test(sheet.name) || sheet.name.startsWith("'") || sheet.name.endsWith("'") || sheet.name.trim() === "" || names.has(sheet.name.toLowerCase())) {
      throw new Error(`Invalid or duplicate worksheet name: ${sheet.name}`);
    }
    names.add(sheet.name.toLowerCase());
    formatSheet(workbook.addWorksheet(sheet.name), sheet, sizes[index] ?? 1, theme, input.zebra ?? true);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
