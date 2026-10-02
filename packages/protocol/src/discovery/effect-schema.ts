import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  displayNameEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { sessionEffectSchema } from "../session/effect-schema.js";

/** Stores Maia reads to find existing sessions; T3 is a hint, never a transcript. */
export const DISCOVERY_SOURCES = ["claude", "codex", "t3"] as const;
export const DEFAULT_DISCOVERY_WINDOW_DAYS = 30;
export const MAX_DISCOVERY_WINDOW_DAYS = 365;
export const MAX_DISCOVERY_PAGE_SIZE = 100;
export const MAX_DISCOVERY_ROOTS = 16;
export const MAX_DISCOVERY_GROUPS = 200;
export const MAX_HISTORY_PAGE_SIZE = 50;
export const MAX_HISTORY_TEXT_CHARACTERS = 4000;
export const MAX_T3_IMPORT_PROJECTS = 64;
export const MAX_T3_IMPORT_SCRIPTS = 16;
export const MAX_T3_IMPORT_KEYBINDINGS = 64;
/** The T3 `effect_sql_migrations` version whose columns Maia reads. */
export const T3_SUPPORTED_SCHEMA_VERSION = 54;
/** A refused adoption, with a message that names the fix. */
export const ADOPTION_REFUSED_ERROR_CODE = "adoption_refused";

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
export const nativeExecutorEffectSchema = Schema.Literals([
  "claude-code",
  "codex-cli",
]);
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
  "t3-running",
  "vendor-active",
  "no-process-evidence",
]);

export const discoverySessionsListParametersEffectSchema = Schema.Struct({
  /** Opaque; the previous page's `nextCursor`. */
  cursor: Schema.optional(
    Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,1024}$/u)),
  ),
  /** Title, first prompt and preview come from message content: opt-in. */
  includeContentFields: Schema.optional(Schema.Boolean),
  limit: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_DISCOVERY_PAGE_SIZE, minimum: 1 }),
  ),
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
  /** The working directory no longer exists. */
  orphaned: Schema.Boolean,
  repository: Schema.optional(repository),
  sources,
  t3: Schema.optional(
    Schema.Struct({ archived: Schema.Boolean, pinned: Schema.Boolean }),
  ),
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
  code: Schema.Literals([
    "schema_unsupported",
    "source_unavailable",
    "executable_unauthorized",
  ]),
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
    bySource: Schema.Struct({ claude: count, codex: count, t3: count }),
    excluded: Schema.Struct({
      maiaOwned: count,
      outsideRoots: count,
      subagent: count,
      t3Unverified: count,
    }),
    inSeveralSources: count,
    orphaned: count,
    total: count,
  }),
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

export const sessionHistoryMessageEffectSchema = Schema.Struct({
  index: count,
  role: Schema.Literals(["user", "assistant", "tool"]),
  text: text(MAX_HISTORY_TEXT_CHARACTERS),
  toolName: Schema.optional(
    Schema.String.check(Schema.isBetweenLength(1, 128)),
  ),
  truncated: Schema.Boolean,
});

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

/** An opaque handle naming one stored preview; `maia import apply` takes it. */
const previewIdFor = (prefix: string) =>
  Schema.String.check(
    Schema.isPattern(new RegExp(`^${prefix}_[A-Za-z0-9_-]{43}$`, "u")),
  );
export const adoptionPreviewIdEffectSchema = previewIdFor("adopt");
export const t3ImportPreviewIdEffectSchema = previewIdFor("t3import");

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

export const sessionAdoptPreviewParametersEffectSchema = Schema.Struct({
  /**
   * Codex keeps no liveness evidence Maia can read; a person may attest that
   * no other client has the thread open. Bound into the preview digest.
   */
  attestEnded: Schema.optional(Schema.Literal(true)),
  commandId: id,
  executor: nativeExecutorEffectSchema,
  nativeId: nativeSessionIdEffectSchema,
  /**
   * The Session runs in this Workspace's primary checkout, which must share
   * the native session's Git common directory.
   */
  workspaceId: id,
});

const adoption = {
  connectionId: id,
  executor: nativeExecutorEffectSchema,
  nativeId: nativeSessionIdEffectSchema,
  workingDirectory: absolutePath,
  workingDirectoryOrigin: Schema.Literals(["original", "relocated"]),
};

