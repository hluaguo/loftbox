import PptxGenModule from "pptxgenjs";
import JSZip from "jszip";
import { imageSize } from "image-size";
import type { ToolContext } from "../index.ts";
import { bodyFontSize, DEFAULT_PPTX_LAYOUT, defineLoftPptxMasters, layoutSlots, PPTX_LAYOUT_IDS, type Pptx, type PptxBox } from "./pptx-masters.ts";
import { maxImageBytes, maxImagesBytes, type SlideInput, type SlidesInput } from "./schema.ts";
import { resolveDocsTheme, type DocsTheme } from "./themes.ts";

type Slide = ReturnType<Pptx["addSlide"]>;
const PptxGen = PptxGenModule as unknown as typeof PptxGenModule.default;

function rectangle(page: Slide, box: { x: number; y: number; w: number; h: number }, fill: string, line = fill): void {
  page.addShape("rect", { ...box, fill: { color: fill }, line: { color: line, width: 0.5 } });
}

function bullets(page: Slide, box: PptxBox, lines: string[], theme: DocsTheme): void {
  page.addText(lines.map((text) => ({ text, options: { bullet: true, breakLine: true } })), {
    ...box, fontSize: bodyFontSize(box.fontSize, lines.length), color: theme.body, margin: 0, fit: "shrink", valign: "top", paraSpaceAfter: 9,
  });
}

function comparison(page: Slide, box: PptxBox, columns: NonNullable<SlideInput["columns"]>, theme: DocsTheme): void {
  const gap = 0.36;
  const w = (box.w - gap) / 2;
  for (const [index, column] of columns.entries()) {
    const x = box.x + index * (w + gap);
    rectangle(page, { x, y: box.y, w, h: box.h }, theme.surface, theme.line);
    rectangle(page, { x, y: box.y, w, h: 0.08 }, theme.accent);
    const inner = { x: x + 0.34, w: w - 0.68 };
    page.addText(column.title, { ...inner, y: box.y + 0.34, h: 0.6, fontSize: 20, color: theme.title, bold: true, margin: 0, fit: "shrink" });
    if (column.bullets?.length) {
      bullets(page, { ...inner, y: box.y + 1.05, h: box.h - (column.body ? 2.2 : 1.4), fontSize: 16 }, column.bullets, theme);
    }
    if (column.body) {
      const y = column.bullets?.length ? box.y + box.h - 1.05 : box.y + 1.05;
      page.addText(column.body, { ...inner, y, h: box.y + box.h - y - 0.3, fontSize: 16, color: theme.body, margin: 0, fit: "shrink", valign: "top" });
    }
  }
}

function metrics(page: Slide, box: PptxBox, values: NonNullable<SlideInput["metrics"]>, theme: DocsTheme): void {
  const cols = values.length <= 3 ? values.length : 2;
  const rows = Math.ceil(values.length / cols);
  const gap = 0.3;
  const w = (box.w - gap * (cols - 1)) / cols;
  const h = (box.h - gap * (rows - 1)) / rows;
  for (const [index, value] of values.entries()) {
    const x = box.x + index % cols * (w + gap);
    const y = box.y + Math.floor(index / cols) * (h + gap);
    rectangle(page, { x, y, w, h }, theme.surface, theme.line);
    const inner = { x: x + 0.3, w: w - 0.6 };
    page.addText(String(value.value), { ...inner, y: y + 0.3, h: h * 0.34, fontSize: 32, color: theme.accent, bold: true, margin: 0, fit: "shrink" });
    page.addText(value.label, { ...inner, y: y + h * 0.45, h: h * 0.22, fontSize: 16, color: theme.title, bold: true, margin: 0, fit: "shrink" });
    if (value.detail) page.addText(value.detail, { ...inner, y: y + h * 0.7, h: h * 0.22, fontSize: 12, color: theme.muted, margin: 0, fit: "shrink", valign: "top" });
  }
}

function content(page: Slide, box: PptxBox, slide: SlideInput, theme: DocsTheme): void {
  const lines = slide.bullets ?? [];
  const hasBody = Boolean(slide.body?.trim());
  const bulletHeight = lines.length === 0 ? 0 : hasBody ? Math.min(box.h * 0.7, 0.42 * lines.length + 0.25) : box.h;
  if (lines.length > 0 && bulletHeight > 0) bullets(page, { ...box, h: bulletHeight }, lines, theme);
  if (hasBody && slide.body) {
    const y = box.y + (bulletHeight > 0 ? bulletHeight + 0.12 : 0);
    const h = Math.max(0.3, box.y + box.h - y);
    page.addText(slide.body, { ...box, y, h, fontSize: Math.max(12, box.fontSize - 2), color: theme.body, margin: 0, fit: "shrink", valign: "top" });
  }
}

type Picture = { data: string; bytes: number };

