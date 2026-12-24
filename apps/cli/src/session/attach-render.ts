import {
  isNewSessionRecord,
  reduceSessionAttach,
  type SessionAttachFrame,
  type SessionAttachView,
  type SessionItem,
  sessionItemText,
  type SessionOpenItem,
  type SessionStreamRecord,
} from "@maiaos/sdk";

import { block, cell } from "../command-line/emit/index.js";

import { formatFailureCell } from "./output/index.js";

/** What the terminal shows: the item on the last line and each item's text. */
export type AttachRenderState = {
  /** The last written character was not a line feed. */
  readonly lineOpen: boolean;
  /** The item whose text the last write printed. */
  readonly openItem?: string;
  readonly view: SessionAttachView;
  /** Each open item's streamed text as the terminal shows it. */
  readonly written: ReadonlyMap<string, string>;
};

type Rendered = { readonly state: AttachRenderState; readonly text: string };

type CompletedRecord = Extract<
  SessionStreamRecord,
  { readonly type: "item.completed" }
>;
type StartedRecord = Extract<
  SessionStreamRecord,
  { readonly type: "item.started" }
>;

const MAX_ARGUMENTS_SHOWN = 200;

const header = (item: SessionItem): string => {
  switch (item.kind) {
    case "message":
      return item.role === "user" ? "user> " : "assistant> ";
    case "reasoning":
      return "thinking> ";
    case "command":
      return `$ ${cell(item.command)}\n`;
    case "tool_call":
      return `tool ${cell(`${item.name} ${(item.arguments ?? "").slice(0, MAX_ARGUMENTS_SHOWN)}`)}\n`;
    case "approval_request":
      return item.approvalId === undefined
        ? "approval? "
        : `approval ${item.approvalId}? `;
    case "error":
      return "error: ";
    case "file_change":
    case "html":
    case "usage":
      return "";
  }
};

/** The terminal names a page and never prints it: markup is not terminal text. */
const htmlLine = (item: Extract<SessionItem, { kind: "html" }>): string =>
  item.file === undefined
    ? "html page\n"
    : `html ${cell(item.file.path)} (${String(item.file.byteLength)} bytes)\n`;

const footer = (record: CompletedRecord): string => {
  const { item } = record;
  const status = record.status === "completed" ? "" : `[${record.status}]\n`;
  if (item.kind === "command" && item.exitCode !== undefined)
    return `[exit ${String(item.exitCode)}]\n${status}`;
  if (item.kind === "file_change")
    return `${item.changes.map((change) => `${change.change} ${cell(change.path)}\n`).join("")}${status}`;
  if (item.kind === "html") return `${htmlLine(item)}${status}`;
  if (item.kind === "usage")
    return `tokens: ${String(item.inputTokens)} in (${String(item.cachedInputTokens)} cached), ${String(item.outputTokens)} out${item.modelCallCount === undefined ? "" : `, ${String(item.modelCallCount)} model call${item.modelCallCount === 1 ? "" : "s"}`}\n`;
  return status;
};

/** Appends terminal text and remembers whether its last line is still open. */
const emit = (rendered: Rendered, text: string): Rendered =>
  text.length === 0
    ? rendered
    : {
        state: { ...rendered.state, lineOpen: !text.endsWith("\n") },
        text: `${rendered.text}${text}`,
      };

const INDENT = "  ";

/**
 * Appends Session text with each of its lines indented, so none starts at
 * column 0 where Maia prints its own lines. The first line stays put when it
 * continues an open line.
 */
const emitBody = (rendered: Rendered, text: string): Rendered =>
  emit(
    rendered,
    text
      .split("\n")
      .map((line, index) =>
        line.length > 0 && (index > 0 || !rendered.state.lineOpen)
          ? `${INDENT}${line}`
          : line,
      )
      .join("\n"),
  );

const closeLine = (rendered: Rendered): Rendered => {
  const closed = rendered.state.lineOpen ? emit(rendered, "\n") : rendered;
  return { ...closed, state: { ...closed.state, openItem: undefined } };
};

/** Moves to the item's line, opening a fresh one if another item printed last. */
const onItemLine = (rendered: Rendered, itemId: string): Rendered => {
  if (rendered.state.openItem === itemId) return rendered;
  const closed = closeLine(rendered);
  return { ...closed, state: { ...closed.state, openItem: itemId } };
};

const withShown = (
  rendered: Rendered,
  itemId: string,
  shown: string,
): Rendered => ({
  ...rendered,
  state: {
    ...rendered.state,
    written: new Map(rendered.state.written).set(itemId, shown),
  },
});

/**
 * Prints what `text` adds to the item's shown text. A text the terminal
 * already ends with prints nothing, and later deltas continue from it; a cut
 * text that neither extends nor ends the shown text (a tail the Node cut to
 * fit a frame) prints after an ellipsis on a fresh line.
 */
