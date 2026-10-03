import type {
  SessionAttachFrame,
  SessionItem,
  SessionItemStatus,
  SessionStreamRecord,
  SessionTurnStatus,
} from "@maiaos/protocol";

/** Turns a view keeps; older turns leave the view, never the Node. */
export const MAX_SESSION_VIEW_TURNS = 64;
/** Items a view keeps per turn; older items leave the view the same way. */
export const MAX_SESSION_VIEW_TURN_ITEMS = 256;

export type SessionViewItem = {
  readonly item: SessionItem;
  readonly itemId: string;
  /** The last record applied to this item. */
  readonly sequence: number;
  readonly status: "open" | SessionItemStatus;
  /** The item's message or summary, or its tool or command output, so far. */
  readonly text: string;
  readonly truncated: boolean;
};

export type SessionViewTurn = {
  /** Why a failed turn failed, when the runtime said. */
  readonly failure?: { readonly code: string; readonly message: string };
  readonly items: readonly SessionViewItem[];
  readonly status: "running" | SessionTurnStatus;
  readonly turnId: string;
};

/**
 * Why the view stopped following the Node. `resync` asks the client to
 * reattach after its cursor; `error` carries the Node's terminal error.
 */
export type SessionViewEnd =
  | { readonly code: string; readonly kind: "error"; readonly message: string }
  | { readonly kind: "resync"; readonly reason: string };

/**
 * One attached Session as every client renders it: a pure projection of the
 * Node-ordered records, with the cursor a reattach resumes from.
 */
export type SessionAttachView = {
  readonly end?: SessionViewEnd;
  /** The Node epoch of the records in view; a new epoch restarts the view. */
  readonly epoch?: string;
  /** The highest owner sequence the view reflects. */
  readonly sequence: number;
  readonly sessionId?: string;
  /** False from `attached` until the replay or snapshot completes. */
  readonly synchronized: boolean;
  readonly turns: readonly SessionViewTurn[];
};

export const initialSessionAttachView: SessionAttachView = {
  sequence: 0,
  synchronized: false,
  turns: [],
};

/** The text a delta appends to for each item kind. */
export const sessionItemText = (item: SessionItem): string => {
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
    case "usage":
      return "";
  }
};

const isTruncated = (item: SessionItem): boolean =>
  "truncated" in item && item.truncated === true;

/** A record the view has not reflected yet; replays and reattaches repeat none. */
export const isNewSessionRecord = (
  view: SessionAttachView,
  record: SessionStreamRecord,
): boolean => record.sequence > view.sequence;

/** Where a reattach resumes: the epoch and sequence the view reflects. */
export const sessionAttachCursor = (
  view: SessionAttachView,
): undefined | { readonly epoch: string; readonly sequence: number } =>
  view.epoch === undefined
    ? undefined
    : { epoch: view.epoch, sequence: view.sequence };

const withTurn = (
  turns: readonly SessionViewTurn[],
  turnId: string,
  update: (turn: SessionViewTurn) => SessionViewTurn,
): readonly SessionViewTurn[] => {
  const index = turns.findIndex((turn) => turn.turnId === turnId);
  if (index !== -1)
    return turns.map((turn, position) =>
      position === index ? update(turn) : turn,
    );
  const added = update({ items: [], status: "running", turnId });
  return [...turns, added].slice(-MAX_SESSION_VIEW_TURNS);
};

const withItem = (
  turn: SessionViewTurn,
  itemId: string,
  update: (item: SessionViewItem | undefined) => SessionViewItem | undefined,
): SessionViewTurn => {
  const index = turn.items.findIndex((item) => item.itemId === itemId);
  const next = update(index === -1 ? undefined : turn.items[index]);
  if (next === undefined) return turn;
  return {
    ...turn,
    items:
      index === -1
        ? [...turn.items, next].slice(-MAX_SESSION_VIEW_TURN_ITEMS)
        : turn.items.map((item, position) =>
            position === index ? next : item,
          ),
  };
};

