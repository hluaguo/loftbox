import { readFile } from "node:fs/promises";

export async function readRuntimeFile(file: string): Promise<string> {
  return readFile(file, "utf8");
}
