import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { containerIdentifierEffectSchema } from "../container/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  displayNameEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";

import {
  workspaceCodeHostRequestPayloadEffectSchemas,
  workspaceCodeHostSuccessResultEffectSchemas,
} from "./code-host-effect-schema.js";
import {
  projectDiscoverRequestPayloadEffectSchemas,
  projectDiscoverSuccessResultEffectSchemas,
} from "./discover-effect-schema.js";
import {
  workspaceGitRequestPayloadEffectSchemas,
  workspaceGitSuccessResultEffectSchemas,
} from "./git-effect-schema.js";
import {
  projectKnowledgeRequestPayloadEffectSchemas,
  projectKnowledgeSuccessResultEffectSchemas,
} from "./knowledge-effect-schema.js";
import {
  MAX_PROJECT_CONTEXT_NOTE_BODY_BYTES,
  MAX_PROJECT_INSTRUCTIONS_BYTES,
  MAX_WORKSPACE_MEMBERSHIPS,
  PROJECT_INSTRUCTIONS_AGGREGATE_TYPE,
} from "./policy.js";
import {
  PROJECT_CONTEXT_NOTE_SCHEMA_VERSION,
  PROJECT_SCHEMA_VERSION,
  REPOSITORY_SCHEMA_VERSION,
  WORKSPACE_CHECKOUT_SCHEMA_VERSION,
  WORKSPACE_CONTEXT_SCHEMA_VERSION,
  WORKSPACE_SCHEMA_VERSION,
  WORKSPACE_SYSTEM_PROMPT_INPUT_SCHEMA_VERSION,
} from "./version.js";
const MAX_PATH_CHARACTERS = 4096;
const MAX_PAGE_SIZE = 100;
const utf8 = new TextEncoder();

const revisionEffectSchema = aggregateRevisionEffectSchema;
const persistedRevisionEffectSchema = revisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);

/** A folder on the Node's machine, as `project.register` takes its root. */
export const localPathEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_PATH_CHARACTERS),
);

const gitRevisionEffectSchema = Schema.String.check(
  Schema.isBetweenLength(40, 64),
  Schema.isPattern(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u),
);

const gitBranchEffectSchema = Schema.String.check(
  Schema.isMaxLength(512),
  Schema.makeFilter(
    (value) =>
      Array.from(value, (character) => {
        const point = character.codePointAt(0);
        return point !== undefined && point > 31 && point !== 127;
      }).every(Boolean) && !value.includes("\0"),
    { expected: "a Git branch without control or NUL characters" },
  ),
);

export const projectEffectSchema = Schema.Struct({
  /** When a person archived the Project: it leaves the list and takes no new Session, and its history stays. */
  archivedAt: Schema.optional(recordedAtEffectSchema),
  createdAt: recordedAtEffectSchema,
  id: protocolIdentifierEffectSchema,
  name: displayNameEffectSchema,
  revision: persistedRevisionEffectSchema,
  schemaVersion: Schema.Literal(PROJECT_SCHEMA_VERSION),
  updatedAt: recordedAtEffectSchema,
});

export const repositoryEffectSchema = Schema.Struct({
  createdAt: recordedAtEffectSchema,
  id: protocolIdentifierEffectSchema,
  locationId: protocolIdentifierEffectSchema,
  name: displayNameEffectSchema,
  projectId: protocolIdentifierEffectSchema,
  revision: persistedRevisionEffectSchema,
  schemaVersion: Schema.Literal(REPOSITORY_SCHEMA_VERSION),
  updatedAt: recordedAtEffectSchema,
  vcs: Schema.Literal("git"),
});

export const workspaceEffectSchema = Schema.Struct({
  createdAt: recordedAtEffectSchema,
  id: protocolIdentifierEffectSchema,
  kind: Schema.Literals(["local-main", "git-worktree"]),
  name: displayNameEffectSchema,
  projectId: protocolIdentifierEffectSchema,
  revision: persistedRevisionEffectSchema,
  schemaVersion: Schema.Literal(WORKSPACE_SCHEMA_VERSION),
  state: Schema.Literals(["provisioning", "ready", "removing", "failed"]),
  updatedAt: recordedAtEffectSchema,
});

