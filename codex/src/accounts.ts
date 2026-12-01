import { RequestError, type AgentContext, type AuthMethod } from "@agentclientprotocol/sdk";
import { setTimeout as delay } from "node:timers/promises";
import type { Rpc } from "./process.ts";
import { expiry, number, object, text, type ObjectValue } from "./wire.ts";

export const deviceMethod = "chat-gpt-device-code";
export const accountReadMethod = "_loftbox/account/read";
export const accountLogoutMethod = "_loftbox/account/logout";
export const accountCancelMethod = "_loftbox/account/cancelLogin";
export const accountUpdatedMethod = "_loftbox/account/updated";

export type UsageWindow = { id: string; usedPercent: number; windowMinutes?: number; resetsAt?: string };
export type AccountSnapshot = {
  state: "signed-in" | "signed-out" | "unknown";
  provider: "chatgpt";
  email?: string;
  plan?: string;
  workspace?: string;
  usage?: { checkedAt: string; windows: UsageWindow[]; unavailable?: boolean };
};

type Login = {
  id?: string;
  cancelled: boolean;
  done: ReturnType<typeof Promise.withResolvers<boolean>>;
  early: Map<string, boolean>;
};

const loginDeadline = 15 * 60 * 1000;

export function signInMethods(): AuthMethod[] {
  return [{ id: deviceMethod, name: "Continue with ChatGPT", description: "Connect your own ChatGPT plan in your browser." }];
}

export function usageWindows(result: ObjectValue): UsageWindow[] {
  const snapshot = object(object(result["rateLimitsByLimitId"])["codex"] ?? result["rateLimits"]);
  if (snapshot["limitId"] && snapshot["limitId"] !== "codex") return [];
  const windows: UsageWindow[] = [];
  for (const id of ["primary", "secondary"]) {
    const window = object(snapshot[id]);
    const used = number(window["usedPercent"]);
    if (used === undefined || used < 0 || used > 100) continue;
    const duration = number(window["windowDurationMins"]);
    windows.push({ id, usedPercent: used, windowMinutes: duration && duration > 0 ? duration : undefined, resetsAt: expiry(window["resetsAt"]) });
  }
  const individual = object(snapshot["individualLimit"]);
  const remaining = number(individual["remainingPercent"]);
  if (remaining !== undefined && remaining >= 0 && remaining <= 100) {
    windows.push({ id: "individual", usedPercent: 100 - remaining, resetsAt: expiry(individual["resetsAt"]) });
  }
  return windows;
}

export class Accounts {
  private readonly rpc: Rpc;
  private login: Login | undefined;
  private loggingOut = false;
  private revision = 0;
  private cached: AccountSnapshot = { state: "unknown", provider: "chatgpt" };
  private client: AgentContext | undefined;

  constructor(rpc: Rpc) {
    this.rpc = rpc;
  }

  get changing(): boolean {
    return this.login !== undefined || this.loggingOut;
  }

  attach(client: AgentContext): void {
    this.client = client;
  }

  private async account(refreshToken = false): Promise<ObjectValue> {
    await this.rpc.ready;
    return object((await this.rpc.call("account/read", { refreshToken }))["account"]);
  }

  async requireSignedIn(): Promise<void> {
    if (this.changing) throw RequestError.invalidParams({}, "Finish changing the Codex account first.");
    const account = await this.account();
    if (account["type"] !== "chatgpt") throw RequestError.authRequired();
  }

