import * as Schema from "effect/Schema";

import {
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../../envelope/effect-schema.js";
import { hasControlCharacter } from "../../envelope/index.js";
import { prWebUrlEffectSchema } from "../../github/effect-schema.js";
import {
  MAX_CODE_HOST_LIST_LABELS,
  MAX_CODE_HOST_LIST_PAGE,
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

const hostName = boundedText(255, "a host name of up to 255 bytes");
const repositoryPath = boundedText(
  1024,
  "a repository path of up to 1024 bytes",
);
const sentence = boundedText(1024, "a sentence of up to 1024 bytes");
/** A code host account's login; a managed user's has `_shortcode`, a bot's ends in `[bot]`. */
const login = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{0,62}(?:\[bot\])?$/u),
);
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const itemNumber = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
/** An opaque page cursor the code host gave; pass it back unchanged. */
const listCursor = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9+/=_-]{1,256}$/u),
);

/**
 * What the person the Node reads as may do in the repository, from the code
 * host's own answer (GitHub's `viewerPermission`).
 */
const codeHostPermissionEffectSchema = Schema.Literals([
  "read",
  "triage",
  "write",
  "maintain",
  "admin",
]);

/** Readable: the host's CLI has a sign-in and the repository answers. */
const connected = Schema.Struct({
  host: hostName,
  permission: codeHostPermissionEffectSchema,
  repository: repositoryPath,
  state: Schema.Literal("connected"),
  viewer: login,
});

/**
 * Not readable, though the repository is on a supported host: `gh_missing`
 * (no `gh` on the Node's PATH), `gh_signed_out`, `no_access` (the host
 * answers not found or forbidden), `host_authority_off`, `rate_limited` and
 * `unavailable` (the host did not answer in time). `reason` names what is
 * missing and how to fix it; `command` is the one command that fixes it, when
 * there is one.
 */
const refused = Schema.Struct({
  command: Schema.optional(boundedText(255, "a command of up to 255 bytes")),
  host: hostName,
  reason: sentence,
  repository: repositoryPath,
  state: Schema.Literals([
    "gh_missing",
    "gh_signed_out",
    "host_authority_off",
    "no_access",
    "rate_limited",
    "unavailable",
  ]),
});

/** The checkout's remote is on a host Maia does not read, or is a local path. */
const notSupported = Schema.Struct({
  host: Schema.optional(hostName),
  reason: sentence,
  remote: boundedText(1024, "a remote name of up to 1024 bytes"),
  repository: Schema.optional(repositoryPath),
  state: Schema.Literal("not_supported"),
});

/** The checkout has no remote the current branch tracks and no `origin`. */
const noRemote = Schema.Struct({
  reason: sentence,
  state: Schema.Literal("no_remote"),
});

/** Whether Maia may read a Workspace's repository on its code host, and if not, why. */
export const codeHostAccessEffectSchema = Schema.Union([
  connected,
  refused,
  notSupported,
  noRemote,
]);

const refreshParameter = {
  /** Read the code host now instead of answering from the Node's cache. */
  refresh: Schema.optional(Schema.Boolean),
  workspaceId: protocolIdentifierEffectSchema,
};

export const workspaceCodeHostAccessShowParametersEffectSchema =
  Schema.Struct(refreshParameter);

/**
 * How fresh a cached answer is: `observedAt` is when the Node read the code
 * host; `refreshing` says a newer read is under way; `refreshError` says the
 * last refresh failed and the answer is the older one.
 */
const freshness = {
  observedAt: recordedAtEffectSchema,
  refreshError: Schema.optional(
    Schema.Literals(["rate_limited", "unavailable"]),
  ),
  refreshing: Schema.Boolean,
  workspaceId: protocolIdentifierEffectSchema,
};

export const workspaceCodeHostAccessShowResultEffectSchema = Schema.Struct({
  ...freshness,
  access: codeHostAccessEffectSchema,
  method: Schema.Literal("workspace.code-host.access.show"),
});

