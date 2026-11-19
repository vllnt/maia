import { EXECUTOR_IDS, type VendorExecutorId } from "@maiaos/protocol";
import { Clock, Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  type DiscoveryServices,
  readNativeSession,
  refused,
} from "../sessions/index.js";
import { readLiveClaudeSessions } from "../sources/index.js";

import { requireResumeLaunchRoot } from "./host.js";

/** Every pid record read, so the absence of one is evidence. */
const claudeRecordsReadable = (services: DiscoveryServices) =>
  services.claudeConfigRoot === undefined
    ? Effect.succeed(false)
    : readLiveClaudeSessions(
        services.fileSystem,
        services.claudeConfigRoot,
      ).pipe(Effect.map((records) => records.complete));

const next =
  "Close it there, then run `maia session resume` again; Maia resumes a native session that nothing else runs.";

const requireClaudeRecords = Effect.fn("Discovery.requireClaudeRecords")(
  function* (
    services: DiscoveryServices,
    executor: VendorExecutorId,
  ): Effect.fn.Return<void, NodeRuntimeError> {
    if (
      executor === EXECUTOR_IDS.claudeCode &&
      !(yield* claudeRecordsReadable(services))
    )
      return yield* Effect.fail(
        refused(
          `Maia cannot read Claude Code's session records, so it cannot rule out another client. ${next}`,
        ),
      );
  },
);

/**
 * Two clients resuming one native session corrupt it, so every resume of an
 * adopted Session reads the native session's liveness again, as adoption's
 * confirmation does. Live, or evidence Maia cannot read, refuses; recent
 * activity does not, since Maia's own last turn is recent activity. Codex
 * keeps no liveness Maia can read; the person who adopted it attested that.
 */
export const requireAdoptedSessionResumable = Effect.fn(
  "Discovery.requireAdoptedSessionResumable",
)(function* (
  services: DiscoveryServices,
  sessionId: string,
): Effect.fn.Return<void, NodeRuntimeError> {
  const adoption = yield* services.database.readSessionAdoption(sessionId);
  if (adoption === undefined) return;
  yield* requireResumeLaunchRoot(services, adoption);
  const native = yield* readNativeSession(services, {
    ...adoption,
    now: yield* Clock.currentTimeMillis,
  });
  if (native === undefined)
    return yield* Effect.fail(
      refused(`Maia cannot read the adopted native session. ${next}`),
    );
  if (native.liveness === "live")
    return yield* Effect.fail(
      refused(
        `Another client runs the adopted native session (${native.livenessEvidence}). ${next}`,
      ),
    );
  yield* requireClaudeRecords(services, adoption.executor);
});

/**
 * The guard the Session activation boundary runs for a host Session, bound to
 * the Node's discovery services; none without discovery, which fails closed.
 */
export const adoptionGuardOf = (
  discovery: Omit<DiscoveryServices, "database"> | undefined,
  database: DiscoveryServices["database"],
) =>
  discovery === undefined
    ? {}
    : {
        adoptionGuard: (sessionId: string) =>
          requireAdoptedSessionResumable({ ...discovery, database }, sessionId),
      };
