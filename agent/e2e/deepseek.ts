import path from "node:path";
import { writeFile } from "node:fs/promises";

import type { ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";

import { gatewayModels, type GatewayModel } from "../src/models.ts";
import { SmokeFailure, smokeContext } from "./common.ts";
import { deepSeekAcpConversation } from "./deepseek-acp.ts";
import { messageUsage, smokeModel, smokeOptions, sumUsage } from "./deepseek-common.ts";

const resultMarker = "LOFTBOX_SMOKE_OK";
const tool = {
  name: "smoke_result",
  description: "Return the synthetic value to confirm the smoke test.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
};

export async function deepSeekConversation(list: GatewayModel[], key: string) {
  const model = smokeModel(list);
  const models = gatewayModels(list, key);
  const systemPrompt = "This is a synthetic integration test. Call the supplied function exactly once, then repeat its result in your final answer.";
  const user: UserMessage = { role: "user", content: "Call smoke_result to get the test value.", timestamp: Date.now() };
  const first = models.stream(model, { systemPrompt, messages: [user], tools: [tool] }, { ...smokeOptions(), toolChoice: "required" });
  for await (const event of first) {
    if (event.type === "error") throw new SmokeFailure("DeepSeek tool-call stream failed");
  }
  const callTurn = await first.result();
  const calls = callTurn.content.filter((b) => b.type === "toolCall");
  const call = calls[0];
  if (callTurn.stopReason !== "toolUse" || calls.length !== 1 || call?.name !== tool.name || call.id === "") {
    throw new SmokeFailure("expected one streamed smoke_result tool call");
  }
  const result: ToolResultMessage = {
    role: "toolResult",
    toolCallId: call.id,
    toolName: tool.name,
    content: [{ type: "text", text: resultMarker }],
    isError: false,
    timestamp: Date.now(),
  };
  const second = models.stream(model, { systemPrompt, messages: [user, callTurn, result], tools: [tool] }, { ...smokeOptions(), toolChoice: "none" });
  let text = "";
  for await (const event of second) {
    if (event.type === "error") throw new SmokeFailure("DeepSeek tool-result stream failed");
    if (event.type === "text_delta") text += event.delta;
  }
  const answer = await second.result();
  if (answer.stopReason !== "stop" || !text.includes(resultMarker)) {
    throw new SmokeFailure("expected a streamed final answer containing the synthetic tool result");
  }
  for (const message of [callTurn, answer]) {
    if (message.usage.totalTokens <= 0 || message.usage.output <= 0) {
      throw new SmokeFailure("DeepSeek did not report token usage to pi-ai");
    }
  }
  return sumUsage(messageUsage(callTurn), messageUsage(answer));
}

if (import.meta.main) {
  try {
    const { dir, key, models } = await smokeContext();
    const direct = await deepSeekConversation(models, key);
    process.stdout.write("DeepSeek: streamed tool call, synthetic tool result and final answer ok\n");
    const acp = await deepSeekAcpConversation(models, key, dir);
    process.stdout.write("DeepSeek ACP: permission, file write, usage, session reload and follow-up ok\n");
    await writeFile(path.join(dir, "usage.json"), JSON.stringify(sumUsage(direct, acp)), { mode: 0o600 });
  } catch (err) {
    process.stderr.write((err instanceof SmokeFailure ? err.message : "DeepSeek smoke client failed") + "\n");
    process.exitCode = 1;
  }
}