const workspaceMembershipIdentityEffectSchema = Schema.Struct({
  projectId: protocolIdentifierEffectSchema,
  repositoryId: protocolIdentifierEffectSchema,
});

export const workspaceMembershipEffectSchema = Schema.Struct({
  ...workspaceMembershipIdentityEffectSchema.fields,
  workspaceId: protocolIdentifierEffectSchema,
});

export const workspaceSystemPromptMemberEffectSchema = Schema.Struct({
  ...workspaceMembershipIdentityEffectSchema.fields,
  projectRevision: persistedRevisionEffectSchema,
  repositoryRevision: persistedRevisionEffectSchema,
});

const membershipKey = (value: {
  readonly projectId: string;
  readonly repositoryId: string;
}): string => `${value.projectId}\u0000${value.repositoryId}`;

const repositoriesAreUnique = (
  values: readonly { readonly repositoryId: string }[],
): boolean =>
  new Set(values.map((value) => value.repositoryId)).size === values.length;

const workspaceSystemPromptInputStructEffectSchema = Schema.Struct({
  contextRevision: persistedRevisionEffectSchema,
  focus: workspaceMembershipIdentityEffectSchema,
  members: Schema.Array(workspaceSystemPromptMemberEffectSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_WORKSPACE_MEMBERSHIPS),
  ),
  schemaVersion: Schema.Literal(WORKSPACE_SYSTEM_PROMPT_INPUT_SCHEMA_VERSION),
  workspaceId: protocolIdentifierEffectSchema,
  workspaceRevision: persistedRevisionEffectSchema,
});

type WorkspaceSystemPromptInputValue =
  typeof workspaceSystemPromptInputStructEffectSchema.Type;

const workspaceSystemPromptInputIsConsistent = (
  value: WorkspaceSystemPromptInputValue,
): boolean =>
  repositoriesAreUnique(value.members) &&
  value.members.filter(
    (member) => membershipKey(member) === membershipKey(value.focus),
  ).length === 1;

export const workspaceSystemPromptInputEffectSchema =
  workspaceSystemPromptInputStructEffectSchema.check(
    Schema.makeFilter(workspaceSystemPromptInputIsConsistent, {
      expected:
        "unique Workspace repositories containing the exact selected focus",
    }),
  );

const workspaceContextStructEffectSchema = Schema.Struct({
  contextRevision: persistedRevisionEffectSchema,
  schemaVersion: Schema.Literal(WORKSPACE_CONTEXT_SCHEMA_VERSION),
  systemPromptInput: workspaceSystemPromptInputEffectSchema,
  updatedAt: recordedAtEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
  workspaceRevision: persistedRevisionEffectSchema,
});

type WorkspaceContextValue = typeof workspaceContextStructEffectSchema.Type;

const workspaceContextIsConsistent = (value: WorkspaceContextValue): boolean =>
  value.contextRevision === value.systemPromptInput.contextRevision &&
  value.workspaceId === value.systemPromptInput.workspaceId &&
  value.workspaceRevision === value.systemPromptInput.workspaceRevision;

export const workspaceContextEffectSchema =
  workspaceContextStructEffectSchema.check(
    Schema.makeFilter(workspaceContextIsConsistent, {
      expected:
        "a Workspace context matching its versioned system-prompt input",
    }),
  );

export const workspaceCheckoutEffectSchema = Schema.Struct({
  baseRevision: gitRevisionEffectSchema,
  branch: gitBranchEffectSchema,
  createdAt: recordedAtEffectSchema,
  dirty: Schema.Boolean,
  headRevision: gitRevisionEffectSchema,
  id: protocolIdentifierEffectSchema,
  locationId: protocolIdentifierEffectSchema,
  mode: Schema.Literals(["canonical", "git-worktree"]),
  ownership: Schema.Union([
    Schema.Struct({
      cleanup: Schema.Literal("never"),
      kind: Schema.Literal("canonical"),
    }),
    Schema.Struct({
      cleanup: Schema.Literal("unregister-only"),
      kind: Schema.Literal("imported"),
    }),
    Schema.Struct({
      cleanup: Schema.Literal("plan-required"),
      creationReceiptId: protocolIdentifierEffectSchema,
      kind: Schema.Literal("maia-created"),
    }),
  ]),
  repositoryId: protocolIdentifierEffectSchema,
  revision: persistedRevisionEffectSchema,
  role: Schema.Literals(["primary", "attached"]),
  schemaVersion: Schema.Literal(WORKSPACE_CHECKOUT_SCHEMA_VERSION),
  state: Schema.Literals(["provisioning", "ready", "removing", "failed"]),
  updatedAt: recordedAtEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
});