const listParameters = {
  ...refreshParameter,
  afterCursor: Schema.optional(listCursor),
  limit: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(MAX_CODE_HOST_LIST_PAGE),
  ),
  /** Keeps the items that the person the Node reads as opened. */
  mine: Schema.optional(Schema.Boolean),
  state: Schema.Literals(["open", "closed"]),
};

/**
 * One page of a Workspace's repository's pull requests, the last
 * updated first. `draft` keeps drafts (`true`) or the others (`false`).
 */
export const workspaceCodeHostPullRequestsListParametersEffectSchema =
  Schema.Struct({ ...listParameters, draft: Schema.optional(Schema.Boolean) });

export const workspaceCodeHostIssuesListParametersEffectSchema =
  Schema.Struct(listParameters);

const itemFields = {
  author: Schema.optional(login),
  number: itemNumber,
  title: boundedText(1024, "a title of up to 1024 bytes"),
  updatedAt: recordedAtEffectSchema,
  url: prWebUrlEffectSchema,
};

/**
 * One pull request. `checks` rolls up the head commit's checks; `review` is
 * the review decision the repository's rules give; `mergeable` is absent
 * while the host has not computed it. `sessionId` names the Maia Session that
 * linked it, the latest link when more than one did.
 */
export const codeHostPullRequestEffectSchema = Schema.Struct({
  ...itemFields,
  checks: Schema.optional(Schema.Literals(["failing", "passing", "pending"])),
  draft: Schema.Boolean,
  mergeable: Schema.optional(Schema.Literals(["conflicting", "mergeable"])),
  review: Schema.optional(
    Schema.Literals(["approved", "changes_requested", "review_required"]),
  ),
  sessionId: Schema.optional(protocolIdentifierEffectSchema),
  state: Schema.Literals(["closed", "merged", "open"]),
});

const names = (expected: string) =>
  Schema.Array(boundedText(255, expected)).check(
    Schema.isMaxLength(MAX_CODE_HOST_LIST_LABELS),
  );

export const codeHostIssueEffectSchema = Schema.Struct({
  ...itemFields,
  assignees: Schema.Array(login).check(
    Schema.isMaxLength(MAX_CODE_HOST_LIST_LABELS),
  ),
  comments: count,
  labels: names("a label of up to 255 bytes"),
  state: Schema.Literals(["closed", "open"]),
});

/** A list holds no items unless the repository is readable. */
const itemsOnlyWhenConnected = Schema.makeFilter(
  (result: {
    readonly access: { readonly state: string };
    readonly items: readonly unknown[];
    readonly nextCursor?: string;
  }) =>
    result.access.state === "connected" ||
    (result.items.length === 0 && result.nextCursor === undefined),
  { expected: "no items unless the repository is readable" },
);

const listResult = <TItem extends Schema.Top, TMethod extends string>(
  method: TMethod,
  item: TItem,
) =>
  Schema.Struct({
    ...freshness,
    access: codeHostAccessEffectSchema,
    items: Schema.Array(item).check(
      Schema.isMaxLength(MAX_CODE_HOST_LIST_PAGE),
    ),
    method: Schema.Literal(method),
    nextCursor: Schema.optional(listCursor),
  }).check(itemsOnlyWhenConnected);

export const workspaceCodeHostPullRequestsListResultEffectSchema = listResult(
  "workspace.code-host.pull-requests.list",
  codeHostPullRequestEffectSchema,
);

export const workspaceCodeHostIssuesListResultEffectSchema = listResult(
  "workspace.code-host.issues.list",
  codeHostIssueEffectSchema,
);

export const workspaceCodeHostRequestPayloadEffectSchemas = [
  Schema.Struct({
    method: Schema.Literal("workspace.code-host.access.show"),
    parameters: workspaceCodeHostAccessShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("workspace.code-host.pull-requests.list"),
    parameters: workspaceCodeHostPullRequestsListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("workspace.code-host.issues.list"),
    parameters: workspaceCodeHostIssuesListParametersEffectSchema,
  }),
] as const;

export const workspaceCodeHostSuccessResultEffectSchemas = [
  workspaceCodeHostAccessShowResultEffectSchema,
  workspaceCodeHostPullRequestsListResultEffectSchema,
  workspaceCodeHostIssuesListResultEffectSchema,
] as const;
