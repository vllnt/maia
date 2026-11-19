import type {
  SessionHistoryMessage,
  SessionHistoryReadParameters,
  SessionHistoryReadResult,
} from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import { claudeHistoryMessage, codexHistoryMessage } from "./history.js";
import type { DiscoveryServices, NativeExecutor } from "./native-session.js";

type Target = {
  readonly executor: NativeExecutor;
  readonly nativeId: string;
};

type Page = { readonly limit: number; readonly offset: number };

const historyTarget = Effect.fn("Discovery.historyTarget")(function* (
  services: DiscoveryServices,
  target: SessionHistoryReadParameters["target"],
): Effect.fn.Return<Target, NodeRuntimeError> {
  if (target.kind === "native")
    return { executor: target.executor, nativeId: target.nativeId };
  const identity = yield* services.database.readSessionNativeIdentity(
    target.sessionId,
  );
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
  return { executor: identity.executor, nativeId: identity.nativeId };
});

const mapped = <TEntry>(
  entries: readonly TEntry[],
  offset: number,
  map: (index: number, entry: TEntry) => SessionHistoryMessage | undefined,
): readonly SessionHistoryMessage[] =>
  entries.flatMap((entry, position) => {
    const message = map(offset + position, entry);
    return message === undefined ? [] : [message];
  });

/** The SDK pages Claude transcripts itself. */
const claudePage = (
  services: DiscoveryServices,
  nativeId: string,
  page: Page,
) =>
  services.claude.messages(nativeId, page).pipe(
    Effect.map((entries) => ({
      messages: mapped(entries, page.offset, claudeHistoryMessage),
      more: entries.length === page.limit,
    })),
  );

/** Codex returns the thread's items; Maia keeps the requested slice. */
const codexPage = (services: DiscoveryServices, nativeId: string, page: Page) =>
  services.codex.items(nativeId).pipe(
    Effect.map((items) => ({
      messages: mapped(
        items.slice(page.offset, page.offset + page.limit),
        page.offset,
        codexHistoryMessage,
      ),
      more: page.offset + page.limit < items.length,
    })),
  );

/**
 * One bounded page of a native session's past messages, read through the
 * vendor and returned without storage, logs or telemetry.
 */
export const readSessionHistory = Effect.fn("Discovery.readHistory")(function* (
  services: DiscoveryServices,
  parameters: SessionHistoryReadParameters,
): Effect.fn.Return<SessionHistoryReadResult, NodeRuntimeError> {
  const { executor, nativeId } = yield* historyTarget(
    services,
    parameters.target,
  );
  const page = { limit: parameters.limit, offset: parameters.offset ?? 0 };
  const read =
    executor === EXECUTOR_IDS.claudeCode
      ? yield* claudePage(services, nativeId, page)
      : yield* codexPage(services, nativeId, page);
  return {
    executor,
    messages: read.messages,
    method: "session.history.read" as const,
    nativeId,
    ...(read.more ? { nextOffset: page.offset + page.limit } : {}),
    offset: page.offset,
  };
});
