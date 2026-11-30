import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

type FixtureTurn = { text: string; cached?: number } | { call: string; args: Record<string, unknown>; cached?: number };

export const smokeFixtureTurns: readonly FixtureTurn[] = [
  { call: "smoke_result", args: {} },
  { text: "LOFTBOX_SMOKE_OK", cached: 16 },
  { call: "fs", args: { action: "write", path: "smoke.txt", content: "LOFTBOX_SMOKE_SESSION_OK" } },
  { text: "Created smoke.txt.", cached: 12 },
  { text: "LOFTBOX_SMOKE_SESSION_OK", cached: 20 },
];

export async function deepSeekFixture(turns: readonly FixtureTurn[]) {
  const requests: { authorization: string | undefined; url: string | undefined; body: Record<string, unknown> }[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
      requests.push({ authorization: req.headers.authorization, url: req.url, body });
      const turn = turns[requests.length - 1];
      if (turn === undefined) {
        res.writeHead(500);
        res.end("unexpected request");
        return;
      }
      const toolCall = "call" in turn;
      const delta = toolCall
        ? { role: "assistant", tool_calls: [{ index: 0, id: "call_" + turn.call, type: "function", function: { name: turn.call, arguments: JSON.stringify(turn.args) } }] }
        : { role: "assistant", content: turn.text };
      const chunk = { id: "completion", object: "chat.completion.chunk", created: 1, model: "deepseek-flash" };
      const usage = { prompt_tokens: 50, completion_tokens: 8, total_tokens: 58, prompt_tokens_details: { cached_tokens: turn.cached ?? 0 } };
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: toolCall ? "tool_calls" : "stop" }], usage })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return { requests, baseUrl: `http://127.0.0.1:${address.port}/v1`, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}