const writeItemText = (
  rendered: Rendered,
  itemId: string,
  { cut = false, text }: { readonly cut?: boolean; readonly text: string },
): Rendered => {
  const shown = rendered.state.written.get(itemId) ?? "";
  if (text.length < shown.length && shown.endsWith(text))
    return withShown(rendered, itemId, text);
  const extendsShown = text.startsWith(shown);
  // A cut text that does not continue the printed text is a tail: it prints on
  // its own line after an ellipsis. Otherwise the new end prints in place.
  if (cut && !extendsShown) {
    const positioned = onItemLine(rendered, itemId);
    const separator = positioned.state.lineOpen ? "\n" : "";
    return withShown(
      emitBody(emit(positioned, `${separator}…`), text),
      itemId,
      text,
    );
  }
  if (!extendsShown || text.length === shown.length) return rendered;
  return withShown(
    emitBody(onItemLine(rendered, itemId), text.slice(shown.length)),
    itemId,
    text,
  );
};

const renderStarted = (rendered: Rendered, record: StartedRecord): Rendered => {
  const opened = emit(closeLine(rendered), header(record.item));
  return writeItemText(
    {
      ...opened,
      state: {
        ...opened.state,
        openItem: record.itemId,
        written: new Map(opened.state.written).set(record.itemId, ""),
      },
    },
    record.itemId,
    { text: sessionItemText(record.item) },
  );
};

const renderDelta = (
  rendered: Rendered,
  record: Extract<SessionStreamRecord, { readonly type: "item.delta" }>,
): Rendered => {
  const shown = rendered.state.written.get(record.itemId);
  if (shown === undefined) return rendered;
  const appended = emitBody(onItemLine(rendered, record.itemId), record.delta);
  return {
    ...appended,
    state: {
      ...appended.state,
      written: new Map(appended.state.written).set(
        record.itemId,
        shown + record.delta,
      ),
    },
  };
};

const renderCompleted = (
  rendered: Rendered,
  record: CompletedRecord,
): Rendered => {
  const started = rendered.state.written.has(record.itemId)
    ? rendered
    : renderStarted(rendered, { ...record, type: "item.started" });
  const finished = writeItemText(started, record.itemId, {
    text: sessionItemText(record.item),
  });
  const closed = emit(closeLine(finished), footer(record));
  const written = new Map(closed.state.written);
  written.delete(record.itemId);
  return { ...closed, state: { ...closed.state, written } };
};

const renderRecord = (
  rendered: Rendered,
  record: SessionStreamRecord,
): Rendered => {
  switch (record.type) {
    case "turn.started":
      return emit(
        closeLine(rendered),
        `## turn ${record.turnId}${record.resumed === undefined ? "" : " resumed after a Node restart"}\n`,
      );
    case "turn.completed":
      return emit(
        closeLine(rendered),
        `## turn ${record.turnId} ${record.status}${record.failure === undefined ? "" : `: ${formatFailureCell(record.failure)}`}\n`,
      );
    case "item.started":
      return renderStarted(rendered, record);
    case "item.delta":
      return renderDelta(rendered, record);
    case "item.completed":
      return renderCompleted(rendered, record);
  }
};

/** A late viewer sees each open item's text so far, then its live deltas. */
const renderOpenItems = (
  rendered: Rendered,
  openItems: readonly SessionOpenItem[],
): Rendered =>
  openItems.reduce((current, open) => {
    if (!current.state.written.has(open.itemId)) return current;
    return writeItemText(current, open.itemId, {
      cut: open.truncated === true,
      text: open.text,
    });
  }, rendered);

const renderFrameText = (
  state: AttachRenderState,
  frame: SessionAttachFrame,
): Rendered => {
  const start: Rendered = { state, text: "" };
  if (frame.kind === "records")
    return frame.data.records
      .filter((record) => isNewSessionRecord(state.view, record))
      .reduce(renderRecord, start);
  if (frame.kind === "synchronized")
    return renderOpenItems(start, frame.data.openItems);
  if (frame.kind === "attached" && frame.data.mode === "snapshot")
    return state.view.sequence === 0
      ? start
      : emit(
          closeLine({ state: { ...state, written: new Map() }, text: "" }),
          "-- resynchronized --\n",
        );
  return start;
};

export const initialAttachRenderState = (
  view: SessionAttachView,
): AttachRenderState => ({ lineOpen: false, view, written: new Map() });

/**
 * Renders one frame as terminal text and reduces it into the view with the
 * shared reducer. A delta prints at once on its item's line. The state keeps
 * raw text; `block` cleans the frame's joined text once, so split deltas
 * cannot form a control. A field on a one-line header takes `cell` where the
 * code builds that line.
 */
export const renderSessionAttachFrame = (
  state: AttachRenderState,
  frame: SessionAttachFrame,
): Rendered => {
  const rendered = renderFrameText(state, frame);
  return {
    state: { ...rendered.state, view: reduceSessionAttach(state.view, frame) },
    text: block(rendered.text),
  };
};

/** Ends any line the stream left open. */
export const finishSessionAttachRender = (state: AttachRenderState): string =>
  state.lineOpen ? "\n" : "";
