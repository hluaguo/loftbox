import { serve } from "./acp.ts";
import { loadConfig } from "./config.ts";
import { killAll, runCli } from "./process.ts";

const usage = "usage: loft-claude [--cli arguments]";

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  const config = loadConfig(process.env);
  if (command === "--cli") {
    process.exitCode = await runCli(config.executable, args);
    return;
  }
  if (command !== undefined) {
    process.stderr.write(`${usage}\n`);
    process.exitCode = 2;
    return;
  }
  process.once("exit", killAll);
  process.once("SIGTERM", () => {
    killAll();
    process.kill(process.pid, "SIGTERM");
  });
  await serve({ config });
}

await main();
