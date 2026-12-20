import type {
  SessionHistoryMessage,
  SessionHistoryReadParameters,
  SessionHistoryReadResult,
  SessionHistorySearchParameters,
  SessionHistorySearchResult,
} from "@maiaos/protocol";
import {
  EXECUTOR_IDS,
  MAX_HISTORY_PAGE_SIZE,
  VENDOR_EXECUTOR_IDS,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import {
  claudeHistoryMessage,
  claudeToolOutcomes,
  codexHistoryMessage,
} from "./history.js";
import type { DiscoveryServices, NativeExecutor } from "./native-session.js";

/** What a history read reads: the vendor transcripts and the Session's record. */
export type HistoryServices = {
  readonly claude: Pick<DiscoveryServices["claude"], "messages">;
  readonly codex: Pick<DiscoveryServices["codex"], "items">;
  readonly database: Pick<
    DiscoveryServices["database"],
    "readSessionNativeIdentity" | "readSessionTurnKeys"
  >;
};

/** The account folder a read opens. */
type ConfigRoot = Parameters<HistoryServices["codex"]["items"]>[1];

/** The native session behind a Session, and the account it runs on. */
type NativeIdentity = NonNullable<
  Effect.Success<
    ReturnType<HistoryServices["database"]["readSessionNativeIdentity"]>
  >
>;

/** A Maia turn of the Session and the executor's own key for it, when it kept one. */
type TurnKey = {
  readonly dispatching?: true;
  readonly handoffFrom?: string;
  readonly nativeTurnId?: string;
  readonly turnId: string;
};

/** The native key of the turn that may carry a handoff, and the source the Node recorded for it. */
type Handoff = { readonly from: string; readonly key: string };

/** The Session's turns as a read names them. */
type Keyed = {
  /** The turn a read may name before the Node saves its native key; see `dispatchingOf`. */
  readonly dispatching?: Dispatching;
  /** The Session's first message, which alone may carry a handoff; absent for any other Session. */
  readonly handoff?: Handoff;
  /** The Maia turn of each native key; empty for a native session Maia does not hold. */
  readonly turns: ReadonlyMap<string, string>;
};

type Target = {
  /** The account folder the read opens, and no other. */
  readonly configRoot: ConfigRoot;
  readonly executor: NativeExecutor;
  /**
   * Reads the Session's turn keys. A Codex read runs it after it takes the
   * items, so a turn whose items it holds is at least dispatching in the keys.
   */
  readonly keyed: Effect.Effect<Keyed, NodeRuntimeError>;
  readonly nativeId: string;
};

const unsupported = (message: string) =>
  Effect.fail(makeNodeRuntimeError("configuration_invalid", message));

/**
 * The folder a Session's transcript lives in: its own account's. A gateway
 * account keeps each Session's transcript apart, so it refuses.
 */
const accountRoot = ({
  account,
}: NativeIdentity): Effect.Effect<ConfigRoot, NodeRuntimeError> =>
  account.kind === "gateway"
    ? unsupported(
        "History reads do not support a Session on a gateway account.",
      )
    : Effect.succeed(account);

/** The vendor CLI whose transcript a read opens; every other harness keeps none Maia reads. */
const vendorExecutor = ({
  executor,
}: NativeIdentity): Effect.Effect<NativeExecutor, NodeRuntimeError> => {
  const vendor = VENDOR_EXECUTOR_IDS.find((id) => id === executor);
  return vendor === undefined
    ? unsupported(
        `History reads support Claude Code and Codex Sessions; this Session runs ${executor}.`,
      )
    : Effect.succeed(vendor);
};

type Page = { readonly limit: number; readonly offset: number };

/**
 * The Maia turn of each native key a transcript carries, as the Node kept it
 * when the turn started: the UUID of the person message that started the
 * turn for Claude Code, the ID Codex gave the turn for Codex.
 */
const turnsByKey = (keys: readonly TurnKey[]): ReadonlyMap<string, string> =>
  new Map(
    keys.flatMap(({ nativeTurnId, turnId }): [string, string][] =>
      nativeTurnId === undefined ? [] : [[nativeTurnId, turnId]],
    ),
  );

/** A dispatched turn waiting on its native key, and the key the Node saved for the turn before it. */
type Dispatching = { readonly afterKey: string; readonly turnId: string };

/**
 * The Session's dispatched turn waiting on its native key (the database holds
 * at most one active turn per Session), when the turn before it has a saved
 * key. A turn between them that ended without its key, such as one a person
 * interrupted while it dispatched, may have left items under a key the Node
 * never learned, so the read names none.
 */
const dispatchingOf = (keys: readonly TurnKey[]): Dispatching | undefined => {
  const index = keys.findIndex(({ dispatching }) => dispatching === true);
  if (index < 1) return undefined;
  const afterKey = keys[index - 1]?.nativeTurnId;
  const turnId = keys[index]?.turnId;
  return afterKey === undefined || turnId === undefined
    ? undefined
    : { afterKey, turnId };
};

const handoffOf = (keys: readonly TurnKey[]): Handoff | undefined => {
  const first = keys.find(({ handoffFrom }) => handoffFrom !== undefined);
  return first?.handoffFrom === undefined || first.nativeTurnId === undefined
    ? undefined
    : { from: first.handoffFrom, key: first.nativeTurnId };
};

const keyedOf = (keys: readonly TurnKey[]): Keyed => {
  const dispatching = dispatchingOf(keys);
  const handoff = handoffOf(keys);
  return {
    ...(dispatching === undefined ? {} : { dispatching }),
    ...(handoff === undefined ? {} : { handoff }),
    turns: turnsByKey(keys),
  };
};

const sessionTarget = Effect.fn("Discovery.sessionHistoryTarget")(function* (
  services: HistoryServices,
  sessionId: string,
): Effect.fn.Return<Target, NodeRuntimeError> {
  const identity =
    yield* services.database.readSessionNativeIdentity(sessionId);
  if (identity?.nativeId === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "resource_not_found",
        "The Session has no native Claude Code or Codex session yet.",
      ),
    );
  const configRoot = yield* accountRoot(identity);
  const executor = yield* vendorExecutor(identity);
  return {
    configRoot,
    executor,
    keyed: services.database
      .readSessionTurnKeys(sessionId)
      .pipe(Effect.map(keyedOf)),
    nativeId: identity.nativeId,
  };
});

