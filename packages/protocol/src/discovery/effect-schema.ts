import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { hasControlCharacter } from "../envelope/index.js";
import {
  VENDOR_EXECUTOR_IDS,
  type VendorExecutorId,
} from "../executor/index.js";
import {
  sessionEffectSchema,
  sessionLabelsEffectSchema,
  sessionPermissionEffectSchema,
  sessionTitleEffectSchema,
  supportsPermission,
} from "../session/effect-schema.js";
import { sessionRoleEffectSchema } from "../session-guard/effect-schema.js";
import { turnAttachmentFileReferencesEffectSchema } from "../turn/effect-schema.js";

/** Stores Maia reads to find existing sessions. */
export const DISCOVERY_SOURCES = ["claude", "codex"] as const;
export const DEFAULT_DISCOVERY_WINDOW_DAYS = 30;
export const MAX_DISCOVERY_WINDOW_DAYS = 365;
export const MAX_DISCOVERY_PAGE_SIZE = 100;
export const MAX_DISCOVERY_ROOTS = 16;
export const MAX_DISCOVERY_GROUPS = 200;
export const MAX_HISTORY_PAGE_SIZE = 50;
export const MAX_HISTORY_TEXT_CHARACTERS = 4000;
/** A refused adoption, with a message that names the fix. */
export const ADOPTION_REFUSED_ERROR_CODE = "adoption_refused";
/** A confirmation lost the claim: another Maia Session already adopted the native session. */
export const ALREADY_ADOPTED_ERROR_CODE = "already_adopted";

const MAX_PATH_CHARACTERS = 4096;
const MAX_CONTENT_CHARACTERS = 512;

const unique = (values: readonly string[]): boolean =>
  new Set(values).size === values.length;

const text = (maximum: number) =>
  Schema.String.check(Schema.isMaxLength(maximum));
const absolutePath = Schema.String.check(
  Schema.isBetweenLength(2, MAX_PATH_CHARACTERS),
  Schema.isPattern(/^\//u),
  Schema.makeFilter((value) => !value.includes("\0"), {
    expected: "a path without NUL",
  }),
);
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));

export const discoverySourceEffectSchema = Schema.Literals(DISCOVERY_SOURCES);
export const nativeExecutorEffectSchema = Schema.Literals(VENDOR_EXECUTOR_IDS);
/** A Claude session UUID or a Codex thread ID. */
export const nativeSessionIdEffectSchema = id;
const sources = Schema.Array(discoverySourceEffectSchema).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(DISCOVERY_SOURCES.length),
  Schema.makeFilter(unique, { expected: "unique sources" }),
);

/**
 * `live`: evidence that a process holds the session now; `ended`: evidence
 * that none does; `unknown`: no evidence either way (Codex keeps none Maia
 * can read without a registered process helper).
 */
export const nativeLivenessEffectSchema = Schema.Literals([
  "live",
  "ended",
  "unknown",
]);
export const nativeLivenessEvidenceEffectSchema = Schema.Literals([
  "pid-record",
  "no-pid-record",
  "recent-activity",
  "vendor-active",
  "no-process-evidence",
]);

export const discoverySessionsListParametersEffectSchema = Schema.Struct({
  /** Filters by adoption: the adopted sessions or the ones left alone. */
  adopted: Schema.optional(Schema.Literals(["only", "none"])),
  /** Opaque; the previous page's `nextCursor`. */
  cursor: Schema.optional(
    Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,1024}$/u)),
  ),
  /** Title, first prompt and preview come from message content: opt-in. */
  includeContentFields: Schema.optional(Schema.Boolean),
  limit: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_DISCOVERY_PAGE_SIZE, minimum: 1 }),
  ),
  /** `running` keeps the sessions a live process shows running (`observed`). */
  observed: Schema.optional(Schema.Literal("running")),
  /** Keeps sessions whose working directory is one of these or below it. */
  roots: Schema.optional(
    Schema.Array(absolutePath).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MAX_DISCOVERY_ROOTS),
    ),
  ),
  sinceDays: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ maximum: MAX_DISCOVERY_WINDOW_DAYS, minimum: 1 }),
    ),
  ),
  sources,
});

const repository = Schema.Struct({
  branch: Schema.optional(Schema.String.check(Schema.isBetweenLength(1, 256))),
  gitCommonDirectory: absolutePath,
  rootPath: absolutePath,
});

