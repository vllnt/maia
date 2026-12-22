import {
  PR_MERGE_METHODS,
  type PrMergeConfirmParameters,
} from "@maiaos/protocol";
import { Effect, Option, Schema } from "effect";

import type {
  GhRestRequest,
  GhWriteFailure,
  GhWriteReason,
} from "../../github/host/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
  type NodeRuntimeErrorCode,
} from "../../runtime/errors/index.js";

type MergeMethod = PrMergeConfirmParameters["mergeMethod"];

/** The one REST call the ship and merge steps make through the host's `gh`. */
export type ShipRest = (
  request: GhRestRequest,
) => Effect.Effect<string, GhWriteFailure>;

/** A repository as a ship and a merge read it. */
export type CodeHostRepository = {
  readonly allowedMethods: readonly MergeMethod[];
  readonly defaultBranch: string;
};

/** An open or merged pull request as the code host reads it now. */
export type CodeHostPull = {
  readonly base: string;
  readonly body: string;
  readonly draft: boolean;
  readonly head: string;
  readonly headRevision: string;
  /** The merge commit once the code host merged it. */
  readonly mergeRevision?: string;
  readonly mergeState: string;
  readonly number: number;
  readonly state: "closed" | "open";
  readonly title: string;
  readonly url: string;
};

/** The signed-in account a ship's commit names as its author. */
export type CodeHostAuthor = {
  readonly email: string;
  readonly name: string;
};

const REASON_TEXT: Readonly<Record<GhWriteReason, string>> = {
  conflict: "the code host's state changed since the preview",
  forbidden:
    "the gh sign-in may not do this on the repository; it needs write access",
  ["gh_missing"]: "the gh CLI is not on this Node's PATH",
  ["host_authority_off"]:
    'host authority is off on this Node; its owner turns it on with host_authority = "enabled" under [node] in config.toml',
  ["not_found"]:
    "the repository or pull request was not found for the gh sign-in",
  ["rate_limited"]: "the code host rate-limited the gh sign-in; try later",
  rejected: "the code host refused the change",
  ["signed_out"]:
    "the gh CLI is signed out; run gh auth login as the user the Node runs as",
  unavailable: "the code host could not be reached or gh did not answer",
};

const CODE_OF: Readonly<Record<GhWriteReason, NodeRuntimeErrorCode>> = {
  conflict: "storage_conflict",
  forbidden: "authentication_failed",
  ["gh_missing"]: "configuration_invalid",
  ["host_authority_off"]: "configuration_invalid",
  ["not_found"]: "resource_not_found",
  ["rate_limited"]: "repository_unavailable",
  rejected: "storage_conflict",
  ["signed_out"]: "configuration_invalid",
  unavailable: "repository_unavailable",
};

/** A refusal that names the step and why, never the code host's own text. */
export const codeHostFailure =
  (step: string) =>
  ({ reason }: GhWriteFailure): NodeRuntimeError =>
    makeNodeRuntimeError(
      CODE_OF[reason],
      `${step} failed: ${REASON_TEXT[reason]}.`,
      reason === "rate_limited" || reason === "unavailable",
    );

const invalidAnswer = (step: string) =>
  makeNodeRuntimeError(
    "repository_unavailable",
    `${step} failed: the code host answered in a form the Node does not read.`,
    true,
  );

const decode =
  <TValue>(schema: Schema.Codec<TValue, unknown>, step: string) =>
  (body: string): Effect.Effect<TValue, NodeRuntimeError> =>
    Option.match(
      Schema.decodeUnknownOption(Schema.fromJsonString(schema))(body),
      {
        onNone: () => Effect.fail(invalidAnswer(step)),
        onSome: Effect.succeed,
      },
    );

const call =
  <TValue>(
    rest: ShipRest,
    schema: Schema.Codec<TValue, unknown>,
    step: string,
  ) =>
  (request: GhRestRequest): Effect.Effect<TValue, NodeRuntimeError> =>
    rest(request).pipe(
      Effect.mapError(codeHostFailure(step)),
      Effect.flatMap(decode(schema, step)),
    );

const repositorySchema = Schema.Struct({
  ["allow_merge_commit"]: Schema.optional(Schema.Boolean),
  ["allow_rebase_merge"]: Schema.optional(Schema.Boolean),
  ["allow_squash_merge"]: Schema.optional(Schema.Boolean),
  ["default_branch"]: Schema.String.check(Schema.isBetweenLength(1, 255)),
});

const revision = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40,64}$/u));
const webUrl = Schema.String.check(
  Schema.isMaxLength(2048),
  Schema.isPattern(/^https:\/\/[!-~]+$/u),
);
const pullSchema = Schema.Struct({
  base: Schema.Struct({ ref: Schema.String }),
  body: Schema.optional(Schema.NullOr(Schema.String)),
  draft: Schema.optional(Schema.Boolean),
  head: Schema.Struct({ ref: Schema.String, sha: revision }),
  ["html_url"]: webUrl,
  ["merge_commit_sha"]: Schema.optional(Schema.NullOr(revision)),
  ["mergeable_state"]: Schema.optional(Schema.String),
  merged: Schema.optional(Schema.Boolean),
  number: Schema.Int,
  state: Schema.Literals(["closed", "open"]),
  title: Schema.String,
});
type PullBody = typeof pullSchema.Type;