/** One page; without `afterCursor` the first. */
const pageParametersEffectSchema = Schema.Struct({
  afterCursor: Schema.optional(revisionEffectSchema),
  limit: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(MAX_PAGE_SIZE),
  ),
});

const projectMetadataCreate = {
  commandId: protocolIdentifierEffectSchema,
  containerId: containerIdentifierEffectSchema,
  expectedContainerRevision: persistedRevisionEffectSchema,
  name: displayNameEffectSchema,
};
const projectMetadataRename = {
  commandId: projectMetadataCreate.commandId,
  containerId: projectMetadataCreate.containerId,
  expectedRevision: persistedRevisionEffectSchema,
  name: displayNameEffectSchema,
  projectId: protocolIdentifierEffectSchema,
};
const projectMetadataConfirmation = {
  inputDigest: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
};
const projectMetadataIssued = {
  ...projectMetadataConfirmation,
  actorId: protocolIdentifierEffectSchema,
  expiresAt: recordedAtEffectSchema,
  issuedAt: recordedAtEffectSchema,
};
const projectPreviewForward = (value: {
  readonly expiresAt: string;
  readonly issuedAt: string;
}) => Date.parse(value.issuedAt) < Date.parse(value.expiresAt);
export const projectCreatePreviewParametersEffectSchema = Schema.Struct(
  projectMetadataCreate,
);
export const projectCreateConfirmParametersEffectSchema = Schema.Struct({
  ...projectMetadataCreate,
  ...projectMetadataConfirmation,
});
export const projectRenamePreviewParametersEffectSchema = Schema.Struct(
  projectMetadataRename,
);
export const projectRenameConfirmParametersEffectSchema = Schema.Struct({
  ...projectMetadataRename,
  ...projectMetadataConfirmation,
});
export const projectCreatePreviewResultEffectSchema = Schema.Struct({
  ...projectMetadataCreate,
  ...projectMetadataIssued,
  method: Schema.Literal("project.create.preview"),
  projectId: protocolIdentifierEffectSchema,
}).check(Schema.makeFilter(projectPreviewForward));
export const projectRenamePreviewResultEffectSchema = Schema.Struct({
  ...projectMetadataRename,
  ...projectMetadataIssued,
  method: Schema.Literal("project.rename.preview"),
}).check(Schema.makeFilter(projectPreviewForward));
const projectMetadataConfirmed = {
  actorId: protocolIdentifierEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  containerId: projectMetadataCreate.containerId,
  delivery: Schema.Literals(["new", "duplicate"]),
  inputDigest: projectMetadataConfirmation.inputDigest,
  project: projectEffectSchema,
  receipt: commandReceiptEffectSchema,
};
const projectMetadataReceiptMatches = (value: {
  readonly actorId: string;
  readonly commandId: string;
  readonly method: string;
  readonly project: typeof projectEffectSchema.Type;
  readonly receipt: typeof commandReceiptEffectSchema.Type;
}) =>
  value.receipt.actorId === value.actorId &&
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === "project" &&
  value.receipt.target.id === value.project.id &&
  value.receipt.aggregateRevision === value.project.revision &&
  value.receipt.createdAt === value.project.updatedAt &&
  Date.parse(value.project.createdAt) <= Date.parse(value.project.updatedAt);