const historyTarget = (
  services: HistoryServices,
  target: SessionHistoryReadParameters["target"],
): Effect.Effect<Target, NodeRuntimeError> =>
  target.kind === "native"
    ? Effect.succeed({
        configRoot: { kind: "system-default" },
        executor: target.executor,
        keyed: Effect.succeed({ turns: new Map() }),
        nativeId: target.nativeId,
      })
    : sessionTarget(services, target.sessionId);

/** Maps each entry in order, naming the Maia turn its native key belongs to. */
const mapped = <TEntry>(
  entries: readonly TEntry[],
  context: {
    readonly key: (entry: TEntry) => string | undefined;
    readonly map: (
      index: number,
      entry: TEntry,
    ) => SessionHistoryMessage | undefined;
    readonly offset: number;
    readonly turns: ReadonlyMap<string, string>;
  },
): readonly SessionHistoryMessage[] =>
  entries.flatMap((entry, position) => {
    const message = context.map(context.offset + position, entry);
    if (message === undefined) return [];
    const key = context.key(entry);
    const turnId = key === undefined ? undefined : context.turns.get(key);
    return [turnId === undefined ? message : { ...message, turnId }];
  });

type ClaudeEntries = Effect.Success<
  ReturnType<HistoryServices["claude"]["messages"]>
>;

/**
 * Names the turn of each reply and tool after a user message that names
 * one, up to the next user message: Claude's transcript keys the turn's
 * prompt alone. A user message without a turn, such as a steer, ends it.
 */
