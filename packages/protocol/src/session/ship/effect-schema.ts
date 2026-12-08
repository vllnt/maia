import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../../command-receipt/effect-schema.js";
import {
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema as at,
} from "../../envelope/effect-schema.js";
import { hasControlCharacter } from "../../envelope/index.js";
import {
  sessionChangeProposalEffectSchema,
  sessionDiffResultEffectSchema,
} from "../effect-schema.js";

/** A full Git object id, the one a Session's diff names its base by. */
const revision = sessionDiffResultEffectSchema.fields.baseRevision;

/** A ship's commit message, in UTF-8 bytes. */
export const MAX_SHIP_MESSAGE_BYTES = 8192;
/** A pull request title, in UTF-8 bytes. */
export const MAX_SHIP_TITLE_BYTES = 256;
/** A pull request body, in UTF-8 bytes. */
export const MAX_SHIP_BODY_BYTES = 32_768;

const utf8 = new TextEncoder();

/** Text of 1 to `limit` bytes, no control character but a line break or tab where `lines` allows them. */
const text = (limit: number, lines: boolean) =>
  Schema.String.check(
    Schema.makeFilter(
      (value) =>
        value.trim().length > 0 &&
        utf8.encode(value).byteLength <= limit &&
        !hasControlCharacter(lines ? value.replaceAll(/[\n\t]/gu, "") : value),
      {
        expected: lines
          ? `text of 1 to ${String(limit)} bytes without control characters but line breaks and tabs`
          : `one line of 1 to ${String(limit)} bytes`,
      },
    ),
  );

const message = text(MAX_SHIP_MESSAGE_BYTES, true);
const title = text(MAX_SHIP_TITLE_BYTES, false);
/** A body may be empty: a repository without a template opens its pull request without one. */
const body = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      value.length === 0 || Schema.is(text(MAX_SHIP_BODY_BYTES, true))(value),
    { expected: `a body of up to ${String(MAX_SHIP_BODY_BYTES)} bytes` },
  ),
);
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
/** `owner/name` on the code host. */
const repository = Schema.String.check(
  Schema.isPattern(
    /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/u,
  ),
);
/** A branch name as Git and the code host print it. */
const branch = Schema.String.check(
  Schema.isBetweenLength(1, 255),
  Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9._/@+-]*$/u),
);
const pullNumber = Schema.Int.check(
  Schema.isBetween({ maximum: 1_000_000_000, minimum: 1 }),
);
const webUrl = Schema.String.check(
  Schema.isMaxLength(2048),
  Schema.isPattern(/^https:\/\/[!-~]+$/u),
);
/** What a person may edit before shipping; the Node fills each from the Session and the repository when absent. */
const shipEdits = {
  /** The pull request body; the repository's template when it has one. */
  body: Schema.optional(body),
  /** Opens a new pull request as a draft; an open one keeps its state. */
  draft: Schema.optional(Schema.Boolean),
  /** The commit message, used when the worktree has changes to commit. */
  message: Schema.optional(message),
  /** The pull request title; the commit subject for a new one, the current title for an open one. */
  title: Schema.optional(title),
};

/**
 * A person previews shipping a coding Session's worktree. Its command ID
 * leaves room for the `.link` step the Node derives. A Session's proposal
 * pins the head, the tree and the target it saw: the repository, the branch,
 * the base and the open pull request (absent when the ship opens one), so
 * the person confirms that or nothing.
 */
export const sessionGitShipPreviewParametersEffectSchema = Schema.Struct({
  ...shipEdits,
  commandId: id.check(Schema.isMaxLength(118)),
  expectedHeadRevision: Schema.optional(revision),
  expectedTarget: Schema.optional(
    Schema.Struct({
      base: branch,
      branch,
      pullRequest: Schema.optional(pullNumber),
      repository,
    }),
  ),
  expectedTree: Schema.optional(revision),
  sessionId: id,
});

/** A Session's ship tool: its own worktree's edits, without the head and tree pins a person's preview sets. */
export const sessionGitShipToolInputEffectSchema = Schema.Struct({
  ...shipEdits,
  commandId: sessionGitShipPreviewParametersEffectSchema.fields.commandId,
  sessionId: id,
});

/** What a preview seals and its confirmation repeats. */
const shipConfirmation = {
  body,
  commandId: id.check(Schema.isMaxLength(118)),
  draft: Schema.Boolean,
  headRevision: revision,
  inputDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  message: Schema.optional(message),
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  sessionId: id,
  title,
  tree: revision,
  validUntil: at,
};

export const sessionGitShipConfirmParametersEffectSchema =
  Schema.Struct(shipConfirmation);

/**
 * What a confirmation would do, read from the worktree and the code host
 * without changing either. `commit` is absent when the worktree has nothing
 * to commit; `files` lists what it would commit. `push.commits` counts the
 * commits the push sends past the branch the code host had at the last
 * fetch. `pullRequest.action` says whether it opens one or updates the open
 * one, which keeps its draft state.
 */
export const sessionGitShipPreviewResultEffectSchema = Schema.Struct({
  ...shipConfirmation,
  branch,
  commit: Schema.optional(
    Schema.Struct({
      author: Schema.Struct({
        email: Schema.String.check(Schema.isBetweenLength(3, 320)),
        name: Schema.String.check(Schema.isBetweenLength(1, 255)),
      }),
      message,
    }),
  ),
  deletions: count,
  files: sessionDiffResultEffectSchema.fields.files,
  insertions: count,
  method: Schema.Literal("session.git.ship.preview"),
  proposal: sessionChangeProposalEffectSchema,
  pullRequest: Schema.Struct({
    action: Schema.Literals(["create", "update"]),
    base: branch,
    number: Schema.optional(pullNumber),
    url: Schema.optional(webUrl),
  }),
  push: Schema.Struct({
    branch,
    commits: count,
    repository,
  }),
  totalFiles: count,
}).check(
  Schema.makeFilter(
    (preview) =>
      (preview.commit === undefined) === (preview.message === undefined) &&
      (preview.commit === undefined ||
        preview.commit.message === preview.message) &&
      preview.totalFiles >= preview.files.length &&
      (preview.pullRequest.action === "update") ===
        (preview.pullRequest.number !== undefined) &&
      preview.branch !== preview.pullRequest.base,
    {
      expected:
        "a commit exactly with its message, a total covering the listed files, a number exactly for an update, and a branch other than the base",
    },
  ),
);

/**
 * The shipped branch under its receipt: the commit the code host now holds,
 * whether the Node made a new commit, and the pull request it opened or updated.
 * `linkId` names the Session's link to it when the Node linked it.
 */
export const sessionGitShipConfirmResultEffectSchema = Schema.Struct({
  branch,
  commandId: id,
  committed: Schema.Boolean,
  delivery: Schema.Literals(["new", "duplicate"]),
  linkId: Schema.optional(id),
  method: Schema.Literal("session.git.ship.confirm"),
  pullRequest: Schema.Struct({
    action: Schema.Literals(["created", "updated"]),
    number: pullNumber,
    url: webUrl,
  }),
  receipt: commandReceiptEffectSchema,
  repository,
  revision,
  sessionId: id,
});

export const shipRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("session.git.ship.preview"),
    parameters: sessionGitShipPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.git.ship.confirm"),
    parameters: sessionGitShipConfirmParametersEffectSchema,
  }),
]);

export const shipResultEffectSchema = Schema.Union([
  sessionGitShipPreviewResultEffectSchema,
  sessionGitShipConfirmResultEffectSchema,
]);
