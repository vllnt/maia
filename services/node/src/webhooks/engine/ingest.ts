import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { EventEnvelope, EventsReadResult } from "@maiaos/protocol";
import { Effect } from "effect";

import { type JournalReader, sequenceOfId } from "../../events/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  buildHookBody,
  type HookContext,
  matchesSpec,
  projectFleetHookEvent,
  projectHookEvent,
  SOURCE_KINDS,
} from "../hook/index.js";

import {
  type ActiveHook,
  advanceRunningThrough,
  countOpen,
  enqueueDelivery,
  foldRunningThrough,
  isHookActive,
  isNotedRunning,
  MAX_PENDING,
  noteGap,
  noteLifecycle,
  setCursor,
} from "./queue.js";

const PAGE_LIMIT = 100;
const MAX_PAGES_PER_TICK = 10;

/** What the engine needs to move journal events into delivery rows. */
export type IngestStore = {
  readonly atLock: <TValue>(
    body: (database: DatabaseSync, now: string) => TValue,
  ) => Effect.Effect<TValue, NodeRuntimeError>;
  readonly reader: JournalReader;
  /** The Session's record; throws for one the store no longer holds. */
  readonly readSession: (
    database: DatabaseSync,
    sessionId: string,
  ) => HookContext;
};

/** The Session's project and labels, or nothing for an event without a Session or one the store no longer holds. */
const contextOf = (
  readSession: IngestStore["readSession"],
  database: DatabaseSync,
  sessionId: string | undefined,
): HookContext => {
  if (sessionId === undefined) return {};
  try {
    const { labels, projectId } = readSession(database, sessionId);
    return {
      ...(labels === undefined ? {} : { labels }),
      ...(projectId === undefined ? {} : { projectId }),
    };
  } catch {
    return {};
  }
};

/** Notes an approval the hook is about to notify. A note lives as long as the hook (removal drops it). Returns true for an approval the hook already noted. */
const approvalSeen = (
  database: DatabaseSync,
  hook: ActiveHook,
  approvalId: string,
): boolean =>
  Number(
    database
      .prepare(
        "INSERT OR IGNORE INTO webhook_approvals(webhook_id, approval_id) VALUES (?, ?)",
      )
      .run(hook.id, approvalId).changes,
  ) === 0;

/**
 * A stop the hook judged before a cursor reset, or a later stop of an
 * episode the hook already heard ended. The hook's own note says whether the
 * Session ran, so the answer survives the journal pruning the event that
 * started it.
 */
const repeatsEnd = (
  database: DatabaseSync,
  hook: ActiveHook,
  input: {
    readonly draft: NonNullable<ReturnType<typeof projectHookEvent>>;
    readonly event: EventEnvelope;
    readonly judged: boolean;
  },
): boolean =>
  input.draft.kind === "session.ended" &&
  (input.judged || !isNotedRunning(database, hook.id, input.event.subject.id));

/** Registration marks the journal position; earlier events are history, whatever their timestamps say. */
const predatesHook = (
  database: DatabaseSync,
  hook: ActiveHook,
  event: EventEnvelope,
): boolean => {
  const position = sequenceOfId(database, event.id);
  return position !== undefined && position <= hook.startSequence;
};

/** A repeat report of an approval the hook noted. The note comes last, after the filters, so a hook records the approvals it notifies and no others. */
const repeatsApproval = (
  database: DatabaseSync,
  hook: ActiveHook,
  draft: NonNullable<ReturnType<typeof projectHookEvent>>,
): boolean => {
  const { approvalId } = draft.kind === "session.blocked" ? draft.data : {};
  return approvalId !== undefined && approvalSeen(database, hook, approvalId);
};

/** What the hook would send for an event, or nothing for one it skips: older than the hook, outside its kinds, or a repeat end. */
const deliverable = (
  database: DatabaseSync,
  hook: ActiveHook,
  input: { readonly event: EventEnvelope; readonly judged: boolean },
) => {
  const { event } = input;
  // One journal event feeds one hook kind per hook: the fleet kinds come first, so an approval a hook asked for by kind is not taken for a blocked Session.
  const draft = [projectFleetHookEvent(event), projectHookEvent(event)].find(
    (candidate) =>
      candidate !== undefined && hook.spec.events.includes(candidate.kind),
  );
  if (draft === undefined) return;
  if (predatesHook(database, hook, event)) return;
  return repeatsEnd(database, hook, { draft, ...input }) ? undefined : draft;
};

const enqueueEvent = (
  database: DatabaseSync,
  hook: ActiveHook,
  at: {
    readonly event: EventEnvelope;
    readonly judged: boolean;
    readonly now: string;
    readonly readSession: IngestStore["readSession"];
  },
): void => {
  const { event, judged, now, readSession } = at;
  const draft = deliverable(database, hook, { event, judged });
  if (draft === undefined) return;
  const deliveryId = `delivery_${randomBytes(16).toString("hex")}`;
  const context = contextOf(readSession, database, draft.sessionId);
  const body = buildHookBody({ context, deliveryId, draft });
  if (!matchesSpec(hook.spec, body, context)) return;
  if (repeatsApproval(database, hook, draft)) return;
  enqueueDelivery(database, {
    bodyJson: JSON.stringify(body),
    deliveryId,
    eventId: draft.eventId,
    kind: draft.kind,
    now,
    webhookId: hook.id,
  });
};

