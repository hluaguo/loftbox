import { readFile } from "node:fs/promises";

export function readModelsFile(path: string): Promise<string> {
  return readFile(path, "utf8");
}
