import {
  type Session,
  type SessionAdoptConfirmParameters,
  type SessionAdoptConfirmResult,
  sessionAdoptConfirmResultSchema,
  type SessionAdoptPreviewResult,
  sessionAdoptPreviewResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  type DiscoveryServices,
  readNativeSession,
  refused,
  requireEnded,
} from "../sessions/index.js";

import { admitHostAdoption, hostAdoptionOf } from "./host.js";
import { managerAdoptionOf } from "./manager.js";
import { requireUnclaimed } from "./preview.js";
import {
  confirmationOf,
  readStoredPreview,
  replayConfirmation,
  requireUnexpired,
} from "./stored-preview.js";

const METHOD = "session.adopt.confirm";

const parseResult = (value: unknown) =>
  sessionAdoptConfirmResultSchema.parse(value);

/** The Workspace checkout and the account the preview bound, unchanged. */
const requireSameBinding = Effect.fn("Discovery.requireSameBinding")(function* (
  services: DiscoveryServices,
  preview: SessionAdoptPreviewResult,
) {
  const target = yield* services.database.readAdoptionTarget(
    preview.workspaceId,
  );
  const connection = yield* services.database.readSystemDefaultConnection(
    preview.executor,
  );
  if (
    target?.checkoutPath !== preview.workingDirectory ||
    connection?.connectionId !== preview.connectionId ||
    !connection.enabled
  )
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        "The Workspace or account changed after the preview; preview again.",
      ),
    );
});

/**
 * Liveness, the claim and the binding again, now: the preview may be minutes
 * old. A claim another driver writes needs a session that still exists, not
 * an ended one: Maia sends it no turn.
 */
const recheck = Effect.fn("Discovery.recheckAdoption")(function* (
  services: DiscoveryServices,
  preview: SessionAdoptPreviewResult,
) {
  const now = yield* requireUnexpired(preview.expiresAt);
  yield* admitHostAdoption(services, preview);
  yield* requireSameBinding(services, preview);
  yield* requireUnclaimed(services, preview);
  const native = yield* readNativeSession(services, { ...preview, now });
  if (native === undefined)
    return yield* Effect.fail(
      refused("The native session disappeared after the preview."),
    );
  if (preview.writer !== "external")
    yield* requireEnded(native, preview.attestEnded);
});

/** The writer a preview bound; one stored before previews named a writer has none, which reads as Maia. */
const writerOf = ({ writer }: SessionAdoptPreviewResult) =>
  writer === undefined ? {} : { writer };

/** The result kept with the receipt; a replay answers with it. */
const resultOf = (preview: SessionAdoptPreviewResult, session: Session) => ({
  actorId: preview.actorId,
  adoption: {
    connectionId: preview.connectionId,
    executor: preview.executor,
    nativeId: preview.nativeId,
    workingDirectory: preview.workingDirectory,
    workingDirectoryOrigin: preview.workingDirectoryOrigin,
    ...writerOf(preview),
  },
  commandId: preview.commandId,
  inputDigest: preview.inputDigest,
  session,
});

const commit = (
  services: DiscoveryServices,
  preview: SessionAdoptPreviewResult,
) =>
  services.database
    .confirmAdoption({
      actorId: preview.actorId,
      claim: { executor: preview.executor, nativeId: preview.nativeId },
      commandId: preview.commandId,
      connectionId: preview.connectionId,
      ...hostAdoptionOf(preview),
      ...managerAdoptionOf(preview),
      previewId: preview.previewId,
      requestDigest: preview.inputDigest.slice("sha256:".length),
      result: (session) => resultOf(preview, session),
      workingDirectory: preview.workingDirectory,
      workingDirectoryOrigin: preview.workingDirectoryOrigin,
      workspaceId: preview.workspaceId,
      ...writerOf(preview),
    })
    .pipe(
      Effect.flatMap((persisted) =>
        confirmationOf(persisted, {
          commandId: preview.commandId,
          method: METHOD,
          parse: parseResult,
        }),
      ),
    );

/**
 * Commits a previewed adoption once: Maia rechecks liveness and the claim,
 * then the Session, its stopped activation on the native identity, the claim
 * and the receipt commit together. A repeat replays the receipt.
 */
export const confirmAdoption = Effect.fn("Discovery.confirmAdoption")(
  function* (
    services: DiscoveryServices,
    actorId: string,
    parameters: SessionAdoptConfirmParameters,
  ): Effect.fn.Return<SessionAdoptConfirmResult, NodeRuntimeError> {
    const { preview, state } = yield* readStoredPreview(services, {
      actorId,
      kind: "adopt",
      parse: (value) => sessionAdoptPreviewResultSchema.parse(value),
      previewId: parameters.previewId,
    });
    if (
      parameters.inputDigest !== undefined &&
      parameters.inputDigest !== preview.inputDigest
    )
      return yield* Effect.fail(
        refused("The stored preview differs from the one the caller holds."),
      );
    if (state === "confirmed") {
      const replayed = yield* replayConfirmation(services, {
        ...preview,
        method: METHOD,
        parse: parseResult,
      });
      if (replayed !== undefined) return replayed;
    }
    yield* recheck(services, preview);
    return yield* commit(services, preview);
  },
);
