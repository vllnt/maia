import {
  type FailureDetail,
  MAX_SESSION_OPEN_ITEMS,
  SESSION_STREAM_SCHEMA_VERSION,
  type SessionItem,
  type SessionItemExtension,
  type SessionItemStatus,
  type SessionOpenItem,
  type SessionStreamRecord,
  type SessionTurnStatus,
} from "@maiaos/protocol";

import {
  boundExtension,
  boundSessionItem,
  boundStreamText,
  isCheckLogTool,
  splitOpenSequence,
  streamedText,
  streamedTextBound,
  utf8ByteLength,
  utf8Prefix,
} from "./text.js";

/** What a harness adapter reports about its native items, keyed by its own ids. */
export type SessionItemSink = {
  readonly itemCompleted: (input: {
    readonly extension?: SessionItemExtension;
    readonly item: SessionItem;
    readonly key: string;
    readonly status: SessionItemStatus;
  }) => void;
  readonly itemDelta: (input: {
    readonly key: string;
    readonly text: string;
  }) => void;
  readonly itemStarted: (input: {
    readonly extension?: SessionItemExtension;
    readonly item: SessionItem;
    readonly key: string;
  }) => void;
};

type OpenItem = {
  /** An unfinished terminal sequence a later delta may complete. */
  carry: string;
  item: SessionItem;
  readonly itemId: string;
  pendingDelta: string;
  readonly startedSequence: number;
  text: string;
  textBytes: number;
  truncated: boolean;
  readonly turnId: string;
};

type PublishedItem = {
  readonly itemId: string;
  readonly kind: SessionItem["kind"];
  sequence: number;
  text: string;
  truncated: boolean;
  readonly turnId: string;
};

type RecordInput =
  | {
      readonly delta: string;
      readonly itemId: string;
      readonly type: "item.delta";
    }
  | {
      readonly extension?: SessionItemExtension;
      readonly item: SessionItem;
      readonly itemId: string;
      readonly status: SessionItemStatus;
      readonly type: "item.completed";
    }
  | {
      readonly extension?: SessionItemExtension;
      readonly item: SessionItem;
      readonly itemId: string;
      readonly type: "item.started";
    }
  | { readonly resumed?: "node_restart"; readonly type: "turn.started" }
  | { readonly status: SessionTurnStatus; readonly type: "turn.completed" };

/** The live position an attachment synchronizes to. */
export type SessionStreamPosition = {
  readonly openItems: readonly SessionOpenItem[];
  readonly sequence: number;
};