const readOnce = (store: IngestStore, hook: ActiveHook, limit: number) =>
  store.reader.readPage({
    kinds: [...SOURCE_KINDS],
    limit,
    // A hook not read yet starts at its registration, so a prune past it reports the gap.
    since: hook.cursor === "" ? String(hook.startSequence) : hook.cursor,
  });

const oldestLost = (result: { readonly status: string }): string | undefined =>
  "oldest" in result && result.status === "cursor_reset_required"
    ? String(result.oldest)
    : undefined;

const pageOf = (
  result: Exclude<EventsReadResult, { status: "invalid_cursor" }>,
) => {
  const lostFrom = oldestLost(result);
  return {
    events: result.status === "ok" ? result.events : [],
    ...(lostFrom === undefined ? {} : { lostFrom }),
    next: result.next,
  };
};

const roomLeft = (store: IngestStore, webhookId: string) =>
  store.atLock((database) =>
    Math.min(PAGE_LIMIT, MAX_PENDING - countOpen(database, webhookId)),
  );

/**
 * Judges a page's events against the hook's notes. The hook judged every
 * event up to its mark before a cursor reset sent it back, so those move no
 * note.
 */
const judgeEvents = (
  database: DatabaseSync,
  hook: ActiveHook,
  page: {
    readonly after: bigint;
    readonly events: readonly EventEnvelope[];
    readonly now: string;
    readonly readSession: IngestStore["readSession"];
  },
): void => {
  const { after, events, now, readSession } = page;
  // The notes account for every event up to the page's start, also one a
  // first read skipped from a mark below the hook's registration.
  const through = foldRunningThrough(database, hook.id, after);
  events.forEach((event) => {
    const judged = BigInt(event.seq) <= through;
    enqueueEvent(database, hook, { event, judged, now, readSession });
    if (!judged) noteLifecycle(database, hook.id, event);
  });
  const last = events.at(-1);
  if (last !== undefined)
    advanceRunningThrough(database, hook.id, BigInt(last.seq));
};

/**
 * Writes a page and its cursor together. False when a user send filled the
 * queue since the read, or a prune since the read deleted the page's first
 * event: the cursor stays, and the next pass reads the page again or reports
 * the gap.
 */
const storePage = (
  database: DatabaseSync,
  hook: ActiveHook,
  page: {
    readonly after?: bigint;
    readonly events: readonly EventEnvelope[];
    readonly lostFrom?: string;
    readonly next: string;
    readonly now: string;
    readonly readSession: IngestStore["readSession"];
  },
): boolean => {
  const { id: webhookId } = hook;
  const { after, events, lostFrom, next, now, readSession } = page;
  // A removal that committed since the read leaves no note and no row behind.
  if (!isHookActive(database, webhookId)) return false;
  if (events.length > MAX_PENDING - countOpen(database, webhookId))
    return false;
  // The prune folded this hook's notes past those events, so judging them again would skip their stops.
  const first = events[0];
  if (first !== undefined && sequenceOfId(database, first.id) === undefined)
    return false;
  // A reset page holds no events; it keeps the notes, and an expired cursor's position seeds a hook with none.
  if (after !== undefined)
    judgeEvents(database, hook, { after, events, now, readSession });
  if (lostFrom !== undefined)
    noteGap(database, { now, oldest: lostFrom, webhookId });
  setCursor(database, { cursor: next, now, webhookId });
  return true;
};

const ingestPage = (
  store: IngestStore,
  hook: ActiveHook,
  pagesLeft: number,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.gen(function* () {
    const { id: webhookId } = hook;
    const room = yield* roomLeft(store, webhookId);
    // A hook at the cap keeps its cursor; the journal holds what it has not read.
    if (room <= 0) return;
    const { after, caughtUp, result } = yield* readOnce(store, hook, room);
    if (result.status === "invalid_cursor") {
      // The hook reads again from the oldest event; its notes and mark stay.
      yield* store.atLock((database, now) => {
        setCursor(database, { cursor: "", now, webhookId });
      });
      return;
    }
    const { next, ...page } = pageOf(result);
    const stored = yield* store.atLock((database, now) =>
      storePage(database, hook, {
        ...(after === undefined ? {} : { after }),
        next,
        now,
        readSession: store.readSession,
        ...page,
      }),
    );
    if (stored && !caughtUp && pagesLeft > 1)
      yield* ingestPage(store, { ...hook, cursor: next }, pagesLeft - 1);
  });

/**
 * Moves one hook's unread journal events into delivery rows, a page per write:
 * the rows and the new cursor commit together, so a crash re-reads a page and
 * the unique (hook, event) pair absorbs the repeat.
 */
export const ingestHook = (
  store: IngestStore,
  hook: ActiveHook,
): Effect.Effect<void, NodeRuntimeError> =>
  ingestPage(store, hook, MAX_PAGES_PER_TICK);
