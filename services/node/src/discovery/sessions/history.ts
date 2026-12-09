import {
  MAX_HISTORY_MESSAGE_IMAGES,
  MAX_HISTORY_TEXT_CHARACTERS,
  MAX_TURN_ATTACHMENTS,
  type SessionHistoryMessage,
} from "@maiaos/protocol";

import { attachmentTextReference } from "../../attachment-text/index.js";
import { parseHandoff } from "../../session/handoff/index.js";

/**
 * Maps native transcript entries to the history the caller sees: user and
 * assistant text, each tool call as its name with a short argument, and
 * where the executor compacted the conversation.
 * This module keeps nothing: no storage, no logs, no telemetry.
 */
const TOOL_SUMMARY_CHARACTERS = 200;

type Entry = Omit<SessionHistoryMessage, "index" | "text" | "truncated"> & {
  readonly text: string;
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stringField = (value: unknown, key: string): string | undefined => {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return typeof field === "string" ? field : undefined;
};

const summary = (value: string | undefined): string =>
  (value ?? "").slice(0, TOOL_SUMMARY_CHARACTERS);

/** Bounds the text and marks a cut one. */
const finish = (
  index: number,
  entry: Entry | undefined,
): SessionHistoryMessage | undefined => {
  if (entry === undefined) return undefined;
  const truncated = entry.text.length > MAX_HISTORY_TEXT_CHARACTERS;
  return {
    ...(entry.files === undefined ? {} : { files: entry.files }),
    ...(entry.handoffFrom === undefined
      ? {}
      : { handoffFrom: entry.handoffFrom }),
    ...(entry.images === undefined || entry.images === 0
      ? {}
      : { images: Math.min(entry.images, MAX_HISTORY_MESSAGE_IMAGES) }),
    index,
    role: entry.role,
    text: truncated
      ? entry.text.slice(0, MAX_HISTORY_TEXT_CHARACTERS)
      : entry.text,
    ...(entry.toolName === undefined
      ? {}
      : { toolName: entry.toolName.slice(0, 128) }),
    ...(entry.toolOutcome === undefined
      ? {}
      : { toolOutcome: entry.toolOutcome }),
    truncated,
  };
};

const textEntry = (
  role: "assistant" | "user",
  text: string,
): Entry | undefined => (text.length === 0 ? undefined : { role, text });

/** A tool call's most telling argument, such as the command or the file. */
const toolArgument = (input: unknown): string =>
  summary(
    ["command", "file_path", "path", "pattern", "url", "query"]
      .map((key) => stringField(input, key))
      .find((field) => field !== undefined),
  );

const claudeBlocks = (content: unknown): readonly unknown[] => {
  if (typeof content === "string") return [{ text: content, type: "text" }];
  return Array.isArray(content) ? content : [];
};

const blockText = (blocks: readonly unknown[]): string =>
  blocks
    .filter((block) => stringField(block, "type") === "text")
    .map((block) => stringField(block, "text") ?? "")
    .join("\n")
    .trim();

const toolName = (block: unknown): string =>
  stringField(block, "name") ?? "tool";

/** How each Claude tool call ended, by its `tool_use` id, from the `tool_result` blocks of `entries`. */
export type ClaudeToolOutcomes = ReadonlyMap<
  string,
  NonNullable<Entry["toolOutcome"]>
>;

/**
 * How the tool calls of `entries` ended: a `tool_result` names its call and
 * marks a failure with `is_error`. A call whose result is not among them
 * has no outcome.
 */
export const claudeToolOutcomes = (
  entries: readonly { readonly message: unknown }[],
): ClaudeToolOutcomes =>
  new Map(
    entries
      .flatMap((entry) =>
        isRecord(entry.message) ? claudeBlocks(entry.message.content) : [],
      )
      .filter((block) => stringField(block, "type") === "tool_result")
      .flatMap((block) => {
        const id = stringField(block, "tool_use_id");
        if (id === undefined || !isRecord(block)) return [];
        return [
          [id, block.is_error === true ? "failed" : "succeeded"] as const,
        ];
      }),
  );

/** The outcome of an entry's one tool call; none for two or more calls, which one message stands for. */
const singleOutcome = (
  tools: readonly unknown[],
  outcomes: ClaudeToolOutcomes,
): Pick<Entry, "toolOutcome"> => {
  const id = tools.length === 1 ? stringField(tools[0], "id") : undefined;
  const outcome = id === undefined ? undefined : outcomes.get(id);
  return outcome === undefined ? {} : { toolOutcome: outcome };
};

const claudeAssistant = (
  blocks: readonly unknown[],
  outcomes: ClaudeToolOutcomes,
): Entry | undefined => {
  const text = blockText(blocks);
  const tools = blocks.filter(
    (block) => stringField(block, "type") === "tool_use",
  );
  const names = tools.map(toolName);
  if (text.length > 0)
    return textEntry(
      "assistant",
      names.length === 0 ? text : `${text}\n[tool calls: ${names.join(", ")}]`,
    );
  const first = tools[0];
  if (first === undefined) return undefined;
  return {
    role: "tool",
    text: tools
      .map(
        (tool) =>
          `${toolName(tool)} ${toolArgument(isRecord(tool) ? tool.input : undefined)}`,
      )
      .join("\n")
      .trim(),
    toolName: toolName(first),
    ...singleOutcome(tools, outcomes),
  };
};

/** The tags of Claude Code's record of a command the person ran, such as `/compact`. */
const COMMAND_TAG =
  /<(command-name|command-message|command-args)>([\s\S]*?)<\/\1>/gu;

/** Claude Code's record of what such a command printed. */
const COMMAND_OUTPUT =
  /^<local-command-(stdout|stderr)>([\s\S]*)<\/local-command-\1>$/u;

/** A record tag inside a tag's value: the text is not one plain record. */
const NESTED_TAG = /<\/?(command-|local-command-)/u;

/**
 * The command line a Claude Code command record stands for, such as
 * `/compact keep the test plan`; none for text that holds anything besides
 * the record's tags, one tag twice, or a tag inside another.
 */
const commandLine = (text: string): string | undefined => {
  if (text.replaceAll(COMMAND_TAG, "").trim() !== "") return undefined;
  const found = Array.from(
    text.matchAll(COMMAND_TAG),
    ([, tag = "", value = ""]) => [tag, value.trim()] as const,
  );
  const tags = new Map(found);
  if (
    tags.size !== found.length ||
    found.some(([, value]) => NESTED_TAG.test(value))
  )
    return undefined;
  const name = tags.get("command-name");
  if (name === undefined || name === "") return undefined;
  const line = name.startsWith("/") ? name : `/${name}`;
  const instructions = tags.get("command-args") ?? "";
  return instructions === "" ? line : `${line} ${instructions}`;
};

/**
 * What a command printed, as the output of a `command` tool: never as the
 * agent's words, since a person's message can hold the same tags.
 */
const commandOutput = (printed: string): Entry | undefined => {
  const output = printed.trim();
  return output === ""
    ? undefined
    : { role: "tool", text: output, toolName: "command" };
};

/**
 * A Claude user entry: the person's text, a command they ran as its
 * command line, or what the command printed.
 */
const claudeUser = (
  blocks: readonly unknown[],
  handoffFrom?: string,
): Entry | undefined => {
  const printed = COMMAND_OUTPUT.exec(blockText(blocks))?.[2];
  return printed === undefined || NESTED_TAG.test(printed)
    ? userEntry(blocks, (text) => commandLine(text) ?? text, handoffFrom)
    : commandOutput(printed);
};

/**
 * One Claude Agent SDK `SessionMessage`: user text, assistant text, or the
 * tool calls an assistant turn made. A compaction's summary marks the
 * compaction, and a command the person ran shows as its command line and
 * what it printed. Tool results and system entries stay out. `handoffFrom`
 * names the source of the handoff the entry may carry, from the Node's record;
 * `outcomes` how its tool calls ended (`claudeToolOutcomes`).
 */
export const claudeHistoryMessage = (
  index: number,
  entry: {
    /** Set on the summary Claude Code writes when it compacts; the SDK's type leaves it out. */
    readonly isCompactSummary?: unknown;
    readonly message: unknown;
    readonly type: string;
  },
  {
    handoffFrom,
    outcomes = new Map(),
  }: {
    readonly handoffFrom?: string;
    readonly outcomes?: ClaudeToolOutcomes;
  } = {},
): SessionHistoryMessage | undefined => {
  if (!isRecord(entry.message)) return undefined;
  const blocks = claudeBlocks(entry.message.content);
  if (entry.isCompactSummary === true)
    return finish(index, { role: "compaction", text: blockText(blocks) });
  if (entry.type === "user")
    return finish(index, claudeUser(blocks, handoffFrom));
  return entry.type === "assistant"
    ? finish(index, claudeAssistant(blocks, outcomes))
    : undefined;
};

/** The image parts of a message: Claude's `image` blocks, Codex's `image` and `localImage` inputs. */
const IMAGE_PARTS: ReadonlySet<string> = new Set(["image", "localImage"]);

const imagesOf = (parts: unknown): number =>
  Array.isArray(parts)
    ? parts.filter((part) => IMAGE_PARTS.has(stringField(part, "type") ?? ""))
        .length
    : 0;

/**
 * A message's text without the context handoff it carried, and the source
 * Session of that handoff: the source's turns stay in that Session's own
 * history, so a fork or switch shows its first message once, not the turns
 * before it. Turn-context blocks that led the handoff stay. A message
 * carries one when the Node marked it (`handoffFrom`, its record's source).
 */
const withoutHandoff = (text: string, handoffFrom: string | undefined) => {
  const handoff =
    handoffFrom === undefined ? undefined : parseHandoff(text, handoffFrom);
  if (handoff === undefined) return { text };
  return {
    handoffFrom,
    text: [handoff.before, handoff.message]
      .filter((part) => part !== "")
      .join("\n\n"),
  };
};

/**
 * A person's message: its text, as `line` reads it, the pages and drawings
 * it carried as attachments, each by the header Maia sent it under, and the
 * count of images. An attachment's text stays out of the message's own text,
 * and a context handoff's turns out of it too.
 */
const userEntry = (
  parts: unknown,
  line: (text: string) => string = (text) => text,
  handoffFrom?: string,
): Entry | undefined => {
  const all = Array.isArray(parts) ? parts : [];
  const texts = all
    .filter((part) => stringField(part, "type") === "text")
    .map((part) => stringField(part, "text") ?? "");
  const files = texts
    .map(attachmentTextReference)
    .filter((file) => file !== undefined)
    .slice(0, MAX_TURN_ATTACHMENTS);
  const text = texts
    .filter((part) => attachmentTextReference(part) === undefined)
    .join("\n")
    .trim();
  const images = imagesOf(all);
  const carried = withoutHandoff(line(text), handoffFrom);
  const entry = textEntry("user", carried.text);
  if (entry === undefined) return undefined;
  return {
    ...entry,
    ...(carried.handoffFrom === undefined
      ? {}
      : { handoffFrom: carried.handoffFrom }),
    ...(files.length === 0 ? {} : { files }),
    ...(images === 0 ? {} : { images }),
  };
};

const toolCall = (item: Readonly<Record<string, unknown>>): Entry => {
  const server = stringField(item, "server") ?? stringField(item, "namespace");
  const tool = stringField(item, "tool") ?? "tool";
  return {
    role: "tool",
    text: "",
    toolName: server === undefined ? tool : `${server}.${tool}`,
  };
};

const CODEX_ITEMS: Readonly<
  Record<
    string,
    (
      item: Readonly<Record<string, unknown>>,
      handoffFrom?: string,
    ) => Entry | undefined
  >
> = {
  agentMessage: (item) =>
    textEntry("assistant", stringField(item, "text") ?? ""),
  commandExecution: (item) => ({
    role: "tool",
    text: summary(stringField(item, "command")),
    toolName: "command",
  }),
  /** Codex's thread read keeps the compaction's place, not its summary. */
  contextCompaction: () => ({ role: "compaction", text: "" }),
  dynamicToolCall: toolCall,
  fileChange: (item) => ({
    role: "tool",
    text: Array.isArray(item.changes)
      ? `${String(item.changes.length)} file(s)`
      : "",
    toolName: "file_change",
  }),
  mcpToolCall: toolCall,
  userMessage: (item, handoffFrom) =>
    userEntry(item.content, undefined, handoffFrom),
  webSearch: (item) => ({
    role: "tool",
    text: summary(stringField(item, "query")),
    toolName: "web_search",
  }),
};

/**
 * How a Codex call ended, as its item records it: a failed or declined
 * status or a nonzero exit code fails it, a completed one succeeds, and an
 * item still running or with no status has no outcome.
 */
const codexOutcome = (
  item: Readonly<Record<string, unknown>>,
): Pick<Entry, "toolOutcome"> => {
  const status = stringField(item, "status");
  const failed =
    status === "failed" ||
    status === "declined" ||
    (typeof item.exitCode === "number" && item.exitCode !== 0);
  if (failed) return { toolOutcome: "failed" };
  return status === "completed" ? { toolOutcome: "succeeded" } : {};
};

/**
 * One Codex thread item: user and agent messages, compactions, and
 * commands, file changes, MCP and web tools as summaries. Reasoning and
 * bookkeeping items keep their index and show nothing. `handoffFrom` names
 * the source of the handoff the item may carry, from the Node's record.
 */
export const codexHistoryMessage = (
  index: number,
  item: unknown,
  handoffFrom?: string,
): SessionHistoryMessage | undefined => {
  if (!isRecord(item)) return undefined;
  const map = CODEX_ITEMS[stringField(item, "type") ?? ""];
  const entry = map?.(item, handoffFrom);
  return finish(
    index,
    entry?.role === "tool" ? { ...entry, ...codexOutcome(item) } : entry,
  );
};
