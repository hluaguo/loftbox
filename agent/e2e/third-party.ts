import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { setTimeout as wait } from "node:timers/promises";

import { client, ndJsonStream, PROTOCOL_VERSION, type ClientContext, type InitializeResponse, type SessionNotification } from "@agentclientprotocol/sdk";

import { readRuntimeFile } from "../src/confined/index.ts";
import type { GatewayModel } from "../src/models.ts";
import { expectSmoke, smokeContext } from "./common.ts";

type Profile = {
  package: string;
  command: string[];
  label: string;
  env: Record<string, string>;
  userEnv: Record<string, string>;
};

type Gateway = { model: GatewayModel; key: string; modelsFile: string };

const specs = [
  { name: "claude", api: "anthropic-messages", authId: "subscription-login", terminal: true },
  { name: "codex", api: "openai-responses", authId: "chat-gpt-device-code", terminal: false },
] as const;

const initialize = {
  protocolVersion: PROTOCOL_VERSION,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, auth: { terminal: true }, elicitation: { url: {} } },
  clientInfo: { name: "loftdev-smoke", version: "1.0.0" },
};

const activeGroups = new Set<number>();
let stopping = false;

function stopGroup(pid: number) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }
}

function stopActiveAgents() {
  stopping = true;
  for (const pid of activeGroups) stopGroup(pid);
  process.exitCode = 1;
}

function deadline() {
  return { cancellationSignal: AbortSignal.timeout(45_000), stopWaitingOnCancel: true };
}

export function profileEnvironment(profile: Profile, root: string, workspace: string, gateway?: Gateway): NodeJS.ProcessEnv {
  const home = path.join(root, "home");
  const isolated: NodeJS.ProcessEnv = {
    HOME: home,
    CODEX_HOME: path.join(home, "codex"),
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_CACHE_HOME: path.join(home, "cache"),
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_STATE_HOME: path.join(home, "state"),
    TMPDIR: path.join(root, "tmp"),
    PATH: path.join(profile.package, "bin") + path.delimiter + (process.env["PATH"] ?? ""),
    LANG: "C.UTF-8",
    TERM: "dumb",
    NO_BROWSER: "1",
  };
  if (gateway === undefined) return { ...isolated, ...profile.userEnv };
  const { model, key, modelsFile } = gateway;
  const endpoint = new URL(model.baseUrl);
  expectSmoke(endpoint.protocol === "http:" && endpoint.hostname === "127.0.0.1" && endpoint.port !== "" && key !== "", "third-party smoke needs a loopback gateway and virtual key");
  const substitutions = {
    LOFT_GATEWAY_URL: endpoint.origin,
    LOFT_GATEWAY_KEY: key,
    LOFT_DEFAULT_MODEL: model.id,
  };
  const env = Object.fromEntries(Object.entries(profile.env).map(([name, template]) => [
    name,
    Object.entries(substitutions).reduce((value, [variable, replacement]) => value.replaceAll("${" + variable + "}", replacement), template),
  ]));
  return { ...isolated, ...substitutions, LOFT_MODELS_FILE: modelsFile, LOFT_WORKSPACE: workspace, ...env };
}

async function withAgent(
  profile: Profile,
  root: string,
  gateway: Gateway | undefined,
  run: (ctx: ClientContext, workspace: string, updates: SessionNotification[]) => Promise<void>,
) {
  const workspace = path.join(root, "workspace");
  const env = profileEnvironment(profile, root, workspace, gateway);
  await Promise.all([workspace, env.HOME, env.CODEX_HOME, env.TMPDIR].map((dir) => {
    expectSmoke(dir, "missing isolated agent directory");
    return mkdir(dir, { recursive: true, mode: 0o700 });
  }));
  expectSmoke(!stopping, "agent smoke was cancelled");
  const [command, ...args] = profile.command;
  expectSmoke(command && path.basename(command) === command, "invalid packaged ACP command");
  const proc = spawn(path.join(profile.package, "bin", command), args, { cwd: workspace, env, stdio: "pipe", detached: true });
  if (proc.pid !== undefined) activeGroups.add(proc.pid);
  const ended = new Promise<void>((resolve) => {
    proc.once("exit", () => resolve());
    proc.once("error", () => resolve());
  });
  let stderr = "";
  proc.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-4096);
  });
  let permissions = 0;
  const updates: SessionNotification[] = [];
  const conn = client({ name: "loftdev-smoke" })
    .onNotification("session/update", ({ params }) => { updates.push(params); })
    .onRequest("session/request_permission", async ({ params }) => {
      permissions++;
      const deny = params.options.find((option) => option.kind === "reject_once" || option.kind === "reject_always");
      return deny === undefined ? { outcome: { outcome: "cancelled" } } : { outcome: { outcome: "selected", optionId: deny.optionId } };
    })
    .connect(ndJsonStream(Writable.toWeb(proc.stdin), Readable.toWeb(proc.stdout)));
  try {
    await run(conn.agent, workspace, updates);
    expectSmoke(permissions === 0, "text-only agent unexpectedly requested permission");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const diagnostic = message + (stderr === "" ? "" : "\n" + stderr);
    const details = gateway === undefined ? diagnostic : diagnostic.replaceAll(gateway.key, "[redacted]");
    throw new Error(profile.label + ": " + details, { cause: err });
  } finally {
    proc.stdin.end();
    await Promise.race([ended, wait(2_000, undefined, { ref: false })]);
    conn.close();
    if (proc.pid !== undefined) {
      stopGroup(proc.pid);
      activeGroups.delete(proc.pid);
    }
    await ended;
  }
}

