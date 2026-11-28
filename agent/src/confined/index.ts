import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm } from "node:fs/promises";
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

  async read(rel: string): Promise<Buffer> {
    const file = await this.resolve(rel);
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ELOOP") throw new EscapeError(`${rel} is a symbolic link`);
      throw err;
    });
    try {
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  }

  async write(rel: string, data: string | Buffer): Promise<void> {
    const file = await this.resolve(rel);
    await mkdir(path.dirname(file), { recursive: true });
    await this.resolve(rel);
    const tmp = path.join(path.dirname(file), `.loft-agent-${path.basename(file)}.tmp`);
    const handle = await open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o660);
    try {
      await handle.writeFile(data);
    } finally {
      await handle.close();
    }
    await rename(tmp, file);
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
    while (queue.length > 0) {
      const next = queue.shift() ?? ".";
      for (const entry of await this.list(next)) {
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        const child = path.join(next, entry.name);
        if (entry.dir) {
          queue.push(child);
        } else if (!(await visit(child))) {
          return;
        }
      }
    }
  }
}
