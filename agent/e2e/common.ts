import path from "node:path";

import { readRuntimeFile } from "../src/confined/index.ts";
import { parseModels } from "../src/models.ts";

export class SmokeFailure extends Error {}

export function expectSmoke(condition: unknown, message: string): asserts condition {
  if (!condition) throw new SmokeFailure(message);
}

export async function smokeContext() {
  const dir = process.env["LOFT_E2E_DIR"];
  expectSmoke(dir, "LOFT_E2E_DIR is required");
  const key = (await readRuntimeFile(path.join(dir, "key.txt"))).trim();
  const models = parseModels(await readRuntimeFile(path.join(dir, "models.json")));
  expectSmoke(key && models.length > 0, "missing smoke gateway configuration");
  for (const model of models) {
    const endpoint = new URL(model.baseUrl);
    expectSmoke(endpoint.protocol === "http:" && endpoint.hostname === "127.0.0.1" && endpoint.port !== "", "smoke clients require a loopback gateway");
  }
  return { dir, key, models };
}
