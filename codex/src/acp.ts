import path from "node:path";
import { Readable, Writable } from "node:stream";
import { agent, ndJsonStream, PROTOCOL_VERSION, RequestError, type AgentApp, type AgentContext, type McpServer } from "@agentclientprotocol/sdk";
import { Accounts, accountCancelMethod, accountLogoutMethod, accountReadMethod, signInMethods } from "./accounts.ts";
import type { Config } from "./config.ts";
import { modelCatalog } from "./models.ts";
import { AppServer, type Rpc } from "./process.ts";
import { Session, threadConfig } from "./session.ts";
import { errorText, expiry, object, objects, requiredText, text, type ObjectValue } from "./wire.ts";

type Handlers = ConstructorParameters<typeof AppServer>[1];
type ServerOptions = {
  config: Config;
  open?: (config: Config, handlers: Handlers) => Rpc;
};

class Runtime {
  private readonly config: Config;
  readonly rpc: Rpc;
  readonly accounts: Accounts | undefined;
  private readonly sessions = new Map<string, Session>();
  private operations = 0;

  constructor(options: ServerOptions) {
    this.config = options.config;
    this.rpc = (options.open ?? ((config, handlers) => new AppServer(config, handlers)))(this.config, {
      notification: (method, params) => this.notification(method, params),
      request: (method, params) => this.request(method, params),
      close: (error) => this.closed(error),
    });
    if (!this.config.gateway) this.accounts = new Accounts(this.rpc);
  }

  private workspace(cwd?: string | null): string {
    if (cwd && path.resolve(cwd) !== this.config.workspace) throw RequestError.invalidParams({}, "Codex can only open this workspace.");
    return this.config.workspace;
  }

  private async sessionOperation<T>(run: () => Promise<T>): Promise<T> {
    if (this.accounts?.changing) throw RequestError.invalidParams({}, "Finish changing the Codex account first.");
    this.operations++;
    try {
      await this.rpc.ready;
      await this.accounts?.requireSignedIn();
      return await run();
    } finally {
      this.operations--;
    }
  }

  accountChange(): Accounts {
    if (!this.accounts) throw RequestError.invalidParams({}, "This agent uses the workspace gateway.");
    if (this.operations || [...this.sessions.values()].some((session) => session.busy)) {
      throw RequestError.invalidParams({}, "Stop or finish the active Codex tasks before changing accounts.");
    }
    return this.accounts;
  }

  find(id: string): Session {
    const session = this.sessions.get(id);
    if (!session) throw RequestError.resourceNotFound("Codex task is not loaded.");
    return session;
  }

  async list(cwd: string | null | undefined, cursor?: string | null) {
    const workspace = this.workspace(cwd);
    return this.sessionOperation(async () => {
      const response = await this.rpc.call("thread/list", {
        cwd: workspace, limit: 100, archived: false, sourceKinds: ["cli", "vscode", "exec", "appServer"],
        ...(cursor ? { cursor } : {}),
      });
      return {
        sessions: objects(response["data"]).flatMap((thread) => {
          const id = text(thread["id"]);
          if (!id || !path.isAbsolute(text(thread["cwd"])) || path.resolve(text(thread["cwd"])) !== workspace || thread["ephemeral"] === true || thread["parentThreadId"]) return [];
          return [{
            sessionId: id, cwd: workspace, title: text(thread["name"]) || text(thread["preview"]) || undefined,
            updatedAt: expiry(thread["updatedAt"]),
          }];
        }),
        nextCursor: text(response["nextCursor"]) || undefined,
      };
    });
  }

  async create(cwd: string, servers: McpServer[], client: AgentContext) {
    const workspace = this.workspace(cwd);
    return this.sessionOperation(async () => {
      const catalog = await modelCatalog(this.config, this.rpc);
      const result = await this.rpc.call("thread/start", {
        cwd: workspace, model: catalog.preferred, modelProvider: this.config.gateway ? "loftbox" : "openai",
        approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: "workspace-write",
        historyMode: "paginated", config: threadConfig(servers, this.config),
      });
      const id = requiredText(object(result["thread"])["id"], "a thread ID");
      const session = new Session({ id, rpc: this.rpc, config: this.config, catalog, client, model: text(result["model"]) || catalog.preferred, effort: text(result["reasoningEffort"]) });
      this.sessions.set(id, session);
      return { sessionId: id, configOptions: session.configOptions() };
    });
  }

  async load(id: string, cwd: string, servers: McpServer[], client: AgentContext) {
    const workspace = this.workspace(cwd);
    return this.sessionOperation(async () => {
      const metadata = object((await this.rpc.call("thread/read", { threadId: id, includeTurns: false }))["thread"]);
      if (metadata["id"] !== id || !path.isAbsolute(text(metadata["cwd"])) || path.resolve(text(metadata["cwd"])) !== workspace || metadata["parentThreadId"]) {
        throw RequestError.resourceNotFound("Codex task is not in this workspace.");
      }
      const catalog = await modelCatalog(this.config, this.rpc);
      const model = catalog.models.find((candidate) => candidate.id === metadata["model"])?.id ?? catalog.preferred;
      const live = this.sessions.get(id);
      if (live?.busy) throw RequestError.invalidParams({}, "Codex is already working on this task.");
      const result = await this.rpc.call("thread/resume", {
        threadId: id, cwd: workspace, model, modelProvider: this.config.gateway ? "loftbox" : "openai",
        approvalPolicy: "on-request", approvalsReviewer: "user",
        excludeTurns: true, config: threadConfig(servers, this.config),
      });
      const thread = object(result["thread"]);
      if (thread["id"] !== id) throw new Error("Codex resumed a different thread.");
      const mode = object(result["sandbox"])["type"] === "readOnly" ? "read-only" : "workspace-write";
      const session = live ?? new Session({ id, rpc: this.rpc, config: this.config, catalog, client, model: text(result["model"]) || model, mode, effort: text(result["reasoningEffort"]) });
      this.sessions.set(id, session);
      await session.replay(metadata);
      return { configOptions: session.configOptions() };
    });
  }

