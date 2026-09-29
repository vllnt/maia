import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

import { sdkNull } from "./sdk-values.js";

/** One top-level user turn in the SDK's streaming-input format. */
const userMessage = (text: string): SDKUserMessage => ({
  message: { content: text, role: "user" },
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

  push(text: string): void {
    const message = userMessage(text);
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