export const discoveredSessionEffectSchema = Schema.Struct({
  adoptedSessionId: Schema.optional(id),
  content: Schema.optional(
    Schema.Struct({
      firstPrompt: Schema.optional(text(MAX_CONTENT_CHARACTERS)),
      preview: Schema.optional(text(MAX_CONTENT_CHARACTERS)),
      title: Schema.optional(text(MAX_CONTENT_CHARACTERS)),
    }),
  ),
  createdAt: Schema.optional(recordedAtEffectSchema),
  cwd: absolutePath,
  executor: nativeExecutorEffectSchema,
  lastActivityAt: recordedAtEffectSchema,
  liveness: nativeLivenessEffectSchema,
  livenessEvidence: nativeLivenessEvidenceEffectSchema,
  model: Schema.optional(Schema.String.check(Schema.isBetweenLength(1, 256))),
  nativeId: nativeSessionIdEffectSchema,
  /**
   * What a live process shows, apart from `liveness` (adoption's conservative
   * check): Claude `running` when its pid record names a live Claude Code
   * process, `not-running` for a stale or absent record; Codex `running` when
   * a Codex process carries the thread ID, else `unknown`. `unknown` also
   * covers a host without a readable process table.
   */
  observed: Schema.optional(
    Schema.Literals(["not-running", "running", "unknown"]),
  ),
  /** The working directory no longer exists. */
  orphaned: Schema.Boolean,
  repository: Schema.optional(repository),
  sources,
});

/** Sessions grouped by Git common directory, or by directory outside Git. */
export const discoveryGroupEffectSchema = Schema.Struct({
  cwd: Schema.optional(absolutePath),
  kind: Schema.Literals(["repository", "directory", "orphaned"]),
  lastActivityAt: recordedAtEffectSchema,
  registeredProjectId: Schema.optional(id),
  repository: Schema.optional(repository),
  sessionCount: count,
});

const sourceError = Schema.Struct({
  code: Schema.Literals(["source_unavailable", "executable_unauthorized"]),
  message: text(256),
  source: discoverySourceEffectSchema,
});

export const discoverySessionsListResultEffectSchema = Schema.Struct({
  groups: Schema.Array(discoveryGroupEffectSchema).check(
    Schema.isMaxLength(MAX_DISCOVERY_GROUPS),
  ),
  groupsTruncated: Schema.Boolean,
  includesContentFields: Schema.Boolean,
  items: Schema.Array(discoveredSessionEffectSchema).check(
    Schema.isMaxLength(MAX_DISCOVERY_PAGE_SIZE),
  ),
  method: Schema.Literal("discovery.sessions.list"),
  nextCursor: Schema.optional(
    Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,1024}$/u)),
  ),
  since: recordedAtEffectSchema,
  sourceErrors: Schema.Array(sourceError).check(
    Schema.isMaxLength(DISCOVERY_SOURCES.length),
  ),
  sources,
  summary: Schema.Struct({
    bySource: Schema.Struct({ claude: count, codex: count }),
    excluded: Schema.Struct({
      maiaOwned: count,
      outsideRoots: count,
      subagent: count,
    }),
    orphaned: count,
    total: count,
  }),
  /**
   * Stores that held more sessions than one listing reads, oldest left out.
   * A store named here may hold a session the filters match but the listing
   * omits; an empty or missing list means the listing is complete.
   */
  truncatedSources: Schema.optional(
    Schema.Array(discoverySourceEffectSchema).check(
      Schema.isMaxLength(DISCOVERY_SOURCES.length),
      Schema.makeFilter(unique, { expected: "unique sources" }),
    ),
  ),
}).check(
  Schema.makeFilter(
    (value) =>
      value.items.every(
        (item) => item.content === undefined || value.includesContentFields,
      ),
    { expected: "content fields only when requested" },
  ),
);

const nativeTarget = Schema.Struct({
  executor: nativeExecutorEffectSchema,
  kind: Schema.Literal("native"),
  nativeId: nativeSessionIdEffectSchema,
});

export const sessionHistoryReadParametersEffectSchema = Schema.Struct({
  limit: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_HISTORY_PAGE_SIZE, minimum: 1 }),
  ),
  offset: Schema.optional(
    Schema.Int.check(Schema.isBetween({ maximum: 1_000_000, minimum: 0 })),
  ),
  target: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("session"), sessionId: id }),
    nativeTarget,
  ]),
});

/** The most images one history message counts; a native transcript may hold more than a turn sends. */
export const MAX_HISTORY_MESSAGE_IMAGES = 999;

