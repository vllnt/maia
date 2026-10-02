import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { Predicate, Schema } from "effect";

/** One synthetic Agent SDK conversation, shaped after the pinned SDK's types. */
export type ClaudeRecording = {
  readonly header: typeof headerSchema.Type;
  readonly messages: readonly SDKMessage[];
};

const headerSchema = Schema.Struct({
  scenario: Schema.String,
  sdkVersion: Schema.String,
  synthetic: Schema.Boolean,
});

/** The least an SDK message has: a string `type` and an object around it. */
const sdkMessageSchema = Schema.declare(
  (value: unknown): value is SDKMessage =>
    Predicate.isObject(value) && typeof Reflect.get(value, "type") === "string",
);

const decodeLine = <TValue>(schema: Schema.Codec<TValue>, line: string) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(schema))(line);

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
    header: decodeLine(headerSchema, header),
    messages: lines.map((line) => decodeLine(sdkMessageSchema, line)),
  };
};