export const projectCreateConfirmResultEffectSchema = Schema.Struct({
  ...projectMetadataConfirmed,
  containerRevision: persistedRevisionEffectSchema,
  expectedContainerRevision: persistedRevisionEffectSchema,
  method: Schema.Literal("project.create.confirm"),
}).check(
  Schema.makeFilter(
    (value) =>
      projectMetadataReceiptMatches(value) &&
      value.project.revision === "1" &&
      value.project.createdAt === value.project.updatedAt &&
      BigInt(value.containerRevision) ===
        BigInt(value.expectedContainerRevision) + 1n,
  ),
);
export const projectRenameConfirmResultEffectSchema = Schema.Struct({
  ...projectMetadataConfirmed,
  expectedRevision: persistedRevisionEffectSchema,
  method: Schema.Literal("project.rename.confirm"),
}).check(
  Schema.makeFilter(
    (value) =>
      projectMetadataReceiptMatches(value) &&
      BigInt(value.project.revision) === BigInt(value.expectedRevision) + 1n,
  ),
);

/**
 * Archive and restore (PROJECT-LIFECYCLE) name the Project and the revision a
 * person saw; the preview echoes its name so the person confirms the right one.
 */
const projectMetadataLifecycle = {
  commandId: projectMetadataCreate.commandId,
  expectedRevision: persistedRevisionEffectSchema,
  projectId: protocolIdentifierEffectSchema,
};
export const projectArchivePreviewParametersEffectSchema = Schema.Struct(
  projectMetadataLifecycle,
);
export const projectArchiveConfirmParametersEffectSchema = Schema.Struct({
  ...projectMetadataLifecycle,
  ...projectMetadataConfirmation,
});
export const projectRestorePreviewParametersEffectSchema =
  projectArchivePreviewParametersEffectSchema;
export const projectRestoreConfirmParametersEffectSchema =
  projectArchiveConfirmParametersEffectSchema;
const lifecyclePreviewFields = {
  ...projectMetadataLifecycle,
  ...projectMetadataIssued,
  name: displayNameEffectSchema,
};
export const projectArchivePreviewResultEffectSchema = Schema.Struct({
  ...lifecyclePreviewFields,
  method: Schema.Literal("project.archive.preview"),
}).check(Schema.makeFilter(projectPreviewForward));
export const projectRestorePreviewResultEffectSchema = Schema.Struct({
  ...lifecyclePreviewFields,
  method: Schema.Literal("project.restore.preview"),
}).check(Schema.makeFilter(projectPreviewForward));
const projectLifecycleConfirmed = {
  actorId: projectMetadataConfirmed.actorId,
  commandId: projectMetadataConfirmed.commandId,
  delivery: projectMetadataConfirmed.delivery,
  inputDigest: projectMetadataConfirmed.inputDigest,
  project: projectMetadataConfirmed.project,
  receipt: projectMetadataConfirmed.receipt,
};
const lifecycleConfirmMatches = (value: {
  readonly actorId: string;
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly method: string;
  readonly project: typeof projectEffectSchema.Type;
  readonly receipt: typeof commandReceiptEffectSchema.Type;
}) =>
  projectMetadataReceiptMatches(value) &&
  BigInt(value.project.revision) === BigInt(value.expectedRevision) + 1n &&
  (value.method === "project.archive.confirm"
    ? value.project.archivedAt === value.project.updatedAt
    : value.project.archivedAt === undefined);
export const projectArchiveConfirmResultEffectSchema = Schema.Struct({
  ...projectLifecycleConfirmed,
  expectedRevision: persistedRevisionEffectSchema,
  method: Schema.Literal("project.archive.confirm"),
}).check(Schema.makeFilter(lifecycleConfirmMatches));
export const projectRestoreConfirmResultEffectSchema = Schema.Struct({
  ...projectLifecycleConfirmed,
  expectedRevision: persistedRevisionEffectSchema,
  method: Schema.Literal("project.restore.confirm"),
}).check(Schema.makeFilter(lifecycleConfirmMatches));

const sha256Digest = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
);

const instructionsOverTheCap = {
  expected: `instructions text of at most ${String(MAX_PROJECT_INSTRUCTIONS_BYTES)} UTF-8 bytes`,
};

/**
 * A Project's instructions as a person writes them. Empty text clears them. A
 * UTF-16 length never exceeds the UTF-8 byte length, so the first bound is a
 * cheap guard that runs before the byte count; both name the cap.
 */
