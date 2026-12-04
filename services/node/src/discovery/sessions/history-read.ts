import type {
  SessionHistoryMessage,
  SessionHistoryReadParameters,
  SessionHistoryReadResult,
} from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";

import { claudeTurnMessageId } from "../../harness/claude/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ClaudeSessionStore, CodexThreadStore } from "../sources/index.js";
import type {
  DiscoveryDatabaseOperations,
  SessionTurnKey,
} from "../storage/index.js";

import { claudeHistoryMessage, codexHistoryMessage } from "./history.js";
import type { NativeExecutor } from "./native-session.js";

/** What a history read reads: the vendor transcripts and the Session's record. */
export type HistoryServices = {
  readonly claude: Pick<ClaudeSessionStore, "messages">;
  readonly codex: Pick<CodexThreadStore, "items">;
  readonly database: Pick<
    DiscoveryDatabaseOperations,
    "readSessionNativeIdentity" | "readSessionTurnKeys"
  >;
};

type Target = {
  readonly executor: NativeExecutor;
  readonly nativeId: string;
  /** The Maia turn of each native key; empty for a native session Maia does not hold. */
  readonly turns: ReadonlyMap<string, string>;
};

type Page = { readonly limit: number; readonly offset: number };

/**
 * The Maia turn of each native key a transcript carries: the UUID of the
 * person message that started the turn for Claude Code, the ID Codex gave
 * the turn for Codex.
 */
const turnsByKey = (
  executor: NativeExecutor,
  keys: readonly SessionTurnKey[],
): ReadonlyMap<string, string> =>
  new Map(
    keys.flatMap(({ nativeTurnId, turnId }): [string, string][] => {
      if (executor === EXECUTOR_IDS.claudeCode)
        return [[claudeTurnMessageId(turnId), turnId]];
      return nativeTurnId === undefined ? [] : [[nativeTurnId, turnId]];
    }),
  );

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
  if (!identity.systemDefault)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "History reads support Sessions on a system-default account.",
      ),
    );
  const keys = yield* services.database.readSessionTurnKeys(sessionId);
  return {
    executor: identity.executor,
    nativeId: identity.nativeId,
    turns: turnsByKey(identity.executor, keys),
  };
});

const historyTarget = (
  services: HistoryServices,
  target: SessionHistoryReadParameters["target"],
): Effect.Effect<Target, NodeRuntimeError> =>
  target.kind === "native"
    ? Effect.succeed({
        executor: target.executor,
        nativeId: target.nativeId,
        turns: new Map(),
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

/** The SDK pages Claude transcripts itself. */
const claudePage = (services: HistoryServices, target: Target, page: Page) =>
  services.claude.messages(target.nativeId, page).pipe(
    Effect.map((entries) => ({
      messages: mapped(entries, {
        key: ({ uuid }) => uuid,
        map: claudeHistoryMessage,
        offset: page.offset,
        turns: target.turns,
      }),
      more: entries.length === page.limit,
    })),
  );

/** Codex returns the thread's items; Maia keeps the requested slice. */
const codexPage = (services: HistoryServices, target: Target, page: Page) =>
  services.codex.items(target.nativeId).pipe(
    Effect.map((items) => ({
      messages: mapped(items.slice(page.offset, page.offset + page.limit), {
        key: ({ turnId }) => turnId,
        map: (index, { item }) => codexHistoryMessage(index, item),
        offset: page.offset,
        turns: target.turns,
      }),
      more: page.offset + page.limit < items.length,
    })),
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
      : yield* codexPage(services, target, page);
  return {
    executor: target.executor,
    messages: read.messages,
    method: "session.history.read" as const,
    nativeId: target.nativeId,
    ...(read.more ? { nextOffset: page.offset + page.limit } : {}),
    offset: page.offset,
  };
});
