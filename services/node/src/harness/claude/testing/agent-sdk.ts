import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

/** One synthetic Agent SDK conversation, shaped after the pinned SDK's types. */
export type ClaudeRecording = {
  readonly header: {
    readonly scenario: string;
    readonly sdkVersion: string;
    readonly synthetic: boolean;
  };
  readonly messages: readonly SDKMessage[];
};

/** Reads `testing/agent-sdk/<name>.jsonl`: a header line, then SDK messages. */
export const loadClaudeRecording = async (
  name: string,
): Promise<ClaudeRecording> => {
  const text = await readFile(
    fileURLToPath(new URL(`agent-sdk/${name}.jsonl`, import.meta.url)),
    "utf8",
  );
  const [header = "{}", ...lines] = text.trim().split("\n");
  return {
    header: JSON.parse(header) as ClaudeRecording["header"],
    messages: lines.map((line) => JSON.parse(line) as SDKMessage),
  };
};
