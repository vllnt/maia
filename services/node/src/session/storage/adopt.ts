import type { DatabaseSync } from "node:sqlite";

import {
  ALREADY_ADOPTED_ERROR_CODE,
  type Session,
  type SessionAttachmentChanged,
  type SessionCreateParameters,
  type SessionWriter,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  appendDerivedEvent,
  commitCommandWithMutation,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import { sessionAttachmentAggregate } from "../attachment/index.js";

import {
  makeSession,
  persistSessionAndMailbox,
  readWorkspaceSnapshot,
  withManagerTitle,
} from "./create/index.js";
import {
  projectStoredSession,
  type StoredSession,
} from "./projection/index.js";
import {
  SESSION_AGGREGATE_TYPE,
  sessionRuntimeProfile,
} from "./record/index.js";

/** Native session identities Maia never adopts twice. */
export type NativeSessionClaim = {
  readonly executor: SessionAttachmentChanged["runtime"];
  readonly nativeId: string;
};

export type AdoptSessionInput = {
  readonly actorId: string;
  readonly claim: NativeSessionClaim;
  readonly commandId: string;
  readonly connectionId: string;
  /** Runs inside the adoption's transaction, such as using up its preview. */
  readonly consume: () => void;
  /** Host authority and its permission mode, fixed for the Session's life (D-198). */
  readonly hostAuthority?: true;
  /** Labels, role and title, as `session.create` takes them: a manager claims its slot (D-201). */
  readonly labels?: SessionCreateParameters["labels"];
  readonly permission?: NonNullable<SessionCreateParameters["permission"]>;
  readonly requestDigest: string;
  /** The rest of the confirmation result, kept with the receipt for replay. */
  readonly result: (session: Session) => Record<string, unknown>;
  readonly role?: SessionCreateParameters["role"];
  /** An explicit title wins over a manager's default. */
  readonly title?: SessionCreateParameters["title"];
  readonly workingDirectory: string;
  readonly workingDirectoryOrigin: "original" | "relocated";
  readonly workspaceId: string;
  /** Who sends the native session's turns; absent means Maia, the ended case. */
  readonly writer?: SessionWriter;
};

const claimRowSchema = Schema.Struct({ sessionId: Schema.String });

/** The Maia Session that adopted a native session, if one did. */
export const findSessionAdoption = (
  database: DatabaseSync,
  claim: NativeSessionClaim,
): string | undefined => {
  const row = database
    .prepare(
      `SELECT session_id AS sessionId FROM session_adoptions
       WHERE executor = ? AND native_id = ?`,
    )
    .get(claim.executor, claim.nativeId);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(claimRowSchema)(row).sessionId;
};

/** The creation fields a host-authority adoption carries; none for a sandboxed one. */
const hostParameters = (input: AdoptSessionInput) =>
  input.hostAuthority === true
    ? {
        hostAuthority: true as const,
        ...(input.permission === undefined
          ? {}
          : { permission: input.permission }),
      }
    : {};

/** The creation fields an adoption shares with `session.create`: host authority, labels, role and title. */
const adoptionParameters = (
  input: AdoptSessionInput,
): SessionCreateParameters => ({
  commandId: input.commandId,
  expectedRevision: "0",
  ...hostParameters(input),
  ...(input.labels === undefined ? {} : { labels: input.labels }),
  ...(input.role === undefined ? {} : { role: input.role }),
  ...(input.title === undefined ? {} : { title: input.title }),
  workspaceId: input.workspaceId,
});

const adoptedSession = (
  database: DatabaseSync,
  input: AdoptSessionInput,
  recordedAt: string,
): StoredSession => {
  const workspace = readWorkspaceSnapshot(database, input.workspaceId);
  return {
    ...makeSession({
      executor: {
        connectionId: input.connectionId,
        kind: input.claim.executor,
      },
      parameters: withManagerTitle(
        database,
        { parameters: adoptionParameters(input) },
        workspace.projectId,
      ),
      recordedAt,
      workspace,
    }),
    state: "stopped",
  };
};

type AdoptionWrite = {
  readonly database: DatabaseSync;
  readonly input: AdoptSessionInput;
  readonly recordedAt: string;
  readonly session: StoredSession;
};

/**
 * A stopped activation on the native identity: `session resume` reopens it,
 * and Codex or Claude Code resumes the native session in that directory.
 */
const insertStoppedActivation = ({
  database,
  input,
  recordedAt,
  session,
}: AdoptionWrite): void => {
  database
    .prepare(
      `INSERT INTO session_runtime_activations(
        session_id, command_id, runtime, profile, status, working_directory,
        runtime_thread_id, runtime_session_id, executable_version,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'stopped', ?, ?, ?, 'adopted', ?, ?)`,
    )
    .run(
      session.id,
      input.commandId,
      session.runtime,
      sessionRuntimeProfile(session).profile,
      input.workingDirectory,
      input.claim.nativeId,
      input.claim.nativeId,
      recordedAt,
      recordedAt,
    );
};

const insertClaim = ({
  database,
  input,
  recordedAt,
  session,
}: AdoptionWrite): void => {
  if (findSessionAdoption(database, input.claim) !== undefined)
    throw makeNodeRuntimeError(
      ALREADY_ADOPTED_ERROR_CODE,
      "Another Maia Session already adopted this native session.",
    );
  database
    .prepare(
      `INSERT INTO session_adoptions(
        executor, native_id, session_id, working_directory_origin,
        command_id, created_at, writer
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.claim.executor,
      input.claim.nativeId,
      session.id,
      input.workingDirectoryOrigin,
      input.commandId,
      recordedAt,
      input.writer ?? "maia",
    );
};

/**
 * `session.attached` opens the claim's own history, as ids and codes alone.
 * It names no command: the command's one event is `session.created`, and its
 * receipt does not exist yet when the Node writes the claim.
 */
const appendAttached = ({
  database,
  input,
  recordedAt,
  session,
}: AdoptionWrite): void => {
  appendDerivedEvent(database, {
    ...sessionAttachmentAggregate(session.id),
    kind: "session.attached",
    payloadJson: JSON.stringify({
      holder: input.writer ?? "maia",
      nativeId: input.claim.nativeId,
      reason: "attach",
      runtime: input.claim.executor,
      sessionId: session.id,
    } satisfies SessionAttachmentChanged),
    recordedAt,
  });
};

/** What `session.created` adds for a host-authority adoption: who authorized it, the mode, where it launches and its permission mode. */
const adoptedHostPayload = (
  input: AdoptSessionInput,
  containment: ReturnType<typeof projectStoredSession>["containment"],
) =>
  input.hostAuthority === true
    ? {
        authorizedBy: input.actorId,
        containment,
        cwd: input.workingDirectory,
        ...(input.permission === undefined
          ? {}
          : { permission: input.permission }),
      }
    : {};

/** `session.created` names the native session the Session resumes. */
const adoptedEventPayload = (
  input: AdoptSessionInput,
  session: StoredSession,
  projected: ReturnType<typeof projectStoredSession>,
) => ({
  adoptedFrom: {
    nativeId: input.claim.nativeId,
    workingDirectory: input.workingDirectoryOrigin,
  },
  ...adoptedHostPayload(input, projected.containment),
  executor: projected.executor,
  projectId: session.projectId,
  ...sessionRuntimeProfile(session),
  workspaceId: session.workspaceId,
  workspaceRevision: session.workspaceRevision,
});

const adoptionCommand = (
  input: AdoptSessionInput,
  session: StoredSession,
): PersistedCommand => {
  const projected = projectStoredSession(session);
  return {
    actorId: input.actorId,
    aggregateId: session.id,
    aggregateType: SESSION_AGGREGATE_TYPE,
    commandId: input.commandId,
    eventPayloadJson: JSON.stringify(
      adoptedEventPayload(input, session, projected),
    ),
    eventType: "session.created",
    expectedRevision: 0n,
    method: "session.adopt.confirm",
    requestDigest: input.requestDigest,
    resultJson: JSON.stringify(input.result(projected)),
    targetId: session.id,
    targetType: SESSION_AGGREGATE_TYPE,
  };
};

/**
 * Creates a stopped executor Session bound to a native session in one
 * transaction with its claim, its activation and its receipt. The claim is
 * exclusive: a second adoption of the same native session fails.
 */
export const adoptSession = (
  database: DatabaseSync,
  input: AdoptSessionInput,
  recordedAt: string,
): PersistedCommandResult => {
  const session = adoptedSession(database, input, recordedAt);
  const write = { database, input, recordedAt, session };
  return commitCommandWithMutation({
    database,
    input: adoptionCommand(input, session),
    mutate: () => {
      persistSessionAndMailbox(database, {
        actorId: input.actorId,
        parameters: adoptionParameters(input),
        recordedAt,
        session,
      });
      insertStoppedActivation(write);
      insertClaim(write);
      appendAttached(write);
      input.consume();
    },
    recordedAt,
  });
};