export const sessionHistoryMessageEffectSchema = Schema.Struct({
  /**
   * The pages and drawings a user message carried as a turn's attachments,
   * each by its digest; `turn.attachment.read` returns its bytes. Absent when
   * it carried none.
   */
  files: Schema.optional(turnAttachmentFileReferencesEffectSchema),
  /**
   * The Session whose turns a user message carried as a context handoff: the
   * first turn of a fork or switch. `text` then holds the message the
   * handoff ends with, without the source's turns, which that Session's own
   * history holds. Absent on any other message.
   */
  handoffFrom: Schema.optional(id),
  /** The images a user message carried, such as a turn's attachments; absent when it carried none. */
  images: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ maximum: MAX_HISTORY_MESSAGE_IMAGES, minimum: 1 }),
    ),
  ),
  index: count,
  /**
   * Who the message is from: the person, the agent, or a tool the agent
   * ran. `compaction` marks where the executor compacted the conversation:
   * what came before reaches the model as a summary, which `text` holds
   * when the executor keeps one, and is empty otherwise.
   */
  role: Schema.Literals(["user", "assistant", "tool", "compaction"]),
  text: text(MAX_HISTORY_TEXT_CHARACTERS),
  toolName: Schema.optional(
    Schema.String.check(Schema.isBetweenLength(1, 128)),
  ),
  /**
   * How one tool call ended, on a `tool` message alone, when the native
   * transcript records it for that one call. Absent when the executor
   * records no outcome or the message stands for two or more calls; a
   * client never reads success into its absence.
   */
  toolOutcome: Schema.optional(Schema.Literals(["failed", "succeeded"])),
  truncated: Schema.Boolean,
  /**
   * The Maia turn the message belongs to, when the Node can name it: the
   * user message a turn sent and, where the native transcript groups them,
   * that turn's replies and tools. Absent for a message no turn sent, such
   * as a steer or a message from before the Session was Maia's.
   */
  turnId: Schema.optional(id),
}).check(
  Schema.makeFilter(
    (message) => message.toolOutcome === undefined || message.role === "tool",
    { expected: "a tool outcome on a tool message alone" },
  ),
);

/** A page of a native session's history; Node never stores or logs it. */
export const sessionHistoryReadResultEffectSchema = Schema.Struct({
  executor: nativeExecutorEffectSchema,
  messages: Schema.Array(sessionHistoryMessageEffectSchema).check(
    Schema.isMaxLength(MAX_HISTORY_PAGE_SIZE),
  ),
  method: Schema.Literal("session.history.read"),
  nativeId: nativeSessionIdEffectSchema,
  nextOffset: Schema.optional(count),
  offset: count,
});

/** A literal search in the visible text of one Session's history. */
export const sessionHistorySearchParametersEffectSchema = Schema.Struct({
  limit: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_HISTORY_PAGE_SIZE, minimum: 1 }),
  ),
  offset: Schema.optional(count),
  query: Schema.String.check(
    Schema.isBetweenLength(1, 256),
    Schema.makeFilter(
      (value) => value.trim() === value && !hasControlCharacter(value),
      { expected: "a trimmed one-line query" },
    ),
  ),
  sessionId: id,
});

export const sessionHistorySearchResultEffectSchema = Schema.Struct({
  matches: Schema.Array(
    Schema.Struct({
      after: text(60),
      before: text(60),
      match: Schema.String.check(Schema.isBetweenLength(1, 256)),
      messageIndex: count,
      start: count.check(Schema.isLessThan(MAX_HISTORY_TEXT_CHARACTERS)),
    }),
  ).check(Schema.isMaxLength(MAX_HISTORY_PAGE_SIZE)),
  method: Schema.Literal("session.history.search"),
  /** Number of matches before this page, in transcript order. */
  offset: count,
  sessionId: id,
  total: count,
}).check(
  Schema.makeFilter(
    ({ matches, offset, total }) =>
      matches.length <= Math.max(0, total - offset),
    { expected: "a page within the total match count" },
  ),
);

/** An opaque handle naming one stored adoption preview. */
export const adoptionPreviewIdEffectSchema = Schema.String.check(
  Schema.isPattern(/^adopt_[A-Za-z0-9_-]{43}$/u),
);

const issued = {
  actorId: id,
  commandId: id,
  expiresAt: recordedAtEffectSchema,
  inputDigest: digest,
  issuedAt: recordedAtEffectSchema,
};
const forward = (value: {
  readonly expiresAt: string;
  readonly issuedAt: string;
}) => Date.parse(value.issuedAt) < Date.parse(value.expiresAt);

/**
 * Host authority for an adopted Session (D-198): its harness resumes the
 * native session as the Node's user with no Maia sandbox, using the user's own
 * vendor configuration. Bound into the preview digest, like the permission mode.
 */
