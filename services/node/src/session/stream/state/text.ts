import {
  MAX_SESSION_HTML_FILE_BYTES,
  MAX_SESSION_ITEM_DIFF_BYTES,
  MAX_SESSION_ITEM_EXTENSION_BYTES,
  MAX_SESSION_ITEM_FIELD_BYTES,
  MAX_SESSION_ITEM_FILE_CHANGES,
  MAX_SESSION_ITEM_HTML_BYTES,
  MAX_SESSION_ITEM_OUTPUT_BYTES,
  MAX_SESSION_ITEM_PATH_BYTES,
  MAX_SESSION_ITEM_TEXT_BYTES,
  type SessionItem,
  type SessionItemExtension,
  sessionItemSchema,
} from "@maiaos/protocol";

const character = (code: number): string => String.fromCodePoint(code);
const ESCAPE = character(27);
const BELL = character(7);
const controlRange = (from: number, to: number): string =>
  `${character(from)}-${character(to)}`;
// Built from code points: CSI and OSC sequences, then a lone escape.
const TERMINAL_SEQUENCE = new RegExp(
  `${ESCAPE}\\[[0-?]*[ -/]*[@-~]|${ESCAPE}\\][^${BELL}${ESCAPE}]*(?:${BELL}|${ESCAPE}\\\\)?|${ESCAPE}`,
  "gu",
);
// Every C0 and C1 control character except tab (9) and line feed (10), and
// the invisible characters that hide or reorder text: zero-width space,
// word joiner and BOM (U+200B, U+2060, U+FEFF) and the bidirectional
// embeddings, overrides and isolates (U+202A to U+202E, U+2066 to U+2069).
// Joiners (U+200C, U+200D) and directional marks (U+200E, U+200F, U+061C)
// stay: emoji, Hebrew, Arabic and Indic text need them.
const CONTROL = new RegExp(
  `[${controlRange(0, 8)}${controlRange(11, 31)}${controlRange(127, 159)}${character(8203)}${character(8288)}${character(65_279)}${controlRange(8234, 8238)}${controlRange(8294, 8297)}]`,
  "gu",
);
// A CSI or OSC sequence that a later chunk may still complete.
const OPEN_SEQUENCE = new RegExp(
  `${ESCAPE}(?:\\[[0-?]*[ -/]*|\\][^${BELL}${ESCAPE}]*${ESCAPE}?)?$`,
  "u",
);
/** Maia drops a longer unfinished sequence instead of carrying it. */
const MAX_CARRIED_SEQUENCE = 256;

/**
 * Splits streamed text before an unfinished terminal sequence at its end, so
 * the next chunk can complete it; the carried part is never shown.
 */
export const splitOpenSequence = (
  value: string,
): { readonly carry: string; readonly complete: string } => {
  const open = OPEN_SEQUENCE.exec(value);
  if (open === null) return { carry: "", complete: value };
  return {
    carry: open[0].length > MAX_CARRIED_SEQUENCE ? "" : open[0],
    complete: value.slice(0, open.index),
  };
};

/**
 * Text a viewer can show and a JSON frame can carry within its bound: line
 * feeds and tabs stay, terminal sequences and other control characters go.
 */
export const sanitizeStreamText = (value: string): string =>
  value
    .replaceAll("\r\n", "\n")
    .replaceAll(TERMINAL_SEQUENCE, "")
    .replaceAll(CONTROL, "");

export const utf8ByteLength = (value: string): number =>
  Buffer.byteLength(value, "utf8");

const CONTINUATION_MASK = 192;
const CONTINUATION = 128;

/** A UTF-8 character spans at most four bytes, so a boundary is near. */
const isBoundary = (bytes: Uint8Array, index: number): boolean =>
  index <= 0 ||
  index >= bytes.length ||
  ((bytes[index] ?? 0) & CONTINUATION_MASK) !== CONTINUATION;

/** The longest prefix of `value` within `maximumBytes`, cut at a character boundary. */
export const utf8Prefix = (value: string, maximumBytes: number): string => {
  if (utf8ByteLength(value) <= maximumBytes) return value;
  const bytes = Buffer.from(value, "utf8");
  const cut =
    [0, 1, 2, 3]
      .map((offset) => maximumBytes - offset)
      .find((index) => isBoundary(bytes, index)) ?? 0;
  return bytes.subarray(0, Math.max(0, cut)).toString("utf8");
};