const projectInstructionsTextEffectSchema = Schema.String.check(
  Schema.isMaxLength(MAX_PROJECT_INSTRUCTIONS_BYTES, instructionsOverTheCap),
  Schema.makeFilter((value) => !value.includes("\0"), {
    expected: "instructions text without NUL characters",
  }),
  Schema.makeFilter(
    (value) => utf8.encode(value).byteLength <= MAX_PROJECT_INSTRUCTIONS_BYTES,
    instructionsOverTheCap,
  ),
);

/**
 * The instructions every Session of a Project receives ahead of the Agent
 * prompt. `revision` counts the Project's instructions record: the first
 * write is 1 and every change advances it by one. `digest` is the SHA-256 of
 * the UTF-8 text.
 */
export const projectInstructionsEffectSchema = Schema.Struct({
  digest: sha256Digest,
  projectId: protocolIdentifierEffectSchema,
  revision: persistedRevisionEffectSchema,
  text: projectInstructionsTextEffectSchema,
  updatedAt: recordedAtEffectSchema,
});

/** `revision` 0 names a Project whose instructions were never written. */
const projectInstructionsChange = {
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: revisionEffectSchema,
  projectId: protocolIdentifierEffectSchema,
  text: projectInstructionsTextEffectSchema,
};
const projectInstructionsConfirmation = {
  inputDigest: sha256Digest,
  proof: projectMetadataConfirmation.proof,
  validUntil: recordedAtEffectSchema,
};

export const projectInstructionsShowParametersEffectSchema = Schema.Struct({
  projectId: protocolIdentifierEffectSchema,
});
/** `instructions` is null until the first write; clearing keeps the record with empty text. */
export const projectInstructionsShowResultEffectSchema = Schema.Struct({
  instructions: Schema.NullOr(projectInstructionsEffectSchema),
  method: Schema.Literal("project.instructions.show"),
  projectId: protocolIdentifierEffectSchema,
});

export const projectInstructionsChangePreviewParametersEffectSchema =
  Schema.Struct(projectInstructionsChange);
export const projectInstructionsChangeConfirmParametersEffectSchema =
  Schema.Struct({
    ...projectInstructionsChange,
    ...projectInstructionsConfirmation,
  });
export const projectInstructionsChangePreviewResultEffectSchema = Schema.Struct(
  {
    ...projectInstructionsChange,
    ...projectInstructionsConfirmation,
    actorId: protocolIdentifierEffectSchema,
    method: Schema.Literal("project.instructions.change.preview"),
  },
);
/** The receipt names the revision written; the text stays out of it, as `show` is the one place that reads it back. */
export const projectInstructionsChangeConfirmResultEffectSchema = Schema.Struct(
  {
    actorId: protocolIdentifierEffectSchema,
    commandId: protocolIdentifierEffectSchema,
    delivery: Schema.Literals(["new", "duplicate"]),
    digest: sha256Digest,
    expectedRevision: revisionEffectSchema,
    inputDigest: sha256Digest,
    method: Schema.Literal("project.instructions.change.confirm"),
    projectId: protocolIdentifierEffectSchema,
    receipt: commandReceiptEffectSchema,
    revision: persistedRevisionEffectSchema,
  },
).check(
  Schema.makeFilter(
    (value) =>
      value.receipt.actorId === value.actorId &&
      value.receipt.commandId === value.commandId &&
      value.receipt.method === value.method &&
      value.receipt.target.type === PROJECT_INSTRUCTIONS_AGGREGATE_TYPE &&
      value.receipt.target.id === value.projectId &&
      value.receipt.aggregateRevision === value.revision &&
      BigInt(value.revision) === BigInt(value.expectedRevision) + 1n,
    { expected: "a confirmed change bound to its Project and receipt" },
  ),
);

/** What a `project.instructions.changed` event says: the digest and the revision, never the text. */
export const projectInstructionsChangedEffectSchema = Schema.Struct({
  digest: sha256Digest,
  previousRevision: revisionEffectSchema,
  projectId: protocolIdentifierEffectSchema,
  revision: persistedRevisionEffectSchema,
});

export const projectRegisterParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: Schema.Literal("0"),
  name: displayNameEffectSchema,
  rootPath: localPathEffectSchema,
});