export const sessionAdoptPreviewResultEffectSchema = Schema.Struct({
  ...issued,
  ...adoption,
  attestEnded: Schema.Boolean,
  lastActivityAt: recordedAtEffectSchema,
  liveness: nativeLivenessEffectSchema,
  livenessEvidence: nativeLivenessEvidenceEffectSchema,
  method: Schema.Literal("session.adopt.preview"),
  previewId: adoptionPreviewIdEffectSchema,
  projectId: id,
  workspaceId: id,
}).check(Schema.makeFilter(forward));

export const sessionAdoptConfirmParametersEffectSchema = Schema.Struct({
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

export const importT3PreviewParametersEffectSchema = Schema.Struct({
  commandId: id,
  /** Exact T3 project IDs; omitted means every project T3 lists. */
  projectIds: Schema.optional(
    Schema.Array(id).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MAX_T3_IMPORT_PROJECTS),
      Schema.makeFilter(unique, { expected: "unique projects" }),
    ),
  ),
});

/** Untrusted text from T3: shown to a person, never executed. */
const t3Script = Schema.Struct({
  command: text(2048),
  name: text(128),
  runOnWorktreeCreate: Schema.Boolean,
});

export const t3ImportProjectEffectSchema = Schema.Struct({
  action: Schema.Literals(["register", "existing", "unavailable"]),
  archivedThreadCount: count,
  existingProjectId: Schema.optional(id),
  name: displayNameEffectSchema,
  pinnedThreadCount: count,
  reason: Schema.optional(
    Schema.Literals(["missing", "not_repository", "not_repository_root"]),
  ),
  rootPath: absolutePath,
  scripts: Schema.Array(t3Script).check(
    Schema.isMaxLength(MAX_T3_IMPORT_SCRIPTS),
  ),
  scriptsTruncated: Schema.Boolean,
  t3ProjectId: id,
  threadCount: count,
});

export const importT3PreviewResultEffectSchema = Schema.Struct({
  ...issued,
  keybindings: Schema.Struct({
    entries: Schema.Array(
      Schema.Struct({ command: text(128), key: text(64) }),
    ).check(Schema.isMaxLength(MAX_T3_IMPORT_KEYBINDINGS)),
    present: Schema.Boolean,
    total: count,
  }),
  method: Schema.Literal("import.t3.preview"),
  previewId: t3ImportPreviewIdEffectSchema,
  projects: Schema.Array(t3ImportProjectEffectSchema).check(
    Schema.isMaxLength(MAX_T3_IMPORT_PROJECTS),
  ),
  t3SchemaVersion: Schema.Literal(T3_SUPPORTED_SCHEMA_VERSION),
}).check(Schema.makeFilter(forward));

export const importT3ConfirmParametersEffectSchema = Schema.Struct({
  previewId: t3ImportPreviewIdEffectSchema,
});

export const importT3ConfirmResultEffectSchema = Schema.Struct({
  actorId: id,
  commandId: id,
  delivery: Schema.Literals(["new", "duplicate"]),
  inputDigest: digest,
  method: Schema.Literal("import.t3.confirm"),
  projects: Schema.Array(
    Schema.Struct({
      outcome: Schema.Literals(["registered", "existing", "skipped"]),
      projectId: Schema.optional(id),
      t3ProjectId: id,
    }),
  ).check(Schema.isMaxLength(MAX_T3_IMPORT_PROJECTS)),
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      receiptMatches(value) && value.receipt.target.type === "t3-import",
  ),
);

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
    method: Schema.Literal("session.adopt.preview"),
    parameters: sessionAdoptPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.adopt.confirm"),
    parameters: sessionAdoptConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("import.t3.preview"),
    parameters: importT3PreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("import.t3.confirm"),
    parameters: importT3ConfirmParametersEffectSchema,
  }),
]);

export const discoveryResultEffectSchema = Schema.Union([
  discoverySessionsListResultEffectSchema,
  sessionHistoryReadResultEffectSchema,
  sessionAdoptPreviewResultEffectSchema,
  sessionAdoptConfirmResultEffectSchema,
  importT3PreviewResultEffectSchema,
  importT3ConfirmResultEffectSchema,
]);
