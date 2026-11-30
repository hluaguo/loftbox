import { randomUUID } from "node:crypto";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { agent, ndJsonStream, PROTOCOL_VERSION, RequestError, type AgentApp, type AuthMethod, type McpServer } from "@agentclientprotocol/sdk";
import { getSessionMessages, listSessions, query, type SDKSessionInfo, type SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Config } from "./config.ts";
import { gatewayCatalog, type Catalog } from "./models.ts";
import type { QueryFunction } from "./runner.ts";
import { defaultTimings, Session, type Client, type Timings } from "./session.ts";
import { errorText } from "./timing.ts";

export type Transcripts = {
  list: (dir: string) => Promise<SDKSessionInfo[]>;
  messages: (id: string, dir: string) => Promise<SessionMessage[]>;
};

export type ServerOptions = {
  config: Config;
  query?: QueryFunction;
  transcripts?: Transcripts;
  timings?: Timings;
};

const diskTranscripts: Transcripts = {
  list: (dir) => listSessions({ dir }),
  messages: (id, dir) => getSessionMessages(id, { dir }),
};

const announceDelay = 100;
const sessionIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function signInMethods(): AuthMethod[] {
  return [
    {
      type: "terminal",
      id: "subscription-login",
      name: "Claude subscription",
      description: "Sign in with a Claude Pro, Max, Team or Enterprise account",
      args: ["--cli", "auth", "login", "--claudeai"],
    },
    {
      type: "terminal",
      id: "console-login",
      name: "Anthropic Console",
      description: "Sign in with an Anthropic Console account, billed by usage",
      args: ["--cli", "auth", "login", "--console"],
    },
  ];
}

export function createServer(opts: ServerOptions): { app: AgentApp; dispose: () => Promise<void> } {
  const { config } = opts;
  const transcripts = opts.transcripts ?? diskTranscripts;
  const sessions = new Map<string, Session>();
  let catalog: Catalog | undefined;

  const knownCatalog = async (): Promise<Catalog | undefined> => {
    if (config.gateway === undefined) return catalog;
    try {
      return await gatewayCatalog(config.gateway);
    } catch (err) {
      throw RequestError.internalError({}, errorText(err));
    }
  };

  const find = (id: string): Session => {
    const session = sessions.get(id);
    if (session === undefined) throw RequestError.resourceNotFound(`session ${id} not found`);
    return session;
  };

  const create = async (id: string, cwd: string, servers: readonly McpServer[], client: Client, resume: boolean): Promise<Session> =>
    new Session(
      {
        id,
        cwd: path.resolve(cwd || config.workspace),
        config,
        catalog: await knownCatalog(),
        servers,
        client,
        query: opts.query ?? query,
        timings: opts.timings ?? defaultTimings,
      },
      resume,
    );

  const app = agent({ name: "loft-claude" })
    .onRequest("initialize", async ({ params }) => ({
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { list: {} },
        promptCapabilities: { image: true, embeddedContext: true },
        mcpCapabilities: { http: true, sse: true },
      },
      agentInfo: { name: "loft-claude", title: "Claude Code", version: "1.0.0" },
      authMethods: config.gateway === undefined && params.clientCapabilities?.auth?.terminal === true ? signInMethods() : [],
    }))
    .onRequest("session/list", async ({ params }) => {
      const cwd = params.cwd ?? config.workspace;
      const listed = await transcripts.list(cwd);
      return {
        sessions: listed
          .filter((info) => path.resolve(info.cwd ?? cwd) === path.resolve(cwd))
          .map((info) => ({ sessionId: info.sessionId, cwd, title: info.summary, updatedAt: new Date(info.lastModified).toISOString() })),
      };
    })
    .onRequest("session/new", async ({ params, client }) => {
      const session = await create(randomUUID(), params.cwd, params.mcpServers ?? [], clientFor(client), false);
      try {
        await session.open();
      } catch (err) {
        await session.dispose();
        throw err;
      }
      catalog = session.models;
      sessions.set(session.id, session);
      setTimeout(() => session.announce(), announceDelay).unref();
      return { sessionId: session.id, configOptions: session.configOptions() };
    })
    .onRequest("session/load", async ({ params, client }) => {
      const { sessionId } = params;
      const cwd = path.resolve(params.cwd || config.workspace);
      const messages = sessionIdPattern.test(sessionId) ? await transcripts.messages(sessionId, cwd) : [];
      const live = sessions.get(sessionId);
      if (messages.length === 0) {
        if (live === undefined) throw RequestError.resourceNotFound(`session ${sessionId} not found`);
        return { configOptions: live.configOptions() };
      }
      const session = await create(sessionId, cwd, params.mcpServers ?? [], clientFor(client), true);
      sessions.set(sessionId, session);
      await live?.dispose();
      await session.replay(messages);
      try {
        await session.learnModels();
        catalog = session.models;
      } catch (err) {
        process.stderr.write(`model list: ${errorText(err)}\n`);
      }
      return { configOptions: session.configOptions() };
    })
    .onRequest("session/set_config_option", async ({ params }) => {
      const session = find(params.sessionId);
      if (typeof params.value !== "string") throw RequestError.invalidParams({}, "expected string config value");
      await session.setConfig(params.configId, params.value);
      return { configOptions: session.configOptions() };
    })
    .onRequest("session/prompt", async ({ params }) => ({ stopReason: await find(params.sessionId).prompt(params.prompt) }))
    .onNotification("session/cancel", async ({ params }) => {
      await sessions.get(params.sessionId)?.cancel();
    });

  return {
    app,
    dispose: async () => {
      await Promise.all([...sessions.values()].map((session) => session.dispose()));
      sessions.clear();
    },
  };
}

type Connection = {
  notify: (method: "session/update", params: { sessionId: string; update: Parameters<Client["update"]>[1] }) => Promise<void>;
  request: (method: "session/request_permission", params: Parameters<Client["requestPermission"]>[0]) => ReturnType<Client["requestPermission"]>;
};

function clientFor(connection: Connection): Client {
  return {
    update: (sessionId, update) => connection.notify("session/update", { sessionId, update }),
    requestPermission: (request) => connection.request("session/request_permission", request),
  };
}

export async function serve(opts: ServerOptions): Promise<void> {
  const { app, dispose } = createServer(opts);
  const connection = app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
  await connection.closed;
  await dispose();
}
