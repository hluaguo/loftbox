import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { appServerArgs, type Config } from "./config.ts";
import { errorText, number, object, text, type ObjectValue } from "./wire.ts";

const maxLine = 16 * 1024 * 1024;
const requestTimeout = 30_000;

type RequestId = string | number;
type Pending = { resolve: (value: ObjectValue) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };
type Handlers = {
  notification: (method: string, params: ObjectValue) => Promise<void>;
  request: (method: string, params: ObjectValue) => Promise<unknown>;
  close: (error: Error) => void;
};

export class NativeError extends Error {
  readonly code: number | undefined;

  constructor(value: ObjectValue) {
    super(text(value["message"]) || "Codex rejected the request.");
    this.code = number(value["code"]);
  }
}

export interface Rpc {
  call(method: string, params?: ObjectValue, timeout?: number): Promise<ObjectValue>;
  flush(): Promise<void>;
  close(): Promise<void>;
  readonly ready: Promise<void>;
  readonly closed: Promise<void>;
}

export class AppServer implements Rpc {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private readonly handlers: Handlers;
  private readonly ended = Promise.withResolvers<void>();
  private nextId = 0;
  private rest = "";
  private failure: Error | undefined;
  private notifications = Promise.resolve();
  readonly closed = this.ended.promise;
  readonly ready: Promise<void>;

  constructor(config: Config, handlers: Handlers) {
    this.handlers = handlers;
    this.child = spawn(config.executable, appServerArgs(config), { cwd: config.workspace, env: config.env, stdio: "pipe" });
    this.child.stderr.resume();
    this.child.stdout.setEncoding("utf8").on("data", (chunk: string) => this.receive(chunk));
    this.child.stdout.on("error", () => this.fail(new Error("Codex output closed.")));
    this.child.stdin.on("error", () => this.fail(new Error("Codex input closed.")));
    this.child.once("error", () => this.fail(new Error("Could not start Codex.")));
    this.child.once("exit", () => this.fail(new Error("Codex exited.")));
    this.ready = this.initialize();
    void this.ready.catch((error: unknown) => this.fail(new Error(`Codex initialization failed: ${errorText(error)}`)));
  }

  private async initialize(): Promise<void> {
    await this.call("initialize", {
      clientInfo: { name: "loftbox", title: "Loftbox", version: "1.0.0" },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    this.send({ method: "initialized" });
  }

  call(method: string, params?: ObjectValue, timeout = requestTimeout): Promise<ObjectValue> {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.nextId;
    const result = Promise.withResolvers<ObjectValue>();
    const timer = setTimeout(() => {
      this.pending.delete(id);
      result.reject(new Error(`Codex did not answer ${method}.`));
    }, timeout);
    this.pending.set(id, { ...result, timer });
    try {
      this.send({ id, method, ...(params === undefined ? {} : { params }) });
    } catch (error) {
      clearTimeout(timer);
      this.pending.delete(id);
      result.reject(error);
    }
    return result.promise;
  }

  private send(message: ObjectValue): void {
    if (this.failure) throw this.failure;
    this.child.stdin.write(JSON.stringify(message) + "\n");
  }

  private receive(chunk: string): void {
    if (this.failure) return;
    this.rest += chunk;
    let newline = this.rest.indexOf("\n");
    while (newline >= 0) {
      if (newline > maxLine) {
        this.fail(new Error("Codex sent an oversized message."));
        return;
      }
      const line = this.rest.slice(0, newline);
      this.rest = this.rest.slice(newline + 1);
      try {
        if (line.trim()) this.dispatch(object(JSON.parse(line)));
      } catch {
        this.fail(new Error("Codex sent an invalid message."));
        return;
      }
      newline = this.rest.indexOf("\n");
    }
    if (this.rest.length > maxLine) this.fail(new Error("Codex sent an oversized message."));
  }

  private dispatch(message: ObjectValue): void {
    const method = text(message["method"]);
    const id = message["id"];
    const params = object(message["params"]);
    if (method && (typeof id === "number" || typeof id === "string")) {
      void this.answer(id, method, params);
    } else if (method) {
      this.notifications = this.notifications.then(() => this.handlers.notification(method, params)).catch((error: unknown) => {
        this.fail(new Error(`Codex update failed: ${errorText(error)}`));
      });
    } else if (typeof id === "number") {
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      if (message["error"] !== undefined) pending.reject(new NativeError(object(message["error"])));
      else pending.resolve(object(message["result"]));
    }
  }

  private async answer(id: RequestId, method: string, params: ObjectValue): Promise<void> {
    try {
      await this.flush();
      const result = await this.handlers.request(method, params);
      if (!this.failure) this.send({ id, result });
    } catch {
      if (!this.failure) this.send({ id, error: { code: -32601, message: "Request not supported by Loftbox." } });
    }
  }

  flush(): Promise<void> {
    return this.notifications;
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.child.stdin.destroy();
    this.child.kill();
    this.handlers.close(error);
    this.ended.resolve();
  }

  async close(): Promise<void> {
    this.fail(new Error("Codex connection closed."));
    if (this.child.exitCode === null && this.child.signalCode === null && this.child.pid !== undefined) {
      const exited = new Promise<void>((resolve) => this.child.once("exit", () => resolve()));
      await Promise.race([exited, delay(2000, undefined, { ref: false })]);
      if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill("SIGKILL");
    }
  }
}