async function handshake(ctx: ClientContext) {
  const result = await ctx.request<InitializeResponse>("initialize", initialize, deadline());
  expectSmoke(result.protocolVersion === PROTOCOL_VERSION && result.agentInfo?.name, "ACP initialize did not return protocol v1 and agent identity");
  return result;
}

async function smokeAgents(profiles: Record<string, Profile>, models: GatewayModel[], key: string, dir: string) {
  for (const spec of specs) {
    const profile = profiles[spec.name];
    expectSmoke(profile, "missing packaged agent profile");
    await withAgent(profile, path.join(dir, spec.name + "-user"), undefined, async (ctx) => {
      const result = await handshake(ctx);
      expectSmoke(result.authMethods?.some((method) => method.id === spec.authId && (!spec.terminal || ("type" in method && method.type === "terminal"))),
        profile.label + ": expected user sign-in method was not advertised");
      if (spec.name === "codex") {
        const account = await ctx.request<{ state: string }>("_loftbox/account/read", {}, deadline());
        expectSmoke(account.state === "signed-out", "fresh Codex HOME must report signed out");
      }
    });
    process.stdout.write(profile.label + ": clean-home ACP initialize and user sign-in method ok\n");
    const model = models.find((entry) => entry.api === spec.api);
    expectSmoke(model, profile.label + ": missing compatible fixture model");
    const gatewayHome = path.join(dir, spec.name + "-gateway");
    const gateway = { model, key, modelsFile: path.join(dir, "models.json") };
    let nativeID = "";
    await withAgent(profile, gatewayHome, gateway, async (ctx, workspace, updates) => {
      await handshake(ctx);
      const created = await ctx.request("session/new", { cwd: workspace, mcpServers: [] }, deadline());
      expectSmoke(created.sessionId, "ACP session/new did not return an id");
      nativeID = created.sessionId;
      const response = await ctx.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "Reply briefly in plain text. Do not use any tools." }] }, deadline());
      const text = updates.map(({ update }) => update.sessionUpdate === "agent_message_chunk" && update.content.type === "text" ? update.content.text : "").join("");
      expectSmoke(response.stopReason === "end_turn" && text.includes("stub reply"),
        "ACP did not finish with the streamed fixture answer (stopReason=" + response.stopReason + ", text=" + text.slice(0, 500) + ")");
      expectSmoke(!updates.some(({ update }) => update.sessionUpdate === "tool_call"), "text-only fixture unexpectedly produced a tool call");
      if (spec.name === "codex") {
        await ctx.request("session/set_config_option", { sessionId: nativeID, configId: "mode", value: "read-only" }, deadline());
      }
    });
    process.stdout.write(profile.label + " (" + model.id + "): gateway-mode ACP session and streamed reply ok\n");
    if (spec.name === "codex") {
      await withAgent(profile, gatewayHome, gateway, async (ctx, workspace, updates) => {
        await handshake(ctx);
        const listed = await ctx.request("session/list", { cwd: workspace }, deadline());
        expectSmoke(listed.sessions.some((session) => session.sessionId === nativeID), "Codex native thread missing after restart");
        const loaded = await ctx.request("session/load", { sessionId: nativeID, cwd: workspace, mcpServers: [] }, deadline());
        const mode = loaded.configOptions?.find((option) => option.id === "mode");
        expectSmoke(mode?.type === "select" && mode.currentValue === "read-only", "Codex did not preserve the selected mode after restarting");
        const history = updates.map(({ update }) => update.sessionUpdate === "agent_message_chunk" && update.content.type === "text" ? update.content.text : "").join("");
        expectSmoke(history.includes("stub reply"), "Codex did not replay native history");
        const resumed = await ctx.request("session/prompt", { sessionId: nativeID, prompt: [{ type: "text", text: "Reply briefly in plain text again." }] }, deadline());
        expectSmoke(resumed.stopReason === "end_turn", "Codex did not resume the saved thread");
      });
      process.stdout.write("Codex: native thread list, replay and second prompt after restart ok\n");
    }
  }
}

if (import.meta.main) {
  process.once("SIGTERM", stopActiveAgents);
  process.once("SIGINT", stopActiveAgents);
  const manifest = process.argv[2];
  try {
    expectSmoke(manifest, "the packaged agent manifest is required");
    const profiles = JSON.parse(await readRuntimeFile(manifest)) as Record<string, Profile>;
    const { dir, key, models } = await smokeContext();
    await smokeAgents(profiles, models, key, dir);
  } catch (err) {
    process.stderr.write((err instanceof Error ? err.message : "third-party smoke failed") + "\n");
    process.exitCode = 1;
  }
}