const withinTurns = (
  messages: readonly SessionHistoryMessage[],
): readonly SessionHistoryMessage[] => {
  let turnId: string | undefined;
  return messages.map((message) => {
    if (message.role === "user") {
      ({ turnId } = message);
      return message;
    }
    return turnId === undefined || message.turnId !== undefined
      ? message
      : { ...message, turnId };
  });
};

const claudeMessages = (
  entries: ClaudeEntries,
  keyed: Keyed,
  offset: number,
) => {
  const outcomes = claudeToolOutcomes(entries);
  return withinTurns(
    mapped(entries, {
      key: ({ uuid }) => uuid,
      map: (index, entry) =>
        claudeHistoryMessage(index, entry, {
          outcomes,
          ...(entry.uuid === keyed.handoff?.key
            ? { handoffFrom: keyed.handoff.from }
            : {}),
        }),
      offset,
      turns: keyed.turns,
    }),
  );
};

/** The SDK pages Claude transcripts itself. */
const claudePage = (services: HistoryServices, target: Target, page: Page) =>
  target.keyed.pipe(
    Effect.flatMap((keyed) =>
      services.claude.messages(target.nativeId, page, target.configRoot).pipe(
        Effect.map((entries) => ({
          messages: claudeMessages(entries, keyed, page.offset),
          more: entries.length === page.limit,
        })),
      ),
    ),
  );

/** Take one snapshot, so a search neither parses the whole file per page
 * nor mixes pages from different versions of a transcript. */
const claudeHistory = (services: HistoryServices, target: Target) =>
  target.keyed.pipe(
    Effect.flatMap((keyed) =>
      services.claude.messages(target.nativeId, {}, target.configRoot).pipe(
        Effect.map((entries) => ({ limit, offset }: Page) => ({
          messages: claudeMessages(
            entries.slice(offset, offset + limit),
            keyed,
            offset,
          ),
          more: offset + limit < entries.length,
        })),
      ),
    ),
  );

type CodexItems = Effect.Success<ReturnType<HistoryServices["codex"]["items"]>>;

/**
 * The Maia turn of each native key, with the dispatched turn on the key Codex
 * wrote before the Node saved it: Codex writes a turn's items before it
 * answers the turn's start, and that answer alone gives the Node the key. The
 * read names that turn when its items are the thread's last and carry one key
 * the Node does not know, right after the items of the turn before it, and in
 * no other case: any other unknown key, such as a native session's turns from
 * before Maia, stays unnamed. Once the Node saves the key, the read names the
 * same turn through it.
 */
const withDispatching = (
  items: CodexItems,
  { dispatching, turns }: Keyed,
): ReadonlyMap<string, string> => {
  if (dispatching === undefined) return turns;
  const lastKnown = items.findLastIndex(
    ({ turnId }) => turnId !== undefined && turns.has(turnId),
  );
  // The last item with a known key belongs to the turn right before.
  if (items[lastKnown]?.turnId !== dispatching.afterKey) return turns;
  const unknown = new Set(
    items.slice(lastKnown + 1).map(({ turnId }) => turnId),
  );
  const [key] = unknown;
  return unknown.size === 1 && key !== undefined
    ? new Map([...turns, [key, dispatching.turnId]])
    : turns;
};

/** The pages of a Codex thread's items, each naming the Maia turns it can. */
const codexPages = (items: CodexItems, keyed: Keyed) => {
  /** The first item of the handoff's turn: the message it started with. */
  const { handoff } = keyed;
  const turns = withDispatching(items, keyed);
  const first =
    handoff === undefined
      ? -1
      : items.findIndex(({ turnId }) => turnId === handoff.key);
  return (page: Page) => ({
    messages: mapped(items.slice(page.offset, page.offset + page.limit), {
      key: ({ turnId }) => turnId,
      map: (index, { item }) =>
        codexHistoryMessage(
          index,
          item,
          index === first ? handoff?.from : undefined,
        ),
      offset: page.offset,
      turns,
    }),
    more: page.offset + page.limit < items.length,
  });
};

/**
 * Codex returns the thread's items; Maia keeps the requested slice. The read
 * takes the turn keys after the items: keys taken first could miss a turn the
 * scheduler dispatched, and Codex wrote items for, while the read took them.
 */
