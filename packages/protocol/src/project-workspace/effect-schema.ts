import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema } from "../envelope-effect-schema.js";
import { recordedAtEffectSchema } from "../temporal/recorded-at.js";

import {
  PROJECT_SCHEMA_VERSION,
  REPOSITORY_SCHEMA_VERSION,
  WORKSPACE_CHECKOUT_SCHEMA_VERSION,
  WORKSPACE_SCHEMA_VERSION,
} from "./version.js";

const MAX_DISPLAY_NAME_CHARACTERS = 128;
const MAX_PATH_CHARACTERS = 4096;
const MAX_PAGE_SIZE = 100;

const isSafeDisplayName = (value: string): boolean =>
  Array.from(value, (character) => {
    const point = character.codePointAt(0);
    return (
      point !== undefined &&
      point > 31 &&
      (point < 127 || point > 159) &&
      point !== 8232 &&
      point !== 8233
    );
  }).every(Boolean);

const revisionEffectSchema = aggregateRevisionEffectSchema;

const displayNameEffectSchema = Schema.Trim.check(
  Schema.isLengthBetween(1, MAX_DISPLAY_NAME_CHARACTERS),
  Schema.makeFilter(isSafeDisplayName, {
    expected: "a display name without terminal or line controls",
  }),
);

const localPathEffectSchema = Schema.String.check(
  Schema.isLengthBetween(1, MAX_PATH_CHARACTERS),
);

const gitRevisionEffectSchema = Schema.String.check(
  Schema.isLengthBetween(40, 64),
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
  createdAt: recordedAtEffectSchema,
  id: protocolIdentifierEffectSchema,
  name: displayNameEffectSchema,
  revision: revisionEffectSchema,
  schemaVersion: Schema.Literal(PROJECT_SCHEMA_VERSION),
  updatedAt: recordedAtEffectSchema,
});

export const repositoryEffectSchema = Schema.Struct({
  createdAt: recordedAtEffectSchema,
  id: protocolIdentifierEffectSchema,
  locationId: protocolIdentifierEffectSchema,
  name: displayNameEffectSchema,
  projectId: protocolIdentifierEffectSchema,
  revision: revisionEffectSchema,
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
  revision: revisionEffectSchema,
  schemaVersion: Schema.Literal(WORKSPACE_SCHEMA_VERSION),
  state: Schema.Literals(["provisioning", "ready", "removing", "failed"]),
  updatedAt: recordedAtEffectSchema,
});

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
  revision: revisionEffectSchema,
  role: Schema.Literals(["primary", "attached"]),
  schemaVersion: Schema.Literal(WORKSPACE_CHECKOUT_SCHEMA_VERSION),
  state: Schema.Literals(["provisioning", "ready", "removing", "failed"]),
  updatedAt: recordedAtEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
});

const pageParametersEffectSchema = Schema.Struct({
  afterCursor: revisionEffectSchema,
  limit: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(MAX_PAGE_SIZE),
  ),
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

export const workspaceListParametersEffectSchema = Schema.Struct({
  ...pageParametersEffectSchema.fields,
  projectId: protocolIdentifierEffectSchema,
});

export const workspaceShowParametersEffectSchema = Schema.Struct({
  workspaceId: protocolIdentifierEffectSchema,
});

export const workspaceRepositoryAttachParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: revisionEffectSchema,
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
    method: Schema.Literal("workspace.list"),
    parameters: workspaceListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("workspace.show"),
    parameters: workspaceShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("workspace.repository.attach"),
    parameters: workspaceRepositoryAttachParametersEffectSchema,
  }),
]);

export const projectWorkspaceSuccessResultEffectSchema = Schema.Union([
  projectRegisterResultEffectSchema,
  projectListResultEffectSchema,
  projectShowResultEffectSchema,
  workspaceListResultEffectSchema,
  workspaceShowResultEffectSchema,
  workspaceRepositoryAttachResultEffectSchema,
]);