  async prompt(id: string, prompt: Parameters<Session["prompt"]>[0]) {
    if (this.accounts?.changing) throw RequestError.invalidParams({}, "Finish changing the Codex account first.");
    this.operations++;
    try {
      return { stopReason: await this.find(id).prompt(prompt, async () => {
        await this.rpc.ready;
        await this.accounts?.requireSignedIn();
      }) };
    } finally {
      this.operations--;
    }
  }

  async configure(id: string, configId: string, value: unknown) {
    return this.sessionOperation(async () => ({ configOptions: await this.find(id).setConfig(configId, value) }));
  }

  async logout() {
    const result = await this.accountChange().logout();
    if (result.state !== "signed-out") throw RequestError.internalError({}, "Codex could not confirm sign-out.");
    this.sessions.clear();
    return result;
  }

  cancel(id: string): Promise<void> | undefined {
    return this.sessions.get(id)?.cancel();
  }

  private async notification(method: string, params: ObjectValue): Promise<void> {
    if (method.startsWith("account/")) {
      await this.accounts?.notification(method, params);
      return;
    }
    await this.sessions.get(text(params["threadId"]))?.notification(method, params);
  }

  private async request(method: string, params: ObjectValue): Promise<unknown> {
    switch (method) {
      case "item/commandExecution/requestApproval":
      case "item/fileChange/requestApproval":
        return await this.sessions.get(text(params["threadId"]))?.approval(method, params) ?? { decision: "cancel" };
      case "item/permissions/requestApproval":
        return { permissions: {}, scope: "turn" };
      case "item/tool/requestUserInput":
        return { answers: {} };
      case "mcpServer/elicitation/request":
        return { action: "decline" };
      default:
        throw new Error("Unsupported Codex request.");
    }
  }

  private closed(error: Error): void {
    this.accounts?.closed();
    for (const session of this.sessions.values()) session.failed(error);
  }
}

function accountOnly(runtime: Runtime): Accounts {
  if (!runtime.accounts) throw RequestError.invalidParams({}, "This agent uses the workspace gateway.");
  return runtime.accounts;
}

export function createServer(options: ServerOptions): { app: AgentApp; rpc: Rpc } {
  const runtime = new Runtime(options);
  const app = agent({ name: "loft-codex" })
    .onRequest("initialize", ({ params, client }) => {
      runtime.accounts?.attach(client);
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: { name: "loft-codex", title: "Codex", version: "0.1.0" },
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { list: {} },
          promptCapabilities: { image: true, embeddedContext: true },
          ...(runtime.accounts ? { _meta: { loftboxAccount: true } } : {}),
        },
        authMethods: runtime.accounts && params.clientCapabilities?.elicitation?.url ? signInMethods() : [],
      };
    })
    .onRequest("authenticate", async ({ params, client }) => {
      await runtime.accountChange().authenticate(params.methodId, client);
      return {};
    })
    .onRequest(accountReadMethod, object, async ({ params }) => accountOnly(runtime).read(params["refresh"] === true))
    .onRequest(accountLogoutMethod, object, () => runtime.logout())
    .onRequest(accountCancelMethod, object, async () => {
      await accountOnly(runtime).cancelLogin();
      return {};
    })
    .onRequest("session/list", ({ params }) => runtime.list(params.cwd, params.cursor))
    .onRequest("session/new", ({ params, client }) => runtime.create(params.cwd, params.mcpServers ?? [], client))
    .onRequest("session/load", ({ params, client }) => runtime.load(params.sessionId, params.cwd, params.mcpServers ?? [], client))
    .onRequest("session/set_config_option", ({ params }) => runtime.configure(params.sessionId, params.configId, params.value))
    .onRequest("session/prompt", async ({ params }) => {
      try {
        return await runtime.prompt(params.sessionId, params.prompt);
      } catch (error) {
        if (error instanceof RequestError) throw error;
        const message = errorText(error);
        const key = options.config.env["LOFT_GATEWAY_KEY"];
        throw RequestError.internalError({}, key ? message.replaceAll(key, "[redacted]") : message);
      }
    })
    .onNotification("session/cancel", async ({ params }) => {
      await runtime.cancel(params.sessionId);
    });
  return { app, rpc: runtime.rpc };
}

export async function serve(config: Config): Promise<void> {
  const { app, rpc } = createServer({ config });
  const connection = app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
  await Promise.race([connection.closed, rpc.closed]);
  connection.close();
  await rpc.close();
}