async function picture(ctx: ToolContext, target: string): Promise<Picture> {
  const bytes = await ctx.workspace.read(target, maxImageBytes);
  const info = imageSize(bytes);
  const mime = info.type === "jpg" ? "jpeg" : info.type;
  if ((mime !== "png" && mime !== "jpeg" && mime !== "gif") || !info.width || !info.height || info.width * info.height > 12_000_000) {
    throw new Error(`${target} must be a PNG, JPEG or GIF with no more than 12 million pixels`);
  }
  const complete = mime === "png" ? bytes.subarray(-8, -4).toString("ascii") === "IEND"
    : mime === "jpeg" ? bytes.subarray(-2).equals(Buffer.from([0xff, 0xd9])) : bytes.at(-1) === 0x3b;
  if (!complete) throw new Error(`${target} is incomplete or damaged`);
  return { data: `data:image/${mime};base64,${bytes.toString("base64")}`, bytes: bytes.length };
}

function validateSlide(slide: SlideInput): void {
  const layout = slide.layout ?? DEFAULT_PPTX_LAYOUT;
  if ((layout === "comparison") !== Boolean(slide.columns) || (layout === "metrics") !== Boolean(slide.metrics)) {
    throw new Error(`Slide "${slide.title}" needs the fields for its ${layout} layout`);
  }
  if (layout === "image" && !slide.imagePath) throw new Error("The image layout requires imagePath");
  if (slide.imagePath && layout !== "content" && layout !== "image") throw new Error("Images are supported in the content and image layouts");
  if ((layout === "comparison" || layout === "metrics") && (slide.bullets?.length || slide.body)) throw new Error("Place body content inside columns or metrics for this layout");
  if (layout === "image" && slide.bullets?.length) throw new Error("Use body for an image caption");
}

async function repairPackage(buffer: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer);
  const typesPart = zip.file("[Content_Types].xml");
  const presentationPart = zip.file("ppt/presentation.xml");
  if (!typesPart || !presentationPart) throw new Error("PowerPoint package is incomplete");
  const types = await typesPart.async("string");
  const fixedTypes = types.replace(/<Override\b[^>]*\bPartName="\/([^"]+)"[^>]*\/>/g, (entry, part: string) => zip.file(part) ? entry : "");
  const presentation = await presentationPart.async("string");
  const notes = /<p:notesMasterIdLst>[\s\S]*?<\/p:notesMasterIdLst>/.exec(presentation)?.[0];
  let fixedPresentation = presentation;
  if (notes && presentation.indexOf(notes) > presentation.indexOf("<p:sldIdLst")) {
    const withoutNotes = presentation.replace(notes, "");
    const end = "</p:sldMasterIdLst>";
    fixedPresentation = withoutNotes.replace(end, end + notes);
  }
  if (fixedTypes === types && fixedPresentation === presentation) return buffer;
  zip.file("[Content_Types].xml", fixedTypes);
  zip.file("ppt/presentation.xml", fixedPresentation);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

export async function slidesBuffer(input: SlidesInput, ctx: ToolContext): Promise<Buffer> {
  const theme = resolveDocsTheme(input.theme);
  const pptx = new PptxGen();
  pptx.layout = "LAYOUT_WIDE";
  pptx.author = "Loftbox";
  pptx.title = input.title ?? input.slides[0]?.title ?? "Presentation";
  defineLoftPptxMasters(pptx, { theme, footer: input.footer ?? true, footerLabel: pptx.title });

  const pictures = new Map<string, Picture>();
  let totalImages = 0;
  for (const slide of input.slides) {
    ctx.signal.throwIfAborted();
    validateSlide(slide);
    const layout = slide.layout ?? DEFAULT_PPTX_LAYOUT;
    let image: Picture | undefined;
    if (slide.imagePath) {
      image = pictures.get(slide.imagePath) ?? await picture(ctx, slide.imagePath);
      pictures.set(slide.imagePath, image);
      totalImages += image.bytes;
      if (totalImages > maxImagesBytes) throw new Error("Images exceed the 24 MiB presentation limit");
    }
    const page = pptx.addSlide({ masterName: PPTX_LAYOUT_IDS[layout] });
    page.background = { color: theme.background };
    const slots = layoutSlots(layout, { hasImage: image !== undefined, hasSubtitle: Boolean(slide.subtitle) });
    page.addText(slide.title, { ...slots.title, color: theme.title, bold: true, fit: "shrink", margin: 0, valign: "top" });
    if (slots.subtitle && slide.subtitle) page.addText(slide.subtitle, { ...slots.subtitle, color: theme.muted, fit: "shrink", margin: 0, valign: "top" });
    if (slots.accentLine) rectangle(page, slots.accentLine, theme.accent);
    if (layout === "comparison" && slide.columns) comparison(page, slots.body, slide.columns, theme);
    else if (layout === "metrics" && slide.metrics) metrics(page, slots.body, slide.metrics, theme);
    else content(page, slots.body, slide, theme);
    if (image && slots.image) {
      page.addImage({ data: image.data, ...slots.image, sizing: { type: layout === "image" ? "cover" : "contain", w: slots.image.w, h: slots.image.h }, altText: slide.title });
    }
    if (slide.notes) page.addNotes(slide.notes);
  }
  ctx.signal.throwIfAborted();
  const buffer = (await pptx.write({ outputType: "nodebuffer", compression: true })) as Buffer;
  return repairPackage(buffer);
}