export const projectListParametersEffectSchema = pageParametersEffectSchema;

export const projectShowParametersEffectSchema = Schema.Struct({
  projectId: protocolIdentifierEffectSchema,
});

const projectContextNoteBodyEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      !value.includes("\0") &&
      utf8.encode(value).byteLength >= 1 &&
      utf8.encode(value).byteLength <= MAX_PROJECT_CONTEXT_NOTE_BODY_BYTES,
    {
      expected:
        "a non-NUL project context note encoded as 1 to 4096 UTF-8 bytes",
    },
  ),
);

export const projectContextNoteEffectSchema = Schema.Struct({
  attribution: Schema.Literal("user"),
  body: projectContextNoteBodyEffectSchema,
  createdAt: recordedAtEffectSchema,
  id: protocolIdentifierEffectSchema,
  projectId: protocolIdentifierEffectSchema,
  schemaVersion: Schema.Literal(PROJECT_CONTEXT_NOTE_SCHEMA_VERSION),
  sequence: persistedRevisionEffectSchema,
});

export const projectContextRecordParametersEffectSchema = Schema.Struct({
  attribution: Schema.Literal("user"),
  body: projectContextNoteBodyEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  projectId: protocolIdentifierEffectSchema,
});

export const projectContextListParametersEffectSchema = Schema.Struct({
  ...pageParametersEffectSchema.fields,
  projectId: protocolIdentifierEffectSchema,
});

export const projectContextShowParametersEffectSchema = Schema.Struct({
  noteId: protocolIdentifierEffectSchema,
});

export const workspaceListParametersEffectSchema = Schema.Struct({
  ...pageParametersEffectSchema.fields,
  projectId: protocolIdentifierEffectSchema,
});

export const workspaceShowParametersEffectSchema = Schema.Struct({
  workspaceId: protocolIdentifierEffectSchema,
});

export const workspaceContextShowParametersEffectSchema = Schema.Record(
  Schema.String,
  Schema.Never,
);

export const workspaceMembershipAttachParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedContextRevision: persistedRevisionEffectSchema,
  expectedWorkspaceRevision: persistedRevisionEffectSchema,
  projectId: protocolIdentifierEffectSchema,
  repositoryId: protocolIdentifierEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
});

export const workspaceSelectParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedActiveContextRevision: persistedRevisionEffectSchema,
  expectedActiveWorkspaceId: protocolIdentifierEffectSchema,
  expectedContextRevision: persistedRevisionEffectSchema,
  expectedWorkspaceRevision: persistedRevisionEffectSchema,
  projectId: protocolIdentifierEffectSchema,
  repositoryId: protocolIdentifierEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
});

export const workspaceRepositoryAttachParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: persistedRevisionEffectSchema,
  name: displayNameEffectSchema,
  rootPath: localPathEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
});

export const projectRegisterResultEffectSchema = Schema.Struct({
  checkout: workspaceCheckoutEffectSchema,
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("project.register"),
  project: projectEffectSchema,
  receipt: commandReceiptEffectSchema,
  repository: repositoryEffectSchema,
  workspace: workspaceEffectSchema,
});

export const projectListResultEffectSchema = Schema.Struct({
  items: Schema.Array(projectEffectSchema).check(
    Schema.isMaxLength(MAX_PAGE_SIZE),
  ),
  method: Schema.Literal("project.list"),
  nextCursor: Schema.optional(revisionEffectSchema),
});

export const projectShowResultEffectSchema = Schema.Struct({
  method: Schema.Literal("project.show"),
  project: projectEffectSchema,
  repositories: Schema.Array(repositoryEffectSchema).check(
    Schema.isMaxLength(MAX_PAGE_SIZE),
  ),
});

const projectContextRecordResultStructEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("project.context.record"),
  note: projectContextNoteEffectSchema,
  receipt: commandReceiptEffectSchema,
});

export const projectContextRecordResultEffectSchema =
  projectContextRecordResultStructEffectSchema.check(
    Schema.makeFilter(
      (value) =>
        value.receipt.method === "project.context.record" &&
        value.receipt.state === "succeeded" &&
        value.receipt.target.id === value.note.projectId &&
        value.receipt.target.type === "project",
      {
        expected: "a project context record receipt matching its project note",
      },
    ),
  );