const hostAdoption = {
  hostAuthority: Schema.optional(Schema.Literal(true)),
  permission: Schema.optional(sessionPermissionEffectSchema),
};

/**
 * The labels, role and title an adopted Session takes, as `session.create` does
 * ([D-201](https://maia-os.vllnt.com/en/docs/decisions#d-201)): a lane adopted as a manager
 * claims the Project's manager slot of its `owner` label. Bound into the
 * preview digest, like the permission mode.
 */
const managerAdoption = {
  labels: Schema.optional(sessionLabelsEffectSchema),
  role: Schema.optional(sessionRoleEffectSchema),
  title: Schema.optional(sessionTitleEffectSchema),
};

/** An orchestrator needs the `owner` label that names its manager slot. */
const orchestratorHasOwner = (value: {
  readonly labels?: Readonly<Record<string, string>>;
  readonly role?: string;
}): boolean =>
  value.role !== "orchestrator" || value.labels?.owner !== undefined;

/** A permission mode needs host authority and a value the executor kind defines. */
const adoptionPermissionAllowed = (value: {
  readonly executor: VendorExecutorId;
  readonly hostAuthority?: true;
  readonly permission?: string;
}): boolean =>
  value.permission === undefined ||
  (value.hostAuthority === true &&
    supportsPermission(value.executor, value.permission));

/**
 * Who sends turns to an attached native session (D-426): Maia, or another
 * driver while Maia sends it none and shows the Session as read alone.
 */
export const SESSION_WRITERS = ["maia", "external"] as const;
export const sessionWriterEffectSchema = Schema.Literals(SESSION_WRITERS);
/** A Session whose native session another driver writes: Maia sends it no turn. */
export const SESSION_READ_ONLY_ERROR_CODE = "session_read_only";
/** A Session whose claim a detach released: its native session is no longer Maia's to run. */
export const SESSION_DETACHED_ERROR_CODE = "session_detached";

export const sessionAdoptPreviewParametersEffectSchema = Schema.Struct({
  /**
   * Attach in place (D-426): the Node claims a session that another client
   * runs, or whose liveness Maia cannot read, for that driver to write, where
   * an adoption refuses it. The preview states the outcome as `writer`, which
   * its digest binds.
   */
  attach: Schema.optional(Schema.Literal(true)),
  /**
   * Codex keeps no liveness evidence Maia can read; a person may attest that
   * no other client has the thread open. Bound into the preview digest.
   */
  attestEnded: Schema.optional(Schema.Literal(true)),
  commandId: id,
  /** The directory the caller says the session ran in; the Node refuses when the runtime's own record names another. */
  cwd: Schema.optional(absolutePath),
  executor: nativeExecutorEffectSchema,
  ...hostAdoption,
  ...managerAdoption,
  nativeId: nativeSessionIdEffectSchema,
  /**
   * The Session runs in this Workspace's primary checkout, which must share
   * the native session's Git common directory. Absent, the Node takes the one
   * ready Workspace whose primary checkout is the session's directory.
   */
  workspaceId: Schema.optional(id),
}).check(
  Schema.makeFilter(adoptionPermissionAllowed, {
    expected:
      "a permission mode only with host authority, at a value its executor kind supports",
  }),
  Schema.makeFilter(orchestratorHasOwner, {
    expected: "an orchestrator with an owner label",
  }),
);

const adoption = {
  connectionId: id,
  executor: nativeExecutorEffectSchema,
  nativeId: nativeSessionIdEffectSchema,
  workingDirectory: absolutePath,
  workingDirectoryOrigin: Schema.Literals(["original", "relocated"]),
  /** Absent on a preview or a receipt stored before attach existed, where Maia is the writer. */
  writer: Schema.optional(sessionWriterEffectSchema),
};

export const sessionAdoptPreviewResultEffectSchema = Schema.Struct({
  ...issued,
  ...adoption,
  attestEnded: Schema.Boolean,
  ...hostAdoption,
  ...managerAdoption,
  lastActivityAt: recordedAtEffectSchema,
  liveness: nativeLivenessEffectSchema,
  livenessEvidence: nativeLivenessEvidenceEffectSchema,
  method: Schema.Literal("session.adopt.preview"),
  previewId: adoptionPreviewIdEffectSchema,
  projectId: id,
  workspaceId: id,
}).check(Schema.makeFilter(forward));

/**
 * What a preview answers for a native session a Maia Session already
 * adopted: no preview, no change, and the ID of the Session that holds the claim.
 */
export const sessionAdoptAlreadyAdoptedEffectSchema = Schema.Struct({
  alreadyAdopted: Schema.Struct({ sessionId: id }),
  executor: nativeExecutorEffectSchema,
  method: Schema.Literal("session.adopt.preview"),
  nativeId: nativeSessionIdEffectSchema,
});