const applyItemRecord = (
  turn: SessionViewTurn,
  record: Extract<SessionStreamRecord, { readonly itemId: string }>,
): SessionViewTurn =>
  withItem(turn, record.itemId, (current) => {
    if (record.type === "item.delta")
      return current === undefined
        ? undefined
        : {
            ...current,
            sequence: record.sequence,
            text: current.text + record.delta,
          };
    const completed = record.type === "item.completed";
    if (current !== undefined && current.status !== "open" && !completed)
      return current;
    return {
      item: record.item,
      itemId: record.itemId,
      sequence: record.sequence,
      status: completed ? record.status : "open",
      text: sessionItemText(record.item),
      truncated: isTruncated(record.item),
    };
  });

const applyRecord = (
  turns: readonly SessionViewTurn[],
  record: SessionStreamRecord,
): readonly SessionViewTurn[] =>
  withTurn(turns, record.turnId, (turn) => {
    if (record.type === "turn.started") return turn;
    if (record.type === "turn.completed")
      return {
        ...turn,
        ...(record.failure === undefined ? {} : { failure: record.failure }),
        status: record.status,
      };
    return applyItemRecord(turn, record);
  });

const applyRecords = (
  view: SessionAttachView,
  records: readonly SessionStreamRecord[],
): SessionAttachView =>
  records.reduce<SessionAttachView>(
    (current, record) =>
      isNewSessionRecord(current, record)
        ? {
            ...current,
            sequence: record.sequence,
            turns: applyRecord(current.turns, record),
          }
        : current,
    view,
  );

type SynchronizedFrame = Extract<
  SessionAttachFrame,
  { readonly kind: "synchronized" }
>;

/** Open items carry their text so far; a viewer that missed deltas starts from it. */
const applySynchronized = (
  view: SessionAttachView,
  frame: SynchronizedFrame,
): SessionAttachView => ({
  ...view,
  sequence: Math.max(view.sequence, frame.data.sequence),
  synchronized: true,
  turns: frame.data.openItems.reduce(
    (turns, open) =>
      withTurn(turns, open.turnId, (turn) =>
        withItem(turn, open.itemId, (current) =>
          current === undefined
            ? undefined
            : {
                ...current,
                sequence: Math.max(current.sequence, open.sequence),
                text: open.text,
                truncated: current.truncated || open.truncated === true,
              },
        ),
      ),
    view.turns,
  ),
});

type AttachedFrame = Extract<SessionAttachFrame, { readonly kind: "attached" }>;

/** A snapshot, another epoch or another Session restarts the view. */
const applyAttached = (
  view: SessionAttachView,
  frame: AttachedFrame,
): SessionAttachView => {
  const restart =
    frame.data.mode === "snapshot" ||
    frame.data.epoch !== view.epoch ||
    frame.data.sessionId !== view.sessionId;
  const base = restart ? initialSessionAttachView : view;
  return {
    epoch: frame.data.epoch,
    sequence: base.sequence,
    sessionId: frame.data.sessionId,
    synchronized: false,
    turns: base.turns,
  };
};

/**
 * The one reducer every client uses. `attached` in snapshot mode, or with a
 * new epoch, restarts the view; records apply once in sequence order; a
 * terminal frame ends the view with an explicit resync or error state.
 */
export const reduceSessionAttach = (
  view: SessionAttachView,
  frame: SessionAttachFrame,
): SessionAttachView => {
  switch (frame.kind) {
    case "attached":
      return applyAttached(view, frame);
    case "records":
      return applyRecords(view, frame.data.records);
    case "synchronized":
      return applySynchronized(view, frame);
    case "heartbeat":
      return view;
    case "resync":
      return { ...view, end: { kind: "resync", reason: frame.data.reason } };
    case "error":
      return {
        ...view,
        end: {
          code: frame.data.error.code,
          kind: "error",
          message: frame.data.error.message,
        },
      };
  }
};
