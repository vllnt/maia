import type {
  SessionItem,
  SessionItemExtension,
  SessionItemStatus,
} from "@maiaos/protocol";
import { Schema } from "effect";

import {
  decodeWith,
  type fileChangeSchema,
  type mcpToolCallSchema,
  type RunStatus,
  type ThreadItem,
} from "./schema.js";

const contentText = (content: readonly unknown[]): string =>
  content
    .flatMap((part) => {
      const text = decodeWith(Schema.Struct({ text: Schema.String }))(part);
      return text === undefined ? [] : [text.text];
    })
    .join("\n");

const jsonText = (value: unknown): string | undefined =>
  value === undefined ? undefined : JSON.stringify(value);

/** A present, non-empty text, or nothing. */
const text = (value: null | string | undefined): string | undefined =>
  value === undefined || value === null || value.length === 0
    ? undefined
    : value;

const withOutput = (output: string | undefined) =>
  output === undefined ? {} : { output };

const withArguments = (value: string | undefined) =>
  value === undefined ? {} : { arguments: value };

const mcpOutput = (item: typeof mcpToolCallSchema.Type): string | undefined => {
  if (item.error !== undefined && item.error !== null)
    return item.error.message;
  if (item.result === undefined || item.result === null) return undefined;
  return contentText(item.result.content);
};

type ToolItem = Extract<
  ThreadItem,
  { readonly type: "dynamicToolCall" | "mcpToolCall" }
>;

const toolCallItem = (item: ToolItem): SessionItem =>
  item.type === "mcpToolCall"
    ? {
        ...withArguments(jsonText(item.arguments)),
        kind: "tool_call",
        name: `${item.server}.${item.tool}`,
        ...withOutput(text(mcpOutput(item))),
      }
    : {
        ...withArguments(jsonText(item.arguments)),
        kind: "tool_call",
        name: item.tool,
        ...withOutput(
          item.contentItems === undefined || item.contentItems === null
            ? undefined
            : text(contentText(item.contentItems)),
        ),
      };

const fileChangeItem = (item: typeof fileChangeSchema.Type): SessionItem => ({
  changes: item.changes.map((change) => {
    const diff = text(change.diff);
    return {
      change: change.kind.type,
      ...(diff === undefined ? {} : { diff }),
      path: change.path,
    };
  }),
  kind: "file_change",
});

/** Maps one Codex thread item onto the vocabulary; Maia keeps no raw reasoning. */
export const codexSessionItem = (item: ThreadItem): SessionItem => {
  switch (item.type) {
    case "agentMessage":
      return { kind: "message", role: "assistant", text: item.text };
    case "userMessage":
      return { kind: "message", role: "user", text: contentText(item.content) };
    case "reasoning":
      return { kind: "reasoning", text: item.summary.join("\n\n") };
    case "commandExecution":
      return {
        command: item.command,
        ...(typeof item.exitCode === "number" &&
        Number.isSafeInteger(item.exitCode)
          ? { exitCode: item.exitCode }
          : {}),
        kind: "command",
        ...withOutput(text(item.aggregatedOutput)),
      };
    case "fileChange":
      return fileChangeItem(item);
    case "dynamicToolCall":
    case "mcpToolCall":
      return toolCallItem(item);
  }
};

const completedStatus = (status: RunStatus): SessionItemStatus => {
  if (status === "inProgress") return "incomplete";
  return status;
};

export const itemStatus = (item: ThreadItem): SessionItemStatus =>
  "status" in item ? completedStatus(item.status) : "completed";

export const extension = (type: string): SessionItemExtension => ({
  data: { itemType: type },
  namespace: "codex",
});
