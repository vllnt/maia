import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { SessionItem } from "@maiaos/protocol";
import { Predicate, Schema } from "effect";

export type AssistantMessage = Extract<SDKMessage, { type: "assistant" }>;

export type StreamEvent = Extract<
  SDKMessage,
  { type: "stream_event" }
>["event"];

export type ResultMessage = Extract<SDKMessage, { type: "result" }>;

export type UserMessage = Extract<SDKMessage, { type: "user" }>;

const decodeWith =
  <TValue>(schema: Schema.Codec<TValue>) =>
  (value: unknown): TValue | undefined => {
    const decoded = Schema.decodeUnknownOption(schema)(value);
    return decoded._tag === "Some" ? decoded.value : undefined;
  };

/** A string field of a tool's input, which Claude names in snake case. */
const stringField = (input: unknown, name: string): string | undefined => {
  const value = Predicate.isObject(input)
    ? Reflect.get(input, name)
    : undefined;
  return typeof value === "string" ? value : undefined;
};

const pathFields = new Map([
  ["Edit", "file_path"],
  ["NotebookEdit", "notebook_path"],
  ["Write", "file_path"],
]);

const hunkSchema = Schema.Struct({
  lines: Schema.Array(Schema.String),
  newLines: Schema.Number,
  newStart: Schema.Number,
  oldLines: Schema.Number,
  oldStart: Schema.Number,
});

/** The structured result of Edit (no `type`) and Write (`create` or `update`). */
const decodeFileOutput = decodeWith(
  Schema.Struct({
    content: Schema.optional(Schema.String),
    filePath: Schema.String,
    structuredPatch: Schema.Array(hunkSchema),
    type: Schema.optional(Schema.Literals(["create", "update"])),
  }),
);

const decodeTextPart = decodeWith(
  Schema.Struct({ text: Schema.String, type: Schema.Literal("text") }),
);

type FileOutput = NonNullable<ReturnType<typeof decodeFileOutput>>;

const unifiedDiff = (output: FileOutput): string | undefined => {
  if (output.structuredPatch.length === 0)
    return output.type === "create" ? output.content : undefined;
  return output.structuredPatch
    .map(
      (hunk) =>
        `@@ -${String(hunk.oldStart)},${String(hunk.oldLines)} +${String(hunk.newStart)},${String(hunk.newLines)} @@\n${hunk.lines.join("\n")}\n`,
    )
    .join("");
};

const fileChange = (path: string): SessionItem => ({
  changes: [{ change: "update", path }],
  kind: "file_change",
});

/** Bash is a command, the editors a file change, any other tool a call. */
export const toolItem = (name: string, input: unknown): SessionItem => {
  const command = name === "Bash" ? stringField(input, "command") : undefined;
  if (command !== undefined) return { command, kind: "command" };
  const pathField = pathFields.get(name);
  const path =
    pathField === undefined ? undefined : stringField(input, pathField);
  if (path !== undefined && path.length > 0) return fileChange(path);
  return {
    ...(input === undefined ? {} : { arguments: JSON.stringify(input) }),
    kind: "tool_call",
    name,
  };
};

/** The text a tool result shows the model, without images or documents. */
export const toolResultText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part) => {
      const text = decodeTextPart(part);
      return text === undefined ? [] : [text.text];
    })
    .join("\n");
};

/**
 * The vendor sandbox fails a whole command when it cannot cover a host
 * process's or thread's environment file as it starts, because the process
 * exited or its `/proc` entry is out of the sandbox's reach. bwrap says
 * `Can't create file at` or `Can't mkdir parents for`, then
 * `/proc/<pid>/environ` or `/proc/<pid>/task/<tid>/environ`.
 */
export const PROC_ENVIRON_RACE =
  /bwrap: Can't (?:create file at|mkdir parents for) \/proc\/\d+\/(?:task\/\d+\/)?environ/u;

/** How much of a failed result the race check reads. */
export const RACE_SCAN_CHARACTERS = 4096;

/**
 * What a coding Session's sandbox decision says when the race strikes:
 * Maia narrowed it and it still happened, or Maia withheld the mitigation
 * for the reason the launch recorded.
 */
export type SandboxRaceNote =
  | { readonly kind: "narrowed" }
  | { readonly kind: "withheld"; readonly reason: string };

const RACE_CAUSE =
  "The vendor sandbox failed a command because it could not cover a host process's environment file (/proc/<pid>/environ) as it started: the process exited or its /proc entry was out of reach.";

/** The Session's error text for the race: Maia's words plus the recorded reason, and no vendor output. */
export const sandboxRaceMessage = (note: SandboxRaceNote): string =>
  note.kind === "narrowed"
    ? `${RACE_CAUSE} Maia's mitigation narrows this race but cannot remove it: retry the command.`
    : `${RACE_CAUSE} Maia withheld its mitigation: ${note.reason}. Every command may fail this way; 'maia status' shows the host's side.`;

/**
 * Claude's Bash puts a failed command's status on the first line of its
 * result, as `Exit code N`. A plain number from 0 to 255 counts.
 */
const EXIT_CODE_LINE = /^Exit code (0|[1-9]\d{0,2})(?:\r?\n|$)/u;

const MAX_EXIT_CODE = 255;

export const failedExitCode = (output: string) => {
  const code = Number(EXIT_CODE_LINE.exec(output)?.[1] ?? Number.NaN);
  return code <= MAX_EXIT_CODE ? { exitCode: code } : {};
};

/** An editor's result: the real path and diff, when its structured output reads. */
const completedFileChange = (item: SessionItem, structured: unknown) => {
  const file = decodeFileOutput(structured);
  if (file === undefined) return item;
  const diff = unifiedDiff(file);
  return {
    changes: [
      {
        change: file.type === "create" ? "add" : "update",
        ...(diff === undefined || diff.length === 0 ? {} : { diff }),
        path: file.filePath,
      },
    ],
    kind: "file_change",
  } satisfies SessionItem;
};

export const completedToolItem = (
  item: SessionItem,
  result: {
    readonly failed: boolean;
    readonly output: string;
    readonly structured: unknown;
  },
): SessionItem => {
  const { failed, output, structured } = result;
  const withOutput = output.length === 0 ? {} : { output };
  if (item.kind === "command")
    return {
      ...item,
      ...withOutput,
      ...(failed ? failedExitCode(output) : {}),
    };
  if (item.kind === "tool_call") return { ...item, ...withOutput };
  return item.kind === "file_change"
    ? completedFileChange(item, structured)
    : item;
};
