import { spawn } from "node:child_process";

export type ShellResult = { exitCode: number | null; output: string; timedOut: boolean; truncated: boolean };

export type StdioProcess = {
  stdin: NodeJS.WritableStream;
  stdout: NodeJS.ReadableStream;
  exited: Promise<number | null>;
  close: () => void;
};

export function spawnStdio(
  command: string,
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
): StdioProcess {
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr.resume();
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code));
  });
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    exited,
    close: () => {
      if (!child.killed && child.exitCode === null) {
        child.kill("SIGTERM");
      }
    },
  };
}

export const outputCap = 64 * 1024;

export function runShell(command: string, opts: { cwd: string; timeoutMs: number; signal: AbortSignal }): Promise<ShellResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("bash", ["-c", command], {
      cwd: opts.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    let timedOut = false;
    const collect = (chunk: Buffer) => {
      if (size >= outputCap) {
        truncated = true;
        return;
      }
      const room = outputCap - size;
      chunks.push(chunk.subarray(0, room));
      size += Math.min(chunk.length, room);
      truncated ||= chunk.length > room;
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const kill = () => {
      if (child.pid !== undefined && child.exitCode === null) {
        process.kill(-child.pid, "SIGKILL");
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, opts.timeoutMs);
    opts.signal.addEventListener("abort", kill, { once: true });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      opts.signal.removeEventListener("abort", kill);
      resolve({ exitCode: code, output: Buffer.concat(chunks).toString("utf8"), timedOut, truncated });
    });
  });
}