const codexHistory = (services: HistoryServices, target: Target) =>
  services.codex
    .items(target.nativeId, target.configRoot)
    .pipe(
      Effect.flatMap((items) =>
        target.keyed.pipe(Effect.map((keyed) => codexPages(items, keyed))),
      ),
    );

/**
 * One bounded page of a native session's past messages, read through the
 * vendor and returned without storage, logs or telemetry. A Session's
 * message names its Maia turn when the Node can tell it.
 */
export const readSessionHistory = Effect.fn("Discovery.readHistory")(function* (
  services: HistoryServices,
  parameters: SessionHistoryReadParameters,
): Effect.fn.Return<SessionHistoryReadResult, NodeRuntimeError> {
  const target = yield* historyTarget(services, parameters.target);
  const page = { limit: parameters.limit, offset: parameters.offset ?? 0 };
  const read =
    target.executor === EXECUTOR_IDS.claudeCode
      ? yield* claudePage(services, target, page)
      : (yield* codexHistory(services, target))(page);
  return {
    executor: target.executor,
    messages: read.messages,
    method: "session.history.read" as const,
    nativeId: target.nativeId,
    ...(read.more ? { nextOffset: page.offset + page.limit } : {}),
    offset: page.offset,
  };
});

type SearchMatch = SessionHistorySearchResult["matches"][number];

const excerptOf = (
  message: SessionHistoryMessage,
  match: string,
  start: number,
): SearchMatch => ({
  after: message.text.slice(start + match.length, start + match.length + 60),
  before: message.text.slice(Math.max(0, start - 60), start),
  match,
  messageIndex: message.index,
  start,
});

type RecordMatch = (
  message: SessionHistoryMessage,
  match: string,
  index: number,
) => void;

const collectMatches = (
  messages: readonly SessionHistoryMessage[],
  literal: RegExp,
  record: RecordMatch,
) => {
  messages.forEach((message) => {
    // The conversation renders a compaction marker without its summary.
    if (message.role === "compaction") return;
    [...message.text.matchAll(literal)].forEach(({ 0: match, index }) => {
      record(message, match, index);
    });
  });
};

type HistoryPage = {
  messages: readonly SessionHistoryMessage[];
  more: boolean;
};

const countMatches = (
  read: (page: Page) => HistoryPage,
  literal: RegExp,
  { limit, offset }: { readonly limit: number; readonly offset: number },
) => {
  const matches: SearchMatch[] = [];
  let total = 0;
  let more = true;
  let startAt = 0;
  const scanPage = () =>
    read({ limit: MAX_HISTORY_PAGE_SIZE, offset: startAt });
  const record: RecordMatch = (message, match, index) => {
    if (total >= offset && matches.length < limit)
      matches.push(excerptOf(message, match, index));
    total += 1;
  };
  return Effect.whileLoop({
    body: () => Effect.yieldNow.pipe(Effect.map(scanPage)),
    step: (page) => {
      collectMatches(page.messages, literal, record);
      more = page.more;
      startAt += MAX_HISTORY_PAGE_SIZE;
    },
    while: () => more,
  }).pipe(Effect.map(() => ({ matches, total })));
};

/** Counts occurrences in transcript order and returns the requested page. */
export const searchSessionHistory = Effect.fn("Discovery.searchHistory")(
  function* (
    services: HistoryServices,
    { limit, offset = 0, query, sessionId }: SessionHistorySearchParameters,
  ): Effect.fn.Return<SessionHistorySearchResult, NodeRuntimeError> {
    const target = yield* sessionTarget(services, sessionId);
    const read =
      target.executor === EXECUTOR_IDS.codex
        ? yield* codexHistory(services, target)
        : yield* claudeHistory(services, target);
    const literal = new RegExp(
      query.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&"),
      "giu",
    );
    const result = yield* countMatches(read, literal, { limit, offset });
    return { ...result, method: "session.history.search", offset, sessionId };
  },
);
