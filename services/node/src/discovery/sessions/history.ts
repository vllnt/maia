import {
  MAX_HISTORY_TEXT_CHARACTERS,
  type SessionHistoryMessage,
} from "@maiaos/protocol";

/**
 * Maps native transcript entries to the history the caller sees: user and
 * assistant text, and each tool call as its name with a short argument.
 * This module keeps nothing: no storage, no logs, no telemetry.
 */
const TOOL_SUMMARY_CHARACTERS = 200;

type Entry = Omit<SessionHistoryMessage, "index" | "text" | "truncated"> & {
  readonly text: string;
};

/** The most images one message counts, as the history schema bounds it. */
const MOST_IMAGES = 999;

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
    ...(entry.images === undefined || entry.images === 0
      ? {}
      : { images: Math.min(entry.images, MOST_IMAGES) }),
    index,
    role: entry.role,
    text: truncated
      ? entry.text.slice(0, MAX_HISTORY_TEXT_CHARACTERS)
      : entry.text,
    ...(entry.toolName === undefined
      ? {}
      : { toolName: entry.toolName.slice(0, 128) }),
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

const claudeAssistant = (blocks: readonly unknown[]): Entry | undefined => {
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
  };
};

/**
 * One Claude Agent SDK `SessionMessage`: user text, assistant text, or the
 * tool calls an assistant turn made. Tool results and system entries stay out.
 */
export const claudeHistoryMessage = (
  index: number,
  entry: { readonly message: unknown; readonly type: string },
): SessionHistoryMessage | undefined => {
  if (!isRecord(entry.message)) return undefined;
  const blocks = claudeBlocks(entry.message.content);
  if (entry.type === "user")
    return finish(index, userEntry(blockText(blocks), imagesOf(blocks)));
  return entry.type === "assistant"
    ? finish(index, claudeAssistant(blocks))
    : undefined;
};

/** The image parts of a message: Claude's `image` blocks, Codex's `image` and `localImage` inputs. */
const IMAGE_PARTS: ReadonlySet<string> = new Set(["image", "localImage"]);

const imagesOf = (parts: unknown): number =>
  Array.isArray(parts)
    ? parts.filter((part) => IMAGE_PARTS.has(stringField(part, "type") ?? ""))
        .length
    : 0;

/** A person's message: its text, and the count of images it carried. */
const userEntry = (text: string, images: number): Entry | undefined => {
  const entry = textEntry("user", text);
  return entry === undefined || images === 0 ? entry : { ...entry, images };
};

const userText = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .filter((part) => stringField(part, "type") === "text")
        .map((part) => stringField(part, "text") ?? "")
        .join("\n")
        .trim()
    : "";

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
  Record<string, (item: Readonly<Record<string, unknown>>) => Entry | undefined>
> = {
  agentMessage: (item) =>
    textEntry("assistant", stringField(item, "text") ?? ""),
  commandExecution: (item) => ({
    role: "tool",
    text: summary(stringField(item, "command")),
    toolName: "command",
  }),
  dynamicToolCall: toolCall,
  fileChange: (item) => ({
    role: "tool",
    text: Array.isArray(item.changes)
      ? `${String(item.changes.length)} file(s)`
      : "",
    toolName: "file_change",
  }),
  mcpToolCall: toolCall,
  userMessage: (item) =>
    userEntry(userText(item.content), imagesOf(item.content)),
  webSearch: (item) => ({
    role: "tool",
    text: summary(stringField(item, "query")),
    toolName: "web_search",
  }),
};

/**
 * One Codex thread item: user and agent messages, and commands, file
 * changes, MCP and web tools as summaries. Reasoning and bookkeeping items
 * keep their index and show nothing.
 */
export const codexHistoryMessage = (
  index: number,
  item: unknown,
): SessionHistoryMessage | undefined => {
  if (!isRecord(item)) return undefined;
  const map = CODEX_ITEMS[stringField(item, "type") ?? ""];
  return map === undefined ? undefined : finish(index, map(item));
};