const withStreamedText = (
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

const closedItemStatus = (status: SessionTurnStatus): SessionItemStatus =>
  status === "interrupted" ? "interrupted" : "incomplete";

/**
 * One Session's stream within one Node epoch. The single writer assigns the
 * owner sequence; adapters report items synchronously, and the hub drains
 * sequenced records to the live lane and durable ones to the store.
 */
export class SessionStreamState {
  durable: SessionStreamRecord[] = [];
  readonly #now: () => string;
  #lastAssigned: number;
  #lastPublished: number;
  /** Adapter keys this turn closed, so a late report cannot reopen them. */
  readonly #closed = new Set<string>();
  readonly #open = new Map<string, OpenItem>();
  #outbox: SessionStreamRecord[] = [];
  readonly #published = new Map<string, PublishedItem>();
  #turnId?: string;

  readonly epoch: string;
  readonly sessionId: string;

  constructor(input: {
    readonly epoch: string;
    readonly lastSequence: number;
    readonly now: () => string;
    readonly sessionId: string;
  }) {
    this.epoch = input.epoch;
    this.sessionId = input.sessionId;
    this.#lastAssigned = input.lastSequence;
    this.#lastPublished = input.lastSequence;
    this.#now = input.now;
  }

  get lastAssigned(): number {
    return this.#lastAssigned;
  }

  /** Sequenced records or deltas wait for the live lane. */
  get dirty(): boolean {
    return (
      this.#outbox.length > 0 ||
      [...this.#open.values()].some((open) => open.pendingDelta.length > 0)
    );
  }

  /** Assigns pending deltas their sequence and hands every new record over. */
  drain(): readonly SessionStreamRecord[] {
    this.#flushDeltas();
    const records = this.#outbox;
    this.#outbox = [];
    records.forEach((record) => {
      this.#publish(record);
    });
    return records;
  }

  /** The published position: every record up to it, and the open items' text. */
  position(): SessionStreamPosition {
    return {
      openItems: [...this.#published.values()].map((item) => ({
        itemId: item.itemId,
        kind: item.kind,
        sequence: item.sequence,
        text: item.text,
        ...(item.truncated || this.#producerCut(item.itemId)
          ? { truncated: true as const }
          : {}),
        turnId: item.turnId,
      })),
      sequence: this.#lastPublished,
    };
  }

  /** Closes what the runtime left open: its items, then its turn. */
  close(): void {
    if (this.#turnId !== undefined) this.turnCompleted("interrupted");
  }

  /**
   * Closes the items a stopping Node cuts, with the text they streamed, and
   * leaves their turn open: the next start continues it as the same turn or
   * settles it.
   */
  suspend(): void {
    if (this.#turnId === undefined) return;
    this.#flushDeltas();
    [...this.#open.keys()].forEach((key) => {
      this.#closeOpen(key, "interrupted");
    });
    this.#turnId = undefined;
  }

  readonly sink: SessionItemSink = {
    itemCompleted: (input) => {
      this.itemCompleted(input);
    },
    itemDelta: (input) => {
      this.itemDelta(input);
    },
    itemStarted: (input) => {
      this.itemStarted(input);
    },
  };

  /** With `resumed`, the turn a Node stop cut starts again as itself. */
  turnStarted(turnId: string, resumed?: "node_restart"): void {
    if (this.#turnId !== undefined) this.turnCompleted("interrupted");
    this.#closed.clear();
    this.#turnId = turnId;
    this.#record(turnId, {
      ...(resumed === undefined ? {} : { resumed }),
      type: "turn.started",
    });
  }

  turnCompleted(status: SessionTurnStatus, failure?: FailureDetail): void {
    const turnId = this.#turnId;
    if (turnId === undefined) return;
    this.#flushDeltas();
    [...this.#open.keys()].forEach((key) => {
      this.#closeOpen(key, closedItemStatus(status));
    });
    this.#record(turnId, {
      ...(failure === undefined || status !== "failed" ? {} : { failure }),
      status,
      type: "turn.completed",
    });
    this.#turnId = undefined;
  }

  itemStarted(input: Parameters<SessionItemSink["itemStarted"]>[0]): void {
    const turnId = this.#turnId;
    if (turnId === undefined || this.#known(input.key)) return;
    this.#makeRoom();
    this.#flushDeltas();
    const item = boundSessionItem(input.item);
    const sequence = this.#lastAssigned + 1;
    const itemId = `item_${String(sequence)}`;
    const text = streamedText(item);
    this.#open.set(input.key, {
      carry: "",
      item,
      itemId,
      pendingDelta: "",
      startedSequence: sequence,
      text,
      textBytes: utf8ByteLength(text),
      truncated: "truncated" in item && item.truncated === true,
      turnId,
    });
    this.#record(turnId, {
      ...boundExtension(input.extension),
      item,
      itemId,
      type: "item.started",
    });
  }

  itemDelta(input: Parameters<SessionItemSink["itemDelta"]>[0]): void {
    const open = this.#open.get(input.key);
    if (open === undefined || open.truncated || isCheckLogTool(open.item))
      return;
    const split = splitOpenSequence(`${open.carry}${input.text}`);
    open.carry = split.carry;
    const room = streamedTextBound(open.item.kind) - open.textBytes;
    const bounded = boundStreamText(split.complete, Math.max(0, room));
    if (bounded.truncated) open.truncated = true;
    if (bounded.text.length === 0) return;
    open.pendingDelta += bounded.text;
    open.text += bounded.text;
    open.textBytes += utf8ByteLength(bounded.text);
  }

  itemCompleted(input: Parameters<SessionItemSink["itemCompleted"]>[0]): void {
    const turnId = this.#turnId;
    // An item Maia already closed (the open-item bound) completes once.
    if (turnId === undefined || this.#closed.has(input.key)) return;
    this.#flushDeltas();
    const open = this.#open.get(input.key);
    this.#open.delete(input.key);
    const itemId = open?.itemId ?? `item_${String(this.#lastAssigned + 1)}`;
    const item = boundSessionItem(input.item);
    // A runtime that streamed the text but omits it at completion keeps it.
    const kept =
      open !== undefined &&
      streamedText(item).length === 0 &&
      open.text.length > 0
        ? withStreamedText(item, open.text, open.truncated)
        : item;
    this.#record(turnId, {
      ...boundExtension(input.extension),
      item: kept,
      itemId,
      status: input.status,
      type: "item.completed",
    });
  }

  /** The producer dropped text of this open item at its bound. */
  #producerCut(itemId: string): boolean {
    return [...this.#open.values()].some(
      (open) => open.itemId === itemId && open.truncated,
    );
  }

  /** A key open now, or closed earlier in this turn. */
  #known(key: string): boolean {
    return this.#open.has(key) || this.#closed.has(key);
  }

  /** Closes the oldest open item when the Session holds its bound. */
  #makeRoom(): void {
    if (this.#open.size < MAX_SESSION_OPEN_ITEMS) return;
    const oldest = this.#open.keys().next().value;
    if (oldest !== undefined) this.#closeOpen(oldest, "incomplete");
  }

  #closeOpen(key: string, status: SessionItemStatus): void {
    const open = this.#open.get(key);
    if (open === undefined) return;
    this.#flushDeltas();
    this.#open.delete(key);
    this.#closed.add(key);
    this.#record(open.turnId, {
      item: withStreamedText(open.item, open.text, open.truncated),
      itemId: open.itemId,
      status,
      type: "item.completed",
    });
  }

  #flushDeltas(): void {
    this.#open.forEach((open) => {
      if (open.pendingDelta.length === 0) return;
      const delta = open.pendingDelta;
      open.pendingDelta = "";
      this.#record(open.turnId, {
        delta,
        itemId: open.itemId,
        type: "item.delta",
      });
    });
  }

  #publish(record: SessionStreamRecord): void {
    this.#lastPublished = record.sequence;
    switch (record.type) {
      case "item.started":
        this.#published.set(record.itemId, {
          itemId: record.itemId,
          kind: record.item.kind,
          sequence: record.sequence,
          text: streamedText(record.item),
          truncated:
            "truncated" in record.item && record.item.truncated === true,
          turnId: record.turnId,
        });
        return;
      case "item.delta":
        this.#publishDelta(record);
        return;
      case "item.completed":
        this.#published.delete(record.itemId);
        return;
      case "turn.completed":
      case "turn.started":
        return;
    }
  }

  #publishDelta(
    record: Extract<SessionStreamRecord, { readonly type: "item.delta" }>,
  ): void {
    const published = this.#published.get(record.itemId);
    if (published === undefined) return;
    const appended = published.text + record.delta;
    published.text = utf8Prefix(appended, streamedTextBound(published.kind));
    if (published.text.length < appended.length) published.truncated = true;
    published.sequence = record.sequence;
  }

  #record(turnId: string, input: RecordInput): void {
    this.#lastAssigned += 1;
    const record = {
      ...input,
      epoch: this.epoch,
      recordedAt: this.#now(),
      schemaVersion: SESSION_STREAM_SCHEMA_VERSION,
      sequence: this.#lastAssigned,
      sessionId: this.sessionId,
      turnId,
    } satisfies SessionStreamRecord;
    this.#outbox.push(record);
    if (record.type !== "item.delta") this.durable.push(record);
  }
}
