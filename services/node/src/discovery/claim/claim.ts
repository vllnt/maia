import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  SESSION_DETACHED_ERROR_CODE,
  SESSION_READ_ONLY_ERROR_CODE,
  type SessionAttachmentChanged,
} from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Schema } from "effect";

import { canonicalJson, hash } from "../../canonical-json/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { sessionAttachmentAggregate } from "../../session/attachment/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  getAggregateRevision,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";

const CONFIRM_METHOD = "session.detach.confirm";

const attachmentSchema = Schema.Struct({
  executor: Schema.Literals([EXECUTOR_IDS.claudeCode, EXECUTOR_IDS.codex]),
  nativeId: Schema.String,
  writer: Schema.Literals(["maia", "external"]),
});

/** The native session a Session claims, and who sends its turns. */
export type SessionAttachment = typeof attachmentSchema.Type;

const claimSchema = Schema.Struct({
  ...attachmentSchema.fields,
  attachedBy: Schema.String,
  status: Schema.String,
});

/** A Session that never activated holds no runtime, as a stopped one does. */
const readClaim = (database: DatabaseSync, sessionId: string) => {
  const row = database
    .prepare(
      `SELECT adoption.executor AS executor, adoption.native_id AS nativeId,
         adoption.writer AS writer, adoption.command_id AS attachedBy,
         COALESCE(activation.status, 'stopped') AS status
       FROM session_adoptions AS adoption
       LEFT JOIN session_runtime_activations AS activation
         ON activation.session_id = adoption.session_id
       WHERE adoption.session_id = ?`,
    )
    .get(sessionId);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(claimSchema)(row);
};

const isDetached = (database: DatabaseSync, sessionId: string): boolean =>
  database
    .prepare("SELECT 1 FROM session_detachments WHERE session_id = ?")
    .get(sessionId) !== undefined;

const detached = () =>
  makeNodeRuntimeError(
    SESSION_DETACHED_ERROR_CODE,
    "The Session was detached from its native session; Maia no longer resumes it. Attach the native session again for a new Session.",
  );

/**
 * Why Maia may not launch this Session's runtime on its native session: a
 * detach released the claim, or another driver holds the writer's place. Read
 * from the claim alone; evidence in the runtime's own files is a later check.
 */
export const findClaimRefusal = (
  database: DatabaseSync,
  sessionId: string,
): NodeRuntimeError | undefined => {
  if (isDetached(database, sessionId)) return detached();
  return readClaim(database, sessionId)?.writer === "external"
    ? makeNodeRuntimeError(
        SESSION_READ_ONLY_ERROR_CODE,
        "Another driver holds this native session, so Maia shows it read-only and sends it no turn. Once it has ended there, detach the Session and attach the native session again.",
      )
    : undefined;
};

/** Maia's own runtime is down in these states, so no process of Maia's holds the native session. */
const AT_REST = new Set(["failed", "stopped"]);

/** The claim a detach would release: one that exists, on a Session at rest. */
export const readDetachableClaim = (
  database: DatabaseSync,
  sessionId: string,
) => {
  const claim = readClaim(database, sessionId);
  if (claim === undefined)
    throw isDetached(database, sessionId)
      ? detached()
      : makeNodeRuntimeError(
          "resource_not_found",
          "No attached native session: the Session is unknown or holds no claim.",
        );
  if (!AT_REST.has(claim.status))
    throw makeNodeRuntimeError(
      "storage_conflict",
      "Maia runs this Session; stop it with `maia session stop`, then detach.",
    );
  return claim;
};

export const attachmentOf = ({
  executor,
  nativeId,
  writer,
}: SessionAttachment): SessionAttachment => ({ executor, nativeId, writer });

type DetachChange = {
  readonly actorId: string;
  readonly commandId: string;
  readonly sessionId: string;
};

/** What a detach preview binds and its confirmation repeats: the actor, the command, the Session and the claim it releases. */
export const detachDigest = (
  change: DetachChange,
  attachment: SessionAttachment,
): string =>
  hash(
    canonicalJson({
      actorId: change.actorId,
      attachment: attachmentOf(attachment),
      commandId: change.commandId,
      method: CONFIRM_METHOD,
      sessionId: change.sessionId,
    }),
  );

export type DetachSessionInput = DetachChange & {
  readonly inputDigest: string;
  /** This Node's preview sealed the confirmation and has not expired; a replay needs neither. */
  readonly minted: boolean;
};

const identityOf = (input: DetachSessionInput) => ({
  actorId: input.actorId,
  commandId: input.commandId,
  method: CONFIRM_METHOD,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([
        "maia.session-detach/command/v1",
        input.actorId,
        input.commandId,
        input.sessionId,
        input.inputDigest,
      ]),
    )
    .digest("hex"),
});

type Claim = ReturnType<typeof readDetachableClaim>;

type Release = {
  readonly claim: Claim;
  readonly input: DetachSessionInput;
  readonly recordedAt: string;
};

const release = (
  database: DatabaseSync,
  { claim, input, recordedAt }: Release,
): void => {
  database
    .prepare(
      `INSERT INTO session_detachments(session_id, executor, native_id,
         writer, attached_by, command_id, detached_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.sessionId,
      claim.executor,
      claim.nativeId,
      claim.writer,
      claim.attachedBy,
      input.commandId,
      recordedAt,
    );
  database
    .prepare("DELETE FROM session_adoptions WHERE session_id = ?")
    .run(input.sessionId);
};

/** The command a detach commits: `session.detached` on the claim's own history, with its receipt on the Session. */
const detachCommand = (
  database: DatabaseSync,
  input: DetachSessionInput,
  claim: Claim,
) => {
  const aggregate = sessionAttachmentAggregate(input.sessionId);
  return {
    ...identityOf(input),
    ...aggregate,
    eventPayloadJson: JSON.stringify({
      holder: claim.writer,
      nativeId: claim.nativeId,
      reason: "detach",
      runtime: claim.executor,
      sessionId: input.sessionId,
    } satisfies SessionAttachmentChanged),
    eventType: "session.detached",
    expectedRevision: BigInt(getAggregateRevision(database, aggregate) ?? 0),
    resultJson: JSON.stringify({ attachment: attachmentOf(claim) }),
    targetId: input.sessionId,
    targetType: "session" as const,
  };
};

/**
 * Releases a Session's claim once: the detachment, the released claim, the
 * receipt and `session.detached` commit together, on the claim the preview
 * saw. A command ID already used returns its first receipt, even after the
 * preview expired. Nothing in the native session or the Session changes.
 */
export const detachSession = (
  database: DatabaseSync,
  input: DetachSessionInput,
  recordedAt: string,
): PersistedCommandResult => {
  const existing = findPersistedCommand(database, identityOf(input));
  if (existing !== undefined) return existing;
  const claim = readDetachableClaim(database, input.sessionId);
  if (!input.minted || input.inputDigest !== detachDigest(input, claim))
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The detach confirmation no longer matches its preview or has expired; preview again.",
    );
  return commitCommandWithMutation({
    database,
    input: detachCommand(database, input, claim),
    mutate: () => {
      release(database, { claim, input, recordedAt });
    },
    recordedAt,
  });
};

/** The claim a detach released, read back from its receipt so a replay answers as the first did. */
export const detachedAttachment = (
  persisted: PersistedCommandResult,
): SessionAttachment =>
  Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Struct({ attachment: attachmentSchema })),
  )(persisted.resultJson).attachment;
