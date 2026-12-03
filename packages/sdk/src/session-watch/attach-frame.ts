import {
  createRuntimeSchema,
  type RuntimeSchema,
  SESSION_ITEM_KINDS,
  type SessionAttachFrame,
  sessionAttachFrameSchema,
} from "@maiaos/protocol";
import * as Context from "effect/Context";
import * as Metric from "effect/Metric";

const KNOWN_KINDS: ReadonlySet<string> = new Set(SESSION_ITEM_KINDS);

/**
 * Items of a kind this SDK does not know that its Session stream readers
 * skipped. A count above zero means the Node speaks a newer vocabulary, and
 * updating the client shows those items.
 */
export const skippedSessionItems = Metric.counter(
  "maia_sdk_session_stream_skipped_items",
  {
    description:
      "Session stream items of an unknown kind that a reader skipped.",
    incremental: true,
  },
);

type Json = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A kind that is text and not in the vocabulary; any other shape stays for the schema to refuse. */
const isUnknownKind = (kind: unknown): boolean =>
  typeof kind === "string" && !KNOWN_KINDS.has(kind);

const startsOrCompletesUnknownItem = (record: unknown): boolean =>
  isObject(record) &&
  (record.type === "item.started" || record.type === "item.completed") &&
  isObject(record.item) &&
  isUnknownKind(record.item.kind);

const isUnknownOpenItem = (item: unknown): boolean =>
  isObject(item) && isUnknownKind(item.kind);

/** A frame without the items of an unknown kind, and the count of those it left out. */
type Known = { readonly frame: unknown; readonly skipped: number };

/**
 * A batch needs one record or more, so a batch that held unknown items alone
 * reads as a heartbeat at its last record: the stream is alive and that far.
 */
const knownRecords = (frame: Json, records: readonly unknown[]): Known => {
  const known = records.filter(
    (record) => !startsOrCompletesUnknownItem(record),
  );
  const last = records.at(-1);
  return {
    frame:
      known.length > 0
        ? { ...frame, data: { records: known } }
        : {
            ...frame,
            data: { sequence: isObject(last) ? last.sequence : undefined },
            kind: "heartbeat",
          },
    skipped: records.length - known.length,
  };
};

const knownOpenItems = (
  frame: Json,
  data: Json,
  openItems: readonly unknown[],
): Known => {
  const known = openItems.filter((item) => !isUnknownOpenItem(item));
  return {
    frame: { ...frame, data: { ...data, openItems: known } },
    skipped: openItems.length - known.length,
  };
};

/**
 * Leaves out what a `session.attach` frame says of items whose kind this SDK
 * does not know: the records that start or complete one, and an open item of
 * one. A delta of such an item stays; a reader holds no item for it.
 */
export const skipUnknownItems = (frame: unknown): Known => {
  const untouched = { frame, skipped: 0 };
  if (!isObject(frame)) return untouched;
  const { data, kind } = frame;
  if (!isObject(data)) return untouched;
  const records: unknown = data.records;
  const openItems: unknown = data.openItems;
  if (kind === "records" && Array.isArray(records)) {
    const known = knownRecords(frame, records);
    return known.skipped === 0 ? untouched : known;
  }
  return kind === "synchronized" && Array.isArray(openItems)
    ? knownOpenItems(frame, data, openItems)
    : untouched;
};

const read = (input: unknown): SessionAttachFrame => {
  const known = skipUnknownItems(input);
  const frame = sessionAttachFrameSchema.parse(known.frame);
  if (known.skipped > 0)
    skippedSessionItems.updateUnsafe(known.skipped, Context.empty());
  return frame;
};

/**
 * Reads a `session.attach` frame as the registry's schema does, after it
 * skips the items of a kind this SDK does not know and counts them in
 * `skippedSessionItems`. A Node with a newer item vocabulary then keeps its
 * stream open for this reader, which shows every item it knows (D-440).
 */
export const sessionAttachFrameReader: RuntimeSchema<SessionAttachFrame> =
  createRuntimeSchema(read);
