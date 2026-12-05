import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { isTextTurnAttachment } from "@maiaos/protocol";

import {
  attachmentText,
  type ConversationAttachment,
} from "../conversation/index.js";

import { sdkNull } from "./sdk-values.js";

/** A file as a content block: an image as base64, a page or drawing as its text under a header. */
const attachmentBlock = (attachment: ConversationAttachment) =>
  isTextTurnAttachment(attachment.mediaType)
    ? { text: attachmentText(attachment), type: "text" as const }
    : {
        source: {
          data: Buffer.from(attachment.content).toString("base64"),
          ["media_type"]: attachment.mediaType,
          type: "base64" as const,
        },
        type: "image" as const,
      };

/**
 * One top-level user turn in the SDK's streaming-input format. The text comes
 * first, then each file as its own block, so Claude reads them with it.
 */
const userMessage = (
  text: string,
  attachments: readonly ConversationAttachment[],
): SDKUserMessage => ({
  message: {
    content:
      attachments.length === 0
        ? text
        : [{ text, type: "text" }, ...attachments.map(attachmentBlock)],
    role: "user",
  },
  ["parent_tool_use_id"]: sdkNull,
  type: "user",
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
  ): void {
    const message = userMessage(text, attachments);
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