/** The longest suffix of `value` within `maximumBytes`, cut at a character boundary. */
export const utf8Suffix = (value: string, maximumBytes: number): string => {
  const length = utf8ByteLength(value);
  if (length <= maximumBytes) return value;
  const bytes = Buffer.from(value, "utf8");
  const start =
    [0, 1, 2, 3]
      .map((offset) => length - maximumBytes + offset)
      .find((index) => isBoundary(bytes, index)) ?? length;
  return bytes.subarray(start).toString("utf8");
};

type Bounded = { readonly text: string; readonly truncated: boolean };

export const boundStreamText = (
  value: string,
  maximumBytes: number,
): Bounded => {
  const sanitized = sanitizeStreamText(value);
  const text = utf8Prefix(sanitized, maximumBytes);
  return { text, truncated: text.length < sanitized.length };
};

type Truncation = { truncated: boolean };

const field = (
  value: string,
  maximumBytes: number,
  truncation: Truncation,
): string => {
  const bounded = boundStreamText(value, maximumBytes);
  if (bounded.truncated) truncation.truncated = true;
  return bounded.text;
};

const optionalField = (
  value: string | undefined,
  maximumBytes: number,
  truncation: Truncation,
): { readonly value?: string } =>
  value === undefined ? {} : { value: field(value, maximumBytes, truncation) };

const truncatedFlag = (truncation: Truncation, previous?: true) =>
  truncation.truncated || previous === true ? { truncated: true as const } : {};

const boundFileChanges = (
  item: Extract<SessionItem, { readonly kind: "file_change" }>,
  truncation: Truncation,
): SessionItem => {
  if (item.changes.length > MAX_SESSION_ITEM_FILE_CHANGES)
    truncation.truncated = true;
  let diffBudget = MAX_SESSION_ITEM_DIFF_BYTES;
  const changes = item.changes
    .slice(0, MAX_SESSION_ITEM_FILE_CHANGES)
    .map((change) => {
      const path = field(change.path, MAX_SESSION_ITEM_PATH_BYTES, truncation);
      const diff =
        change.diff === undefined
          ? undefined
          : field(change.diff, diffBudget, truncation);
      diffBudget -= diff === undefined ? 0 : utf8ByteLength(diff);
      return {
        change: change.change,
        ...(diff === undefined || diff.length === 0 ? {} : { diff }),
        path: path.length === 0 ? "?" : path,
      };
    });
  return {
    changes,
    kind: "file_change",
    ...truncatedFlag(truncation, item.truncated),
  };
};

const boundCommand = (
  item: Extract<SessionItem, { readonly kind: "command" }>,
  truncation: Truncation,
): SessionItem => {
  const output = optionalField(
    item.output,
    MAX_SESSION_ITEM_OUTPUT_BYTES,
    truncation,
  );
  return {
    command: field(item.command, MAX_SESSION_ITEM_FIELD_BYTES, truncation),
    ...(item.exitCode === undefined ? {} : { exitCode: item.exitCode }),
    kind: "command",
    ...(output.value === undefined ? {} : { output: output.value }),
    ...truncatedFlag(truncation, item.truncated),
  };
};

/** The check log tool, under any harness's name for it. */
const CHECK_LOG_TOOL = /(?:^|[^a-z0-9])pr_checks_log_read$/u;

/** What a Session's history keeps in place of a check log's text. */
export const CHECK_LOG_OMITTED =
  "[A check log: the Session's history keeps no log text.]";

/**
 * A check log read's tool call: the Node never stores a log, so a Session's
 * history keeps a marker in place of its output and drops its streamed text.
 */
export const isCheckLogTool = (item: SessionItem): boolean =>
  item.kind === "tool_call" && CHECK_LOG_TOOL.test(item.name);

const boundToolCall = (
  item: Extract<SessionItem, { readonly kind: "tool_call" }>,
  truncation: Truncation,
): SessionItem => {
  const toolArguments = optionalField(
    item.arguments,
    MAX_SESSION_ITEM_FIELD_BYTES,
    truncation,
  );
  const output = optionalField(
    isCheckLogTool(item) && item.output !== undefined
      ? CHECK_LOG_OMITTED
      : item.output,
    MAX_SESSION_ITEM_OUTPUT_BYTES,
    truncation,
  );
  const name = field(item.name, 256, truncation);
  return {
    ...(toolArguments.value === undefined
      ? {}
      : { arguments: toolArguments.value }),
    kind: "tool_call",
    name: name.length === 0 ? "tool" : name,
    ...(output.value === undefined ? {} : { output: output.value }),
    ...truncatedFlag(truncation, item.truncated),
  };
};

type TextualItem = Extract<
  SessionItem,
  { readonly kind: "approval_request" | "error" | "message" | "reasoning" }
