import type { ToolOutcome } from "./index.ts";
import { isOfficeFile, readOffice } from "./office/read.ts";
import { runFilter } from "./shell/index.ts";

const maxImage = 4 * 1024 * 1024;
const pdfTimeoutMs = 60_000;
const sniffed = 8192;

const refuse = (t: string): ToolOutcome => ({ content: [{ type: "text", text: t }], isError: true });

function imageType(data: Buffer): string | undefined {
  const head = data.subarray(0, 12).toString("latin1");
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "image/webp";
  return undefined;
}

async function readPdf(target: string, data: Buffer, maxRead: number, signal: AbortSignal): Promise<ToolOutcome> {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(pdfTimeoutMs)]);
  const res = await runFilter("pdftotext", ["-q", "-layout", "-enc", "UTF-8", "-", "-"], data, { maxBytes: maxRead, signal: bounded });
  if (!res.truncated && res.exitCode !== 0) return refuse(`${target} could not be read as a PDF: it may be damaged or need a password`);
  const body = res.output.toString("utf8");
  if (body.trim() === "") {
    return refuse(`${target} is a PDF without text, such as a scan. Turn its pages into images with the shell, for example pdftoppm -r 100 -png, then read those images.`);
  }
  return { content: [{ type: "text", text: res.truncated ? `${body}\n[text truncated at ${maxRead} bytes; use pdftotext -f and -l in the shell for later pages]` : body }], isError: false };
}

export async function readFileContent(target: string, data: Buffer, maxRead: number, signal: AbortSignal): Promise<ToolOutcome> {
  const mimeType = imageType(data);
  if (mimeType !== undefined) {
    const encoded = data.toString("base64");
    if (encoded.length > maxImage) {
      return refuse(`${target} is a ${(data.length / (1024 * 1024)).toFixed(1)} MiB image, over the limit for reading one. Make a smaller copy with the shell and read that instead.`);
    }
    return {
      content: [
        { type: "text", text: `${target} (${mimeType}, ${data.length} bytes)` },
        { type: "image", data: encoded, mimeType },
      ],
      isError: false,
    };
  }
  if (data.subarray(0, 5).toString("latin1") === "%PDF-") return readPdf(target, data, maxRead, signal);
  if (isOfficeFile(target)) {
    try {
      const body = await readOffice(target, data, signal);
      const bytes = Buffer.from(body);
      return { content: [{ type: "text", text: bytes.length > maxRead ? `${bytes.subarray(0, maxRead).toString("utf8")}\n[Office text truncated; use read_sheet for spreadsheet pages.]` : body }], isError: false };
    } catch (err) {
      return refuse(`${target} could not be read as an Office document: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (data.subarray(0, sniffed).includes(0)) return refuse(`${target} is a binary file of ${data.length} bytes. Use the shell to inspect or convert it.`);
  const body = data.subarray(0, maxRead).toString("utf8");
  return { content: [{ type: "text", text: data.length > maxRead ? `${body}\n[truncated at ${maxRead} bytes of ${data.length}]` : body }], isError: false };
}
