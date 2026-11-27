import path from "node:path";
import { serveAcp } from "./acp.ts";
import { Agent } from "./agent.ts";
import { Workspace } from "./confined/index.ts";
import { loadEnv } from "./config.ts";
import { gatewayModels, loadModels } from "./models.ts";
import { Store } from "./store.ts";

const usage = "usage: loft-agent acp";

async function main(): Promise<void> {
  const [cmd] = process.argv.slice(2);
  if (cmd !== "acp") {
    process.stderr.write(`${usage}\n`);
    process.exitCode = 2;
    return;
  }
  const env = loadEnv(process.env);
  const modelList = await loadModels(env.modelsFile);
  const store = new Store(path.join(env.state, "agent.db"));
  const agent = new Agent({
    store,
    models: gatewayModels(modelList, env.gatewayKey),
    modelList,
    workspace: new Workspace(env.workspace),
    maxSteps: env.maxSteps,
  });
  await serveAcp({ agent, store, modelList, workspaceDir: env.workspace });
  store.close();
}

await main();
