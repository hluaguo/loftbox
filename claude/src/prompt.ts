import type { ContentBlock } from "@agentclientprotocol/sdk";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

type UserBlock = Exclude<SDKUserMessage["message"]["content"], string>[number];

const imageTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;

function imageType(mime: string): (typeof imageTypes)[number] | undefined {
  return imageTypes.find((known) => known === mime);
}

export function userMessage(blocks: readonly ContentBlock[]): SDKUserMessage | undefined {
  const content: UserBlock[] = [];
  for (const block of blocks) {
    if (block.type === "text") {
      content.push({ type: "text", text: block.text });
    } else if (block.type === "image") {
      const media = imageType(block.mimeType);
      if (media !== undefined) content.push({ type: "image", source: { type: "base64", media_type: media, data: block.data } });
    } else if (block.type === "resource_link") {
      content.push({ type: "text", text: block.name ? `[@${block.name}](${block.uri})` : block.uri });
    } else if (block.type === "resource" && "text" in block.resource) {
      content.push({ type: "text", text: `<context ref="${block.resource.uri}">\n${block.resource.text}\n</context>` });
    }
  }
  if (content.length === 0) return undefined;
  return { type: "user", message: { role: "user", content }, parent_tool_use_id: null, origin: { kind: "human" } };
}

export class PromptQueue implements AsyncIterable<SDKUserMessage> {
  private readonly pending: SDKUserMessage[] = [];
  private wake: (() => void) | undefined;
  private closed = false;

  push(message: SDKUserMessage): void {
    this.pending.push(message);
    this.wake?.();
  }

  close(): void {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
    while (!this.closed) {
      const next = this.pending.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      const waiting = Promise.withResolvers<void>();
      this.wake = waiting.resolve;
      await waiting.promise;
    }
  }
}
