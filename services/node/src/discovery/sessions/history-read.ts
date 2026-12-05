import type {
  SessionHistoryMessage,
  SessionHistoryReadParameters,
  SessionHistoryReadResult,
} from "@maiaos/protocol";
import { EXECUTOR_IDS, VENDOR_EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import { claudeHistoryMessage, codexHistoryMessage } from "./history.js";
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
  readonly handoffFrom?: string;
  readonly nativeTurnId?: string;
  readonly turnId: string;
};

/** The native key of the turn that may carry a handoff, and the source the Node recorded for it. */
type Handoff = { readonly from: string; readonly key: string };

type Target = {
  /** The account folder the read opens, and no other. */
  readonly configRoot: ConfigRoot;
  readonly executor: NativeExecutor;
  /** The Session's first message, which alone may carry a handoff; absent for any other Session. */
  readonly handoff?: Handoff;
  readonly nativeId: string;
  /** The Maia turn of each native key; empty for a native session Maia does not hold. */
  readonly turns: ReadonlyMap<string, string>;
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

const handoffOf = (keys: readonly TurnKey[]): Handoff | undefined => {
  const first = keys.find(({ handoffFrom }) => handoffFrom !== undefined);
  return first?.handoffFrom === undefined || first.nativeTurnId === undefined
    ? undefined
    : { from: first.handoffFrom, key: first.nativeTurnId };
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
  const keys = yield* services.database.readSessionTurnKeys(sessionId);
  const handoff = handoffOf(keys);
  return {
    configRoot,
    executor,
    ...(handoff === undefined ? {} : { handoff }),
    nativeId: identity.nativeId,
    turns: turnsByKey(keys),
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
  services.claude.messages(target.nativeId, page, target.configRoot).pipe(
    Effect.map((entries) => ({
      messages: mapped(entries, {
        key: ({ uuid }) => uuid,
        map: (index, entry) =>
          claudeHistoryMessage(
            index,
            entry,
            entry.uuid === target.handoff?.key
              ? target.handoff.from
              : undefined,
          ),
        offset: page.offset,
        turns: target.turns,
      }),
      more: entries.length === page.limit,
    })),
  );

/** Codex returns the thread's items; Maia keeps the requested slice. */
const codexPage = (services: HistoryServices, target: Target, page: Page) =>
  services.codex.items(target.nativeId, target.configRoot).pipe(
    Effect.map((items) => {
      /** The first item of the handoff's turn: the message it started with. */
      const { handoff, turns } = target;
      const first =
        handoff === undefined
          ? -1
          : items.findIndex(({ turnId }) => turnId === handoff.key);
      return {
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
      };
    }),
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