export const projectContextListResultEffectSchema = Schema.Struct({
  items: Schema.Array(projectContextNoteEffectSchema).check(
    Schema.isMaxLength(MAX_PAGE_SIZE),
  ),
  method: Schema.Literal("project.context.list"),
  nextCursor: Schema.optional(revisionEffectSchema),
});

export const projectContextShowResultEffectSchema = Schema.Struct({
  method: Schema.Literal("project.context.show"),
  note: projectContextNoteEffectSchema,
});

export const workspaceListResultEffectSchema = Schema.Struct({
  items: Schema.Array(workspaceEffectSchema).check(
    Schema.isMaxLength(MAX_PAGE_SIZE),
  ),
  method: Schema.Literal("workspace.list"),
  nextCursor: Schema.optional(revisionEffectSchema),
});

export const workspaceShowResultEffectSchema = Schema.Struct({
  checkouts: Schema.Array(workspaceCheckoutEffectSchema).check(
    Schema.isMaxLength(MAX_PAGE_SIZE),
  ),
  method: Schema.Literal("workspace.show"),
  workspace: workspaceEffectSchema,
});

const workspaceContextMatchesWorkspace = (value: {
  readonly context: WorkspaceContextValue;
  readonly workspace: typeof workspaceEffectSchema.Type;
}): boolean =>
  value.context.workspaceId === value.workspace.id &&
  value.context.workspaceRevision === value.workspace.revision &&
  value.context.systemPromptInput.members.some(
    (member) => member.projectId === value.workspace.projectId,
  );

const workspaceMutationReceiptMatches = (
  value: {
    readonly receipt: typeof commandReceiptEffectSchema.Type;
    readonly workspace: typeof workspaceEffectSchema.Type;
  },
  method: "workspace.membership.attach" | "workspace.select",
): boolean =>
  value.receipt.aggregateRevision === value.workspace.revision &&
  value.receipt.method === method &&
  value.receipt.state === "succeeded" &&
  value.receipt.target.id === value.workspace.id &&
  value.receipt.target.type === "workspace";

const workspaceMembershipAttachResultStructEffectSchema = Schema.Struct({
  context: workspaceContextEffectSchema,
  delivery: Schema.Literals(["new", "duplicate"]),
  membership: workspaceMembershipEffectSchema,
  method: Schema.Literal("workspace.membership.attach"),
  receipt: commandReceiptEffectSchema,
  workspace: workspaceEffectSchema,
});

type WorkspaceMembershipAttachResultValue =
  typeof workspaceMembershipAttachResultStructEffectSchema.Type;

const workspaceMembershipAttachResultIsConsistent = (
  value: WorkspaceMembershipAttachResultValue,
): boolean =>
  workspaceContextMatchesWorkspace(value) &&
  workspaceMutationReceiptMatches(value, "workspace.membership.attach") &&
  value.membership.workspaceId === value.workspace.id &&
  value.context.systemPromptInput.members.some(
    (member) => membershipKey(member) === membershipKey(value.membership),
  );

export const workspaceMembershipAttachResultEffectSchema =
  workspaceMembershipAttachResultStructEffectSchema.check(
    Schema.makeFilter(workspaceMembershipAttachResultIsConsistent, {
      expected:
        "an attached Workspace membership with matching context and receipt",
    }),
  );

const workspaceSelectResultStructEffectSchema = Schema.Struct({
  context: workspaceContextEffectSchema,
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("workspace.select"),
  receipt: commandReceiptEffectSchema,
  workspace: workspaceEffectSchema,
});

type WorkspaceSelectResultValue =
  typeof workspaceSelectResultStructEffectSchema.Type;

const workspaceSelectResultIsConsistent = (
  value: WorkspaceSelectResultValue,
): boolean =>
  workspaceContextMatchesWorkspace(value) &&
  workspaceMutationReceiptMatches(value, "workspace.select");

