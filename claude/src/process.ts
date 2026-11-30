import { spawn, type ChildProcess } from "node:child_process";
import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";

const stderrTail = 2048;

const groups = new Set<number>();

function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }
}

export function killAll(): void {
  for (const pid of groups) killGroup(pid);
}

export type ClaudeProcess = {
  spawn: (options: SpawnOptions) => SpawnedProcess;
  stderr: () => string;
  exited: () => Promise<void>;
};

export function claudeProcess(): ClaudeProcess {
  let tail = "";
  let exited = Promise.resolve();
  return {
    spawn(options) {
      const child = spawn(options.command, options.args, {
        cwd: options.cwd,
        env: options.env,
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
      });
      const { pid } = child;
      if (pid !== undefined) groups.add(pid);
      child.stderr.on("data", (chunk: Buffer) => {
        tail = (tail + chunk.toString("utf8")).slice(-stderrTail);
      });
      const kill = () => {
        if (pid !== undefined) killGroup(pid);
      };
      exited = new Promise((resolve) => {
        child.once("error", () => resolve());
        child.once("exit", () => {
          options.signal.removeEventListener("abort", kill);
          if (pid !== undefined) {
            killGroup(pid);
            groups.delete(pid);
          }
          resolve();
        });
      });
      if (options.signal.aborted) kill();
      else options.signal.addEventListener("abort", kill, { once: true });
      return child;
    },
    stderr: () => tail.trim(),
    exited: () => exited,
  };
}

export async function runCli(executable: string, args: string[]): Promise<number> {
  const child: ChildProcess = spawn(executable, args, { stdio: "inherit" });
  const forward = (signal: NodeJS.Signals) => child.kill(signal);
  process.on("SIGTERM", forward);
  process.on("SIGINT", forward);
  process.on("SIGHUP", forward);
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
}
