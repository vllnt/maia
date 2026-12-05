import { createHash, type UUID } from "node:crypto";

import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

import type { ConversationAttachment } from "../conversation/index.js";

import { sdkNull } from "./sdk-values.js";

/**
 * The UUID a Maia turn's user message carries into the Claude transcript, so a
 * history read names the turn of that message: a version 8 UUID of the turn
 * ID's SHA-256, the same for the same turn on every Node.
 */
export const claudeTurnMessageId = (turnId: string): UUID => {
  const bytes = createHash("sha256").update(turnId).digest().subarray(0, 16);
  bytes.writeUInt8((bytes.readUInt8(6) & 0b0000_1111) | 0b1000_0000, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0b0011_1111) | 0b1000_0000, 8);
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

/**
 * One top-level user turn in the SDK's streaming-input format. The text comes
 * first, then each file as a base64 image block, so Claude reads them with it.
 * A turn's message carries `uuid`, which the transcript keeps; a steer's none.
 */
const userMessage = (
  text: string,
  attachments: readonly ConversationAttachment[],
  uuid: undefined | UUID,
): SDKUserMessage => ({
  message: {
    content:
      attachments.length === 0
        ? text
        : [
            { text, type: "text" },
            ...attachments.map(({ content, mediaType }) => ({
              source: {
                data: Buffer.from(content).toString("base64"),
                ["media_type"]: mediaType,
                type: "base64" as const,
              },
              type: "image" as const,
            })),
          ],
    role: "user",
  },
  ["parent_tool_use_id"]: sdkNull,
  type: "user",
  ...(uuid === undefined ? {} : { uuid }),
});

type Waiter = (message: IteratorResult<SDKUserMessage>) => void;

/** The streaming prompt a long-lived query reads one user turn at a time. */
export class PromptQueue implements AsyncIterable<SDKUserMessage> {
  #closed = false;
  readonly #pending: SDKUserMessage[] = [];
  #waiter: undefined | Waiter;

  close(): void {
    this.#closed = true;
    this.#waiter?.({ done: true, value: undefined });
    this.#waiter = undefined;
  }

  push(
    text: string,
    attachments: readonly ConversationAttachment[] = [],
    uuid?: UUID,
  ): void {
    const message = userMessage(text, attachments, uuid);
    if (this.#waiter === undefined) this.#pending.push(message);
    else {
      this.#waiter({ done: false, value: message });
      this.#waiter = undefined;
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const message = this.#pending.shift();
        if (message !== undefined)
          return Promise.resolve({ done: false, value: message });
        if (this.#closed)
          return Promise.resolve({ done: true, value: undefined });
        return new Promise((resolve) => {
          this.#waiter = resolve;
        });
      },
    };
  }
}
