import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, readdir, readFile, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";

export class EscapeError extends Error {}

export type Entry = { name: string; dir: boolean; size: number };

export async function readRuntimeFile(file: string): Promise<string> {
  return readFile(file, "utf8");
}

function within(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

export class Workspace {
  readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  async resolve(rel: string): Promise<string> {
    const target = path.resolve(this.root, rel);
    if (!within(this.root, target)) {
      throw new EscapeError(`${rel} is outside the workspace`);
    }
    const realRoot = await realpath(this.root);
    let probe = target;
    for (;;) {
      const real = await realpath(probe).catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") return undefined;
        throw err;
      });
      if (real !== undefined) {
        if (!within(realRoot, real)) {
          throw new EscapeError(`${rel} resolves outside the workspace`);
        }
        return target;
      }
      const parent = path.dirname(probe);
      if (parent === probe) throw new EscapeError(`${rel} has no existing ancestor`);
      probe = parent;
    }
  }

  private async openRead(rel: string, flags = 0) {
    const file = await this.resolve(rel);
    return open(file, constants.O_RDONLY | constants.O_NOFOLLOW | flags).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ELOOP") throw new EscapeError(`${rel} is a symbolic link`);
      throw err;
    });
  }

  async readPrefix(rel: string, buffer: Buffer): Promise<Buffer> {
    const handle = await this.openRead(rel);
    try {
      let used = 0;
      while (used < buffer.length) {
        const { bytesRead } = await handle.read(buffer, used, buffer.length - used);
        if (bytesRead === 0) break;
        used += bytesRead;
      }
      return buffer.subarray(0, used);
    } finally {
      await handle.close();
    }
  }

  async read(rel: string, maxBytes?: number): Promise<Buffer> {
    const handle = await this.openRead(rel, maxBytes === undefined ? 0 : constants.O_NONBLOCK);
    try {
      if (maxBytes === undefined) return await handle.readFile();
      const info = await handle.stat();
      if (!info.isFile() || info.size > maxBytes) throw new Error(`${rel} is not a regular file within the ${maxBytes} byte limit`);
      const chunks: Buffer[] = [];
      let size = 0;
      for (;;) {
        const chunk = Buffer.alloc(Math.min(64 * 1024, maxBytes - size + 1));
        const { bytesRead } = await handle.read(chunk);
        if (bytesRead === 0) break;
        size += bytesRead;
        if (size > maxBytes) throw new Error(`${rel} exceeds the ${maxBytes} byte limit`);
        chunks.push(chunk.subarray(0, bytesRead));
      }
      return Buffer.concat(chunks);
    } finally {
      await handle.close();
    }
  }

  async write(rel: string, data: string | Buffer, options: { overwrite?: boolean; signal?: AbortSignal } = {}): Promise<void> {
    const file = await this.resolve(rel);
    await mkdir(path.dirname(file), { recursive: true });
    await this.resolve(rel);
    const tmp = path.join(path.dirname(file), `.loft-agent-${randomUUID()}.tmp`);
    options.signal?.throwIfAborted();
    const handle = await open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o660);
    try {
      try {
        await handle.writeFile(data);
      } finally {
        await handle.close();
      }
      options.signal?.throwIfAborted();
      await this.resolve(rel);
      options.signal?.throwIfAborted();
      if (options.overwrite === false) await link(tmp, file);
      else await rename(tmp, file);
    } finally {
      await rm(tmp, { force: true });
    }
  }

  async remove(rel: string): Promise<void> {
    await rm(await this.resolve(rel), { recursive: true });
  }

  async list(rel: string): Promise<Entry[]> {
    const dir = await this.resolve(rel);
    const names = await readdir(dir);
    const out: Entry[] = [];
    for (const name of names.toSorted()) {
      const info = await lstat(path.join(dir, name));
      out.push({ name, dir: info.isDirectory(), size: info.size });
    }
    return out;
  }

  async walk(rel: string, visit: (file: string) => Promise<boolean>): Promise<void> {
    const queue = [rel];
    for (const next of queue) {
      const entries = await readdir(await this.resolve(next), { withFileTypes: true });
      entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      for (const entry of entries) {
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        const child = path.join(next, entry.name);
        if (entry.isDirectory()) {
          queue.push(child);
        } else if (!(await visit(child))) {
          return;
        }
      }
    }
  }
}