  async read(refreshToken = false): Promise<AccountSnapshot> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const revision = ++this.revision;
      const snapshot = await this.readSnapshot(refreshToken && attempt === 0);
      if (revision === this.revision) {
        this.cached = snapshot;
        return snapshot;
      }
      if (this.login || this.cached.state !== "unknown") return this.cached;
    }
    return this.cached;
  }

  private async readSnapshot(refreshToken: boolean): Promise<AccountSnapshot> {
    let account: ObjectValue;
    try {
      account = await this.account(refreshToken);
    } catch {
      return { state: "unknown", provider: "chatgpt" };
    }
    if (account["type"] !== "chatgpt") return { state: "signed-out", provider: "chatgpt" };
    const plan = text(account["planType"]);
    const snapshot: AccountSnapshot = {
      state: "signed-in", provider: "chatgpt",
      email: text(account["email"]) || undefined,
      plan: plan && plan !== "unknown" ? plan : undefined,
      workspace: text(account["workspaceName"]) || undefined,
    };
    try {
      const usage = await this.rpc.call("account/rateLimits/read", undefined, 5000);
      snapshot.usage = { checkedAt: new Date().toISOString(), windows: usageWindows(usage) };
    } catch {
      snapshot.usage = { checkedAt: new Date().toISOString(), windows: [], unavailable: true };
    }
    return snapshot;
  }

  async authenticate(method: string, client: AgentContext): Promise<void> {
    if (method !== deviceMethod || this.changing) throw RequestError.invalidParams({}, "Codex sign-in is not available right now.");
    const attempt: Login = { cancelled: false, done: Promise.withResolvers<boolean>(), early: new Map() };
    this.login = attempt;
    const controller = new AbortController();
    try {
      await this.rpc.ready;
      const login = await this.rpc.call("account/login/start", { type: "chatgptDeviceCode" });
      const id = text(login["loginId"]);
      const url = text(login["verificationUrl"]);
      const code = text(login["userCode"]);
      if (login["type"] !== "chatgptDeviceCode" || !id || !url || !code) throw new Error("Codex did not return a device authorization.");
      attempt.id = id;
      if (attempt.cancelled) throw new Error("Sign-in cancelled.");
      const early = attempt.early.get(id);
      if (early !== undefined) attempt.done.resolve(early);
      const elicitation = client.request("elicitation/create", {
        mode: "url", requestId: client.requestId ?? id, elicitationId: id, url, message: `Sign in to ChatGPT and enter this code: ${code}`,
      }, { cancellationSignal: controller.signal, stopWaitingOnCancel: true }).then((answer) => {
        const accepted = answer.action === "accept";
        if (!accepted) attempt.done.resolve(false);
        return accepted;
      }, () => {
        attempt.done.resolve(false);
        return false;
      });
      void elicitation;
      const success = await Promise.race([attempt.done.promise, delay(loginDeadline, false, { signal: controller.signal, ref: false })]);
      if (!success || attempt.cancelled || (await this.account())["type"] !== "chatgpt") throw new Error("Sign-in didn't finish.");
    } catch {
      if (attempt.id) {
        try {
          await this.rpc.call("account/login/cancel", { loginId: attempt.id }, 5000);
        } catch {
          process.stderr.write("Codex could not cancel the sign-in attempt.\n");
        }
      }
      throw RequestError.internalError({}, "Sign-in didn't finish. Start it again when you're ready.");
    } finally {
      controller.abort();
      this.login = undefined;
      this.invalidate();
      if (attempt.id) await client.notify("elicitation/complete", { elicitationId: attempt.id });
    }
  }

  async cancelLogin(): Promise<void> {
    const attempt = this.login;
    if (!attempt) return;
    attempt.cancelled = true;
    attempt.done.resolve(false);
  }

  async logout(): Promise<AccountSnapshot> {
    if (this.changing) throw RequestError.invalidParams({}, "Finish changing the Codex account first.");
    this.loggingOut = true;
    try {
      await this.rpc.ready;
      await this.rpc.call("account/logout");
      this.invalidate();
      return await this.read();
    } finally {
      this.loggingOut = false;
    }
  }

  private invalidate(): void {
    this.revision++;
    this.cached = { state: "unknown", provider: "chatgpt" };
  }

  async notification(method: string, params: ObjectValue): Promise<void> {
    if (method === "account/login/completed") {
      const attempt = this.login;
      const id = text(params["loginId"]);
      if (attempt && id) {
        const success = params["success"] === true;
        if (attempt.id === id) attempt.done.resolve(success);
        else if (!attempt.id) attempt.early.set(id, success);
      }
    } else if (method === "account/updated") {
      this.invalidate();
      if (!this.changing) await this.client?.notify(accountUpdatedMethod, {});
    } else if (method === "account/rateLimits/updated" && this.cached.state === "signed-in" && !this.changing) {
      const limits = object(params["rateLimits"]);
      if (limits["limitId"] && limits["limitId"] !== "codex") return;
      const updated = usageWindows({ rateLimits: limits });
      if (updated.length) {
        const windows = new Map((this.cached.usage?.windows ?? []).map((window) => [window.id, window]));
        for (const window of updated) {
          const previous = windows.get(window.id);
          windows.set(window.id, { ...previous, ...window, windowMinutes: window.windowMinutes ?? previous?.windowMinutes, resetsAt: window.resetsAt ?? previous?.resetsAt });
        }
        this.revision++;
        this.cached = { ...this.cached, usage: { checkedAt: new Date().toISOString(), windows: [...windows.values()] } };
        await this.client?.notify(accountUpdatedMethod, this.cached);
      }
    }
  }

  closed(): void {
    this.login?.done.resolve(false);
    this.invalidate();
  }
}