export const sessionAdoptConfirmParametersEffectSchema = Schema.Struct({
  /** The digest the caller expects the stored preview to hold; the Node refuses a different one before it changes anything. */
  inputDigest: Schema.optional(digest),
  previewId: adoptionPreviewIdEffectSchema,
});

const receiptMatches = (value: {
  readonly actorId: string;
  readonly commandId: string;
  readonly method: string;
  readonly receipt: typeof commandReceiptEffectSchema.Type;
}) =>
  value.receipt.actorId === value.actorId &&
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method;

export const sessionAdoptConfirmResultEffectSchema = Schema.Struct({
  actorId: id,
  adoption: Schema.Struct(adoption),
  commandId: id,
  delivery: Schema.Literals(["new", "duplicate"]),
  inputDigest: digest,
  method: Schema.Literal("session.adopt.confirm"),
  receipt: commandReceiptEffectSchema,
  session: sessionEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      receiptMatches(value) &&
      value.receipt.target.type === "session" &&
      value.receipt.target.id === value.session.id &&
      value.session.state === "stopped" &&
      value.session.executor?.connectionId === value.adoption.connectionId &&
      value.session.executor.kind === value.adoption.executor,
  ),
);

/** The claim a detach releases: the native session and who writes it now. */
export const sessionAttachmentEffectSchema = Schema.Struct({
  executor: nativeExecutorEffectSchema,
  nativeId: nativeSessionIdEffectSchema,
  writer: sessionWriterEffectSchema,
});
const detachChange = { commandId: id, sessionId: id };
/** What a detach preview seals and its confirmation repeats. */
const detachConfirmation = {
  inputDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  validUntil: recordedAtEffectSchema,
};

/** A person previews the release of a Session's claim, then confirms that exact preview. */
export const sessionDetachPreviewParametersEffectSchema =
  Schema.Struct(detachChange);
export const sessionDetachConfirmParametersEffectSchema = Schema.Struct({
  ...detachChange,
  ...detachConfirmation,
});
/** The claim a confirmation would release, sealed for it. Nothing in the native session changes. */
export const sessionDetachPreviewResultEffectSchema = Schema.Struct({
  ...detachChange,
  ...detachConfirmation,
  attachment: sessionAttachmentEffectSchema,
  method: Schema.Literal("session.detach.preview"),
});
export const sessionDetachConfirmResultEffectSchema = Schema.Struct({
  attachment: sessionAttachmentEffectSchema,
  commandId: id,
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.detach.confirm"),
  receipt: commandReceiptEffectSchema,
  sessionId: id,
}).check(
  Schema.makeFilter(
    (value) =>
      value.receipt.commandId === value.commandId &&
      value.receipt.method === value.method &&
      value.receipt.target.type === "session" &&
      value.receipt.target.id === value.sessionId,
  ),
);

/** What changed a Session's claim on its native session. */
export const SESSION_ATTACHMENT_REASONS = ["attach", "detach"] as const;
/**
 * The payload of `session.attached` and `session.detached`: ids and codes
 * alone, never prompt or transcript text. `holder` is the writer the change
 * left, or the one a detach released.
 */
export const sessionAttachmentChangedEffectSchema = Schema.Struct({
  holder: sessionWriterEffectSchema,
  nativeId: nativeSessionIdEffectSchema,
  reason: Schema.Literals(SESSION_ATTACHMENT_REASONS),
  runtime: nativeExecutorEffectSchema,
  sessionId: id,
});

export const discoveryRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("discovery.sessions.list"),
    parameters: discoverySessionsListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.history.read"),
    parameters: sessionHistoryReadParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.history.search"),
    parameters: sessionHistorySearchParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.adopt.preview"),
    parameters: sessionAdoptPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.adopt.confirm"),
    parameters: sessionAdoptConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.detach.preview"),
    parameters: sessionDetachPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.detach.confirm"),
    parameters: sessionDetachConfirmParametersEffectSchema,
  }),
]);

export const discoveryResultEffectSchema = Schema.Union([
  discoverySessionsListResultEffectSchema,
  sessionHistoryReadResultEffectSchema,
  sessionHistorySearchResultEffectSchema,
  sessionAdoptPreviewResultEffectSchema,
  sessionAdoptAlreadyAdoptedEffectSchema,
  sessionAdoptConfirmResultEffectSchema,
  sessionDetachPreviewResultEffectSchema,
  sessionDetachConfirmResultEffectSchema,
]);
