import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../../command-receipt/effect-schema.js";
import {
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema as at,
} from "../../envelope/effect-schema.js";
import {
  sessionChangeProposalEffectSchema,
  sessionDiffResultEffectSchema,
} from "../../session/effect-schema.js";

/** A full Git object id, the one a Session's diff names its base by. */
const revision = sessionDiffResultEffectSchema.fields.baseRevision;

/** How the code host merges a pull request; a repository allows one or more. */
export const PR_MERGE_METHODS = ["squash", "merge", "rebase"] as const;

/** A merge receipt's target: the pull request, named by `pullRequestTargetId`. */
export const PULL_REQUEST_TARGET_TYPE = "pull-request" as const;

/** A pull request as a receipt names it: `owner:name:number`, an identifier the envelope admits. */
export const pullRequestTargetId = (
  repository: string,
  number: number,
): string => `${repository.replace("/", ":")}:${String(number)}`;

const mergeMethod = Schema.Literals(PR_MERGE_METHODS);
/** `owner/name`; a name of `.` or `..` would climb out of the API path. */
const repository = Schema.String.check(
  Schema.isPattern(
    /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/u,
  ),
);
const pullNumber = Schema.Int.check(
  Schema.isBetween({ maximum: 1_000_000_000, minimum: 1 }),
);
const branch = Schema.String.check(Schema.isBetweenLength(1, 255));
const webUrl = Schema.String.check(
  Schema.isMaxLength(2048),
  Schema.isPattern(/^https:\/\/[!-~]+$/u),
);

const target = {
  commandId: id,
  number: pullNumber,
  repository,
};

/**
 * A person previews merging an open pull request. `mergeMethod` picks one the
 * repository allows; absent, the Node takes squash when allowed, else the
 * one the repository allows. A Session's proposal pins
 * `expectedHeadRevision`, so the person merges the head it saw or nothing.
 */
export const prMergePreviewParametersEffectSchema = Schema.Struct({
  ...target,
  expectedHeadRevision: Schema.optional(revision),
  mergeMethod: Schema.optional(mergeMethod),
});

/** What a merge preview seals and its confirmation repeats: the head is the compare-and-set. */
const mergeConfirmation = {
  ...target,
  headRevision: revision,
  inputDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  mergeMethod,
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  validUntil: at,
};

export const prMergeConfirmParametersEffectSchema =
  Schema.Struct(mergeConfirmation);

/**
 * The open pull request a confirmation would merge, as the code host reads
 * now: its head, base, title, the methods its repository allows, and its
 * merge state as the code host names it (`clean`, `blocked`, `behind`...).
 */
export const prMergePreviewResultEffectSchema = Schema.Struct({
  ...mergeConfirmation,
  allowedMethods: Schema.Array(mergeMethod).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(PR_MERGE_METHODS.length),
  ),
  base: branch,
  head: branch,
  mergeState: Schema.String.check(Schema.isBetweenLength(1, 32)),
  method: Schema.Literal("pr.merge.preview"),
  proposal: sessionChangeProposalEffectSchema,
  title: Schema.String.check(Schema.isBetweenLength(1, 1024)),
  url: webUrl,
}).check(
  Schema.makeFilter(
    (preview) => preview.allowedMethods.includes(preview.mergeMethod),
    { expected: "a merge method the repository allows" },
  ),
);

/** The merged pull request under its receipt: the head it merged and the commit the merge made. */
export const prMergeConfirmResultEffectSchema = Schema.Struct({
  ...target,
  delivery: Schema.Literals(["new", "duplicate"]),
  headRevision: revision,
  mergeMethod,
  mergeRevision: revision,
  method: Schema.Literal("pr.merge.confirm"),
  receipt: commandReceiptEffectSchema,
  url: webUrl,
});

export const prMergeRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("pr.merge.preview"),
    parameters: prMergePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("pr.merge.confirm"),
    parameters: prMergeConfirmParametersEffectSchema,
  }),
]);

export const prMergeResultEffectSchema = Schema.Union([
  prMergePreviewResultEffectSchema,
  prMergeConfirmResultEffectSchema,
]);
