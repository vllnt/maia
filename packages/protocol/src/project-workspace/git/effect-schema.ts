import * as Schema from "effect/Schema";

import {
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../../envelope/effect-schema.js";
import { hasControlCharacter } from "../../envelope/index.js";
import {
  KNOWN_CODE_HOSTS,
  MAX_WORKSPACE_BRANCH_NAME_BYTES,
  MAX_WORKSPACE_BRANCHES_PAGE,
} from "../policy/index.js";

const utf8 = new TextEncoder();

const boundedText = (maximumBytes: number, expected: string) =>
  Schema.String.check(
    Schema.makeFilter(
      (value) =>
        value.length > 0 &&
        utf8.encode(value).byteLength <= maximumBytes &&
        !hasControlCharacter(value),
      { expected },
    ),
  );

const branchNameEffectSchema = boundedText(
  MAX_WORKSPACE_BRANCH_NAME_BYTES,
  "a branch name of up to 1024 bytes without control characters",
);

const gitRevisionEffectSchema = Schema.String.check(
  Schema.isPattern(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u),
);

/** The last full ref of a page (`refs/heads/...` or `refs/remotes/...`); pass it back unchanged. */
const branchCursorEffectSchema = boundedText(
  MAX_WORKSPACE_BRANCH_NAME_BYTES,
  "a branch cursor a previous page returned",
).check(Schema.isPattern(/^refs\/(?:heads|remotes)\//u));

/**
 * The branches of a Workspace's checkout, local ones before remote-tracking
 * ones, each group sorted by name. `query` keeps the names that contain
 * it, ignoring case. The Node reads the checkout's refs as they are and never
 * fetches, so remote-tracking branches are as fresh as the last fetch.
 */
export const workspaceBranchesListParametersEffectSchema = Schema.Struct({
  afterCursor: Schema.optional(branchCursorEffectSchema),
  kind: Schema.optional(Schema.Literals(["all", "local", "remote"])),
  limit: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(MAX_WORKSPACE_BRANCHES_PAGE),
  ),
  query: Schema.optional(
    boundedText(255, "a query of up to 255 bytes without control characters"),
  ),
  workspaceId: protocolIdentifierEffectSchema,
});

/**
 * One branch: `name` is short (`main`, `origin/main`); `current` marks the
 * branch the checkout has checked out; `upstream` is the remote-tracking
 * branch a local branch follows; `committedAt` is its tip's committer date.
 */
const workspaceBranchEffectSchema = Schema.Struct({
  committedAt: Schema.optional(recordedAtEffectSchema),
  current: Schema.Boolean,
  headRevision: gitRevisionEffectSchema,
  kind: Schema.Literals(["local", "remote"]),
  name: branchNameEffectSchema,
  upstream: Schema.optional(branchNameEffectSchema),
});

export const workspaceBranchesListResultEffectSchema = Schema.Struct({
  items: Schema.Array(workspaceBranchEffectSchema).check(
    Schema.isMaxLength(MAX_WORKSPACE_BRANCHES_PAGE),
  ),
  method: Schema.Literal("workspace.branches.list"),
  nextCursor: Schema.optional(branchCursorEffectSchema),
});

export const workspaceCodeHostShowParametersEffectSchema = Schema.Struct({
  workspaceId: protocolIdentifierEffectSchema,
});

/**
 * The code host a Workspace's repository uses, from its checkout's remote,
 * read without the network: the remote the current branch's upstream uses,
 * else `origin`. `kind` is a host Maia supports or `unknown`; `host` and
 * `repository` come from the remote's URL, whose user name, password or token
 * the Node never returns. A checkout with no such remote answers `unknown`
 * alone.
 */
export const workspaceCodeHostShowResultEffectSchema = Schema.Struct({
  host: Schema.optional(boundedText(255, "a host name of up to 255 bytes")),
  kind: Schema.Literals([
    ...KNOWN_CODE_HOSTS.map(({ kind }) => kind),
    "unknown",
  ]),
  method: Schema.Literal("workspace.code-host.show"),
  remote: Schema.optional(branchNameEffectSchema),
  repository: Schema.optional(
    boundedText(1024, "a repository path of up to 1024 bytes"),
  ),
  workspaceId: protocolIdentifierEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.kind === "unknown" ||
      (result.host !== undefined && result.repository !== undefined),
    { expected: "a known code host with its host and repository" },
  ),
);

export const workspaceGitRequestPayloadEffectSchemas = [
  Schema.Struct({
    method: Schema.Literal("workspace.branches.list"),
    parameters: workspaceBranchesListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("workspace.code-host.show"),
    parameters: workspaceCodeHostShowParametersEffectSchema,
  }),
] as const;

export const workspaceGitSuccessResultEffectSchemas = [
  workspaceBranchesListResultEffectSchema,
  workspaceCodeHostShowResultEffectSchema,
] as const;