const pullOf = (pull: PullBody): CodeHostPull => ({
  base: pull.base.ref,
  body: pull.body ?? "",
  draft: pull.draft ?? false,
  head: pull.head.ref,
  headRevision: pull.head.sha,
  mergeState: (pull.mergeable_state ?? "unknown").slice(0, 32) || "unknown",
  ...(pull.merged === true && typeof pull.merge_commit_sha === "string"
    ? { mergeRevision: pull.merge_commit_sha }
    : {}),
  number: pull.number,
  state: pull.state,
  title: pull.title,
  url: pull.html_url,
});

/**
 * The methods a repository allows, in the order the Node prefers them;
 * a repository that names none allows GitHub's default, a merge commit.
 */
const allowedOf = (
  body: typeof repositorySchema.Type,
): readonly MergeMethod[] => {
  const flags: Readonly<Record<MergeMethod, boolean | undefined>> = {
    merge: body.allow_merge_commit,
    rebase: body.allow_rebase_merge,
    squash: body.allow_squash_merge,
  };
  const allowed = PR_MERGE_METHODS.filter((method) => flags[method] === true);
  return allowed.length === 0 ? ["merge"] : allowed;
};

/** The repository's default branch and the merge methods it allows. */
export const readRepository = (rest: ShipRest, repository: string) =>
  call(
    rest,
    repositorySchema,
    "Reading the repository",
  )({ method: "GET", path: `repos/${repository}` }).pipe(
    Effect.map((body): CodeHostRepository => ({
      allowedMethods: allowedOf(body),
      defaultBranch: body.default_branch,
    })),
  );

/** The open pull request from the branch, or none. */
export const findOpenPull = (
  rest: ShipRest,
  repository: string,
  branch: string,
) =>
  call(
    rest,
    Schema.Array(pullSchema),
    "Finding the open pull request",
  )({
    method: "GET",
    path: `repos/${repository}/pulls?head=${encodeURIComponent(`${repository.split("/")[0] ?? ""}:${branch}`)}&state=open&per_page=2`,
  }).pipe(
    Effect.map((pulls) => Option.map(Option.fromNullishOr(pulls[0]), pullOf)),
  );

/** One pull request as the code host reads it now. */
export const readPull = (rest: ShipRest, repository: string, number: number) =>
  call(
    rest,
    pullSchema,
    "Reading the pull request",
  )({
    method: "GET",
    path: `repos/${repository}/pulls/${String(number)}`,
  }).pipe(Effect.map(pullOf));

/** Opens a pull request from the branch. */
export const createPull = (
  rest: ShipRest,
  repository: string,
  pull: {
    readonly base: string;
    readonly body: string;
    readonly branch: string;
    readonly draft: boolean;
    readonly title: string;
  },
) =>
  call(
    rest,
    pullSchema,
    "Opening the pull request",
  )({
    fields: {
      base: pull.base,
      body: pull.body,
      draft: pull.draft,
      head: pull.branch,
      title: pull.title,
    },
    method: "POST",
    path: `repos/${repository}/pulls`,
  }).pipe(Effect.map(pullOf));

/** Replaces an open pull request's title and body; its draft state stays. */
export const updatePull = (
  rest: ShipRest,
  repository: string,
  pull: {
    readonly body: string;
    readonly number: number;
    readonly title: string;
  },
) =>
  call(
    rest,
    pullSchema,
    "Updating the pull request",
  )({
    fields: { body: pull.body, title: pull.title },
    method: "PATCH",
    path: `repos/${repository}/pulls/${String(pull.number)}`,
  }).pipe(Effect.map(pullOf));

const mergedSchema = Schema.Struct({ merged: Schema.Boolean, sha: revision });

const headMoved = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The pull request's head moved since the merge preview; preview it again.",
    true,
  );

/**
 * Merges at the head the person confirmed and no other: the code host refuses
 * with a conflict when the head moved, which the Node names as such.
 */
export const mergePull = (
  rest: ShipRest,
  repository: string,
  merge: {
    readonly headRevision: string;
    readonly mergeMethod: MergeMethod;
    readonly number: number;
  },
) =>
  rest({
    fields: { ["merge_method"]: merge.mergeMethod, sha: merge.headRevision },
    method: "PUT",
    path: `repos/${repository}/pulls/${String(merge.number)}/merge`,
  }).pipe(
    Effect.mapError((failure) =>
      failure.reason === "conflict"
        ? headMoved()
        : codeHostFailure("Merging the pull request")(failure),
    ),
    Effect.flatMap(decode(mergedSchema, "Merging the pull request")),
    Effect.filterOrFail(
      ({ merged }) => merged,
      () =>
        makeNodeRuntimeError(
          "storage_conflict",
          "Merging the pull request failed: the code host did not merge it.",
        ),
    ),
    Effect.map(({ sha }) => sha),
  );

const userSchema = Schema.Struct({
  id: Schema.Int,
  login: Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/u),
  ),
  name: Schema.optional(Schema.NullOr(Schema.String)),
});

/** The signed-in account, as its private commit address: never a personal one. */
export const readAuthor = (rest: ShipRest) =>
  call(
    rest,
    userSchema,
    "Reading the gh sign-in",
  )({ method: "GET", path: "user" }).pipe(
    Effect.map((user): CodeHostAuthor => ({
      email: `${String(user.id)}+${user.login}@users.noreply.github.com`,
      name: (user.name ?? "").trim().slice(0, 255) || user.login,
    })),
  );
