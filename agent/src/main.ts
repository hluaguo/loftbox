import path from "node:path";
import { parseArgs } from "node:util";

import { Agent } from "./agent.ts";
import { loadEnv } from "./config.ts";
import { Workspace } from "./confined/index.ts";
import { gatewayModels, loadModels } from "./models.ts";
import { serve } from "./server.ts";
import { Store } from "./store.ts";
import { Cua } from "./tools/computer.ts";

const usage = "usage: loft-agent serve --listen 127.0.0.1:3081";

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  if (command !== "serve") throw new Error(usage);
  const { values } = parseArgs({ args: rest, options: { listen: { type: "string", default: "127.0.0.1:3081" } } });
  const listen = values.listen;
  const sep = listen.lastIndexOf(":");
  const host = listen.slice(0, sep);
  const port = Number(listen.slice(sep + 1));
  if (host !== "127.0.0.1" || !Number.isInteger(port)) throw new Error(`--listen must be 127.0.0.1:<port>, got ${listen}`);
  const env = loadEnv(process.env);
  const modelList = await loadModels(env.modelsFile);
  const store = new Store(path.join(env.state, "agent.db"));
  const agent = new Agent({ store, models: gatewayModels(modelList, env.gatewayKey), modelList, workspace: new Workspace(env.workspace), cua: new Cua(env.cuaUrl) });
  const server = await serve({ agent, ui: env.ui }, host, port);
  process.stderr.write(`loft-agent serving on ${listen} with ${modelList.length} model(s)\n`);
  const stop = () => {
    for (const id of agent.runs.keys()) agent.cancel(id);
    server.close(() => {
      store.close();
      process.exitCode = 0;
    });
    server.closeAllConnections();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

main(process.argv.slice(2)).catch((err: unknown) => {
  process.stderr.write(`loft-agent: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
