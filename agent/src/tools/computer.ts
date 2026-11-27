export type CuaReply = { success: boolean; error?: string; image_data?: string; [key: string]: unknown };

export class Cua {
  readonly url: string;
  readonly timeoutMs: number;

  constructor(url: string, timeoutMs = 30_000) {
    this.url = url.replace(/\/$/, "");
    this.timeoutMs = timeoutMs;
  }

  async command(command: string, params: Record<string, unknown>, signal: AbortSignal): Promise<CuaReply> {
    const res = await fetch(`${this.url}/cmd`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command, params }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)]),
    });
    const text = await res.text();
    const events = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim());
    const last = events.at(-1);
    if (last === undefined) {
      return { success: false, error: `computer server returned ${res.status} without a result` };
    }
    return JSON.parse(last) as CuaReply;
  }
}