>;

const boundTextual = (
  item: TextualItem,
  truncation: Truncation,
): SessionItem => {
  if (item.kind === "approval_request")
    return {
      ...(item.approvalId === undefined ? {} : { approvalId: item.approvalId }),
      ...(item.decision === undefined ? {} : { decision: item.decision }),
      kind: "approval_request",
      summary: field(item.summary, MAX_SESSION_ITEM_FIELD_BYTES, truncation),
    };
  if (item.kind === "error") {
    const message = field(item.message, 1024, truncation);
    return {
      kind: "error",
      message: message.length === 0 ? "Error" : message,
      ...(item.retrying === undefined ? {} : { retrying: item.retrying }),
    };
  }
  const text = field(item.text, MAX_SESSION_ITEM_TEXT_BYTES, truncation);
  const flag = truncatedFlag(truncation, item.truncated);
  return item.kind === "message"
    ? { kind: "message", role: item.role, text, ...flag }
    : { kind: "reasoning", text, ...flag };
};

type HtmlItem = Extract<SessionItem, { readonly kind: "html" }>;

/**
 * The bound a refused page crossed, in the order a reader would check them:
 * the text's size, the file's size, then the file's path and digest.
 */
const crossedHtmlBound = ({ file, html }: HtmlItem): string => {
  if (html !== undefined && utf8ByteLength(html) > MAX_SESSION_ITEM_HTML_BYTES)
    return `its text is over ${String(MAX_SESSION_ITEM_HTML_BYTES)} bytes`;
  if (file === undefined)
    return html === undefined
      ? "it has neither text nor a file"
      : "its text is not valid";
  return file.byteLength > MAX_SESSION_HTML_FILE_BYTES
    ? `its file is over ${String(MAX_SESSION_HTML_FILE_BYTES)} bytes`
    : "its file's path, digest or size is not valid";
};

/**
 * A page is whole or absent: Maia cuts and cleans no HTML, since a changed
 * page is not the page its digest names. One outside the vocabulary's
 * bounds leaves an error in its place, which names the bound it crossed.
 */
const boundHtml = (item: HtmlItem): SessionItem =>
  sessionItemSchema.safeParse(item).success
    ? item
    : {
        kind: "error",
        message: `An HTML part was dropped: ${crossedHtmlBound(item)}.`,
      };

/**
 * Applies every vocabulary bound to an adapter's item, so a record always
 * decodes and fits one attach frame.
 */
export const boundSessionItem = (item: SessionItem): SessionItem => {
  const truncation: Truncation = { truncated: false };
  switch (item.kind) {
    case "html":
      return boundHtml(item);
    case "command":
      return boundCommand(item, truncation);
    case "tool_call":
      return boundToolCall(item, truncation);
    case "file_change":
      return boundFileChanges(item, truncation);
    case "usage":
      return item;
    case "approval_request":
    case "error":
    case "message":
    case "reasoning":
      return boundTextual(item, truncation);
  }
};

/** A harness extension that fits its bound, or none. */
export const boundExtension = (
  extension: SessionItemExtension | undefined,
): { readonly extension?: SessionItemExtension } =>
  extension === undefined ||
  utf8ByteLength(JSON.stringify(extension)) > MAX_SESSION_ITEM_EXTENSION_BYTES
    ? {}
    : { extension };

/** The text a delta appends to: a message or summary, or tool or command output. */
export const streamedText = (item: SessionItem): string => {
  switch (item.kind) {
    case "message":
    case "reasoning":
      return item.text;
    case "command":
    case "tool_call":
      return item.output ?? "";
    case "approval_request":
      return item.summary;
    case "error":
      return item.message;
    case "file_change":
    case "html":
    case "usage":
      return "";
  }
};

/** The streamed-text bound of an item kind. */
export const streamedTextBound = (kind: SessionItem["kind"]): number =>
  kind === "command" || kind === "tool_call"
    ? MAX_SESSION_ITEM_OUTPUT_BYTES
    : MAX_SESSION_ITEM_TEXT_BYTES;

export const withStreamedText = (
  item: SessionItem,
  text: string,
  truncated: boolean,
): SessionItem => {
  const flag = truncated ? { truncated: true as const } : {};
  switch (item.kind) {
    case "message":
    case "reasoning":
      return { ...item, text, ...flag };
    case "command":
    case "tool_call":
      return text.length === 0 ? item : { ...item, output: text, ...flag };
    case "approval_request":
    case "error":
    case "file_change":
    case "html":
    case "usage":
      return item;
  }
};