export const workspaceSelectResultEffectSchema =
  workspaceSelectResultStructEffectSchema.check(
    Schema.makeFilter(workspaceSelectResultIsConsistent, {
      expected: "a selected Workspace context with a matching receipt",
    }),
  );

const workspaceContextShowResultStructEffectSchema = Schema.Struct({
  context: workspaceContextEffectSchema,
  method: Schema.Literal("workspace.context.show"),
  workspace: workspaceEffectSchema,
});

export const workspaceContextShowResultEffectSchema =
  workspaceContextShowResultStructEffectSchema.check(
    Schema.makeFilter(workspaceContextMatchesWorkspace, {
      expected: "a Workspace context matching the returned Workspace",
    }),
  );

export const workspaceRepositoryAttachResultEffectSchema = Schema.Struct({
  checkout: workspaceCheckoutEffectSchema,
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("workspace.repository.attach"),
  receipt: commandReceiptEffectSchema,
  repository: repositoryEffectSchema,
  workspace: workspaceEffectSchema,
});

export const projectWorkspaceRequestPayloadEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("project.create.preview"),
    parameters: projectCreatePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.create.confirm"),
    parameters: projectCreateConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.rename.preview"),
    parameters: projectRenamePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.rename.confirm"),
    parameters: projectRenameConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.archive.preview"),
    parameters: projectArchivePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.archive.confirm"),
    parameters: projectArchiveConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.restore.preview"),
    parameters: projectRestorePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.restore.confirm"),
    parameters: projectRestoreConfirmParametersEffectSchema,
  }),
  ...projectKnowledgeRequestPayloadEffectSchemas,
  Schema.Struct({
    method: Schema.Literal("project.instructions.change.preview"),
    parameters: projectInstructionsChangePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.instructions.change.confirm"),
    parameters: projectInstructionsChangeConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.instructions.show"),
    parameters: projectInstructionsShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.context.list"),
    parameters: projectContextListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.context.record"),
    parameters: projectContextRecordParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.context.show"),
    parameters: projectContextShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.register"),
    parameters: projectRegisterParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.list"),
    parameters: projectListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.show"),
    parameters: projectShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("workspace.context.show"),
    parameters: workspaceContextShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("workspace.list"),
    parameters: workspaceListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("workspace.membership.attach"),
    parameters: workspaceMembershipAttachParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("workspace.select"),
    parameters: workspaceSelectParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("workspace.show"),
    parameters: workspaceShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("workspace.repository.attach"),
    parameters: workspaceRepositoryAttachParametersEffectSchema,
  }),
  ...workspaceGitRequestPayloadEffectSchemas,
  ...workspaceCodeHostRequestPayloadEffectSchemas,
  ...projectDiscoverRequestPayloadEffectSchemas,
]);

export const projectWorkspaceSuccessResultEffectSchema = Schema.Union([
  projectCreatePreviewResultEffectSchema,
  projectCreateConfirmResultEffectSchema,
  projectRenamePreviewResultEffectSchema,
  projectRenameConfirmResultEffectSchema,
  projectArchivePreviewResultEffectSchema,
  projectArchiveConfirmResultEffectSchema,
  projectRestorePreviewResultEffectSchema,
  projectRestoreConfirmResultEffectSchema,
  projectInstructionsChangePreviewResultEffectSchema,
  projectInstructionsChangeConfirmResultEffectSchema,
  projectInstructionsShowResultEffectSchema,
  ...projectKnowledgeSuccessResultEffectSchemas,
  projectContextListResultEffectSchema,
  projectContextRecordResultEffectSchema,
  projectContextShowResultEffectSchema,
  projectRegisterResultEffectSchema,
  projectListResultEffectSchema,
  projectShowResultEffectSchema,
  workspaceContextShowResultEffectSchema,
  workspaceListResultEffectSchema,
  workspaceMembershipAttachResultEffectSchema,
  workspaceSelectResultEffectSchema,
  workspaceShowResultEffectSchema,
  workspaceRepositoryAttachResultEffectSchema,
  ...workspaceGitSuccessResultEffectSchemas,
  ...workspaceCodeHostSuccessResultEffectSchemas,
  ...projectDiscoverSuccessResultEffectSchemas,
]);
