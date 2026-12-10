import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { hasControlCharacter } from "../envelope/index.js";
import { worktreeBranchNameEffectSchema } from "../execution/worktree/effect-schema.js";

import {
  MAX_SESSION_ARCHIVE_SUMMARY_BYTES,
  MAX_SESSION_BASE_REF_BYTES,
  MAX_SESSION_DIFF_FILES,
  MAX_SESSION_DIFF_PATCH_BYTES,
  MAX_SESSION_DIFF_PATH_BYTES,
  MAX_SESSION_START_DIRECTORY_BYTES,
  MAX_SESSION_TRANSCRIPT_PATH_BYTES,
} from "./policy.js";

const utf8 = new TextEncoder();

/**
 * A Git branch, tag, remote branch or commit name. The grammar is stricter
 * than Git's: no option-like leading `-`, no `..` ranges or traversal, no
 * revision suffixes (`^`, `~`, `@{`), no hidden components and no spaces.
 */
const isSafeBaseRef = (value: string): boolean =>
  utf8.encode(value).byteLength <= MAX_SESSION_BASE_REF_BYTES &&
  /^[A-Za-z0-9_][A-Za-z0-9._/@+-]*$/u.test(value) &&
  !value.includes("..") &&
  !value.includes("//") &&
  !value.includes("/.") &&
  !value.endsWith("/") &&
  !value.endsWith(".") &&
  !value.endsWith(".lock");

export const sessionBaseRefEffectSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.makeFilter(isSafeBaseRef, {
    expected:
      "a Git branch, tag or commit name of up to 255 bytes without ranges, revision suffixes or a leading dash",
  }),
);

/**
 * Where a Session starts, on the Node that runs it: a path relative to the
 * Workspace root (or to the Session's worktree), or an absolute path inside
 * the Workspace root. No `..` segment, NUL or control character. The Node
 * resolves the path and refuses one outside that boundary, except, for a
 * host-authority Session, the root of a Git worktree of the same repository.
 */
export const sessionStartDirectoryEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      value.length > 0 &&
      utf8.encode(value).byteLength <= MAX_SESSION_START_DIRECTORY_BYTES &&
      !hasControlCharacter(value) &&
      !value.split("/").includes(".."),
    {
      expected:
        "a path of up to 4096 bytes without control characters or '..' segments",
    },
  ),
);

export const gitRevisionEffectSchema = Schema.String.check(
  Schema.isPattern(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u),
);

/** The branch Maia created for a Session worktree; kept after archive. */
const sessionBranchEffectSchema = Schema.String.check(
  Schema.isBetweenLength(6, 160),
  Schema.isPattern(/^maia\/[A-Za-z0-9][A-Za-z0-9._:-]*$/u),
);

/**
 * A coding Session asks for its own worktree from a base ref, on a new branch
 * it may name (`maia/<name>`); the Node names it `maia/<workspace id>` when
 * absent and refuses an existing branch.
 */
export const sessionWorktreeRequestEffectSchema = Schema.Struct({
  baseRef: sessionBaseRefEffectSchema,
  branch: Schema.optional(worktreeBranchNameEffectSchema),
});

/** A Skill the Node injected into a Session, by name and SKILL.md digest. */
const sessionSkillEffectSchema = Schema.Struct({
  digest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  name: Schema.String.check(
    Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])$/u),
  ),
});

/**
 * The worktree a coding Session owns: `active` while it may run, `archived`
 * once stopped with its work on the kept branch, `removed` after pruning.
 * `setup` is the Project setup command's one-time outcome: `none` without a
 * command, `pending` until the first launch runs it. `skills` lists the
 * Skills the latest launch injected (empty before it), and is absent when the
 * Project turned worker Skills off.
 */
export const sessionWorktreeEffectSchema = Schema.Struct({
  baseRef: sessionBaseRefEffectSchema,
  baseRevision: gitRevisionEffectSchema,
  branch: sessionBranchEffectSchema,
  setup: Schema.Literals(["none", "pending", "succeeded", "failed"]),
  skills: Schema.optional(
    Schema.Array(sessionSkillEffectSchema).check(Schema.isMaxLength(8)),
  ),
  state: Schema.Literals(["active", "archived", "removed"]),
});

export const sessionWorktreeCreatedEffectSchema = Schema.Struct({
  baseRef: sessionBaseRefEffectSchema,
  baseRevision: gitRevisionEffectSchema,
  branch: sessionBranchEffectSchema,
});

export const shownWorktreeEffectSchema = Schema.Struct({
  ...sessionWorktreeEffectSchema.fields,
  path: Schema.optional(
    sessionStartDirectoryEffectSchema.check(Schema.isPattern(/^\//u)),
  ),
}).check(
  Schema.makeFilter(
    ({ path, state }) => path === undefined || state !== "removed",
    { expected: "a path only for a retained worktree" },
  ),
);

export const sessionShowParametersEffectSchema = Schema.Struct({
  includeContextBreakdown: Schema.optional(Schema.Literal(true)),
  /** Ask for the absolute path of the Session's live worktree on its Node. */
  includeWorktreePath: Schema.optional(Schema.Literal(true)),
  sessionId: protocolIdentifierEffectSchema,
});

const diffPathEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      value.length > 0 &&
      !value.includes("\0") &&
      utf8.encode(value).byteLength <= MAX_SESSION_DIFF_PATH_BYTES,
    { expected: "a worktree-relative path of up to 4096 bytes" },
  ),
);

const lineCountEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);

/** Line counts are absent for a binary file. */
export const sessionDiffFileEffectSchema = Schema.Struct({
  deletions: Schema.optional(lineCountEffectSchema),
  insertions: Schema.optional(lineCountEffectSchema),
  path: diffPathEffectSchema,
  previousPath: Schema.optional(diffPathEffectSchema),
  status: Schema.Literals([
    "added",
    "copied",
    "deleted",
    "modified",
    "renamed",
    "type_changed",
  ]),
}).check(
  Schema.makeFilter(
    (file) =>
      (file.insertions === undefined) === (file.deletions === undefined) &&
      (file.previousPath !== undefined) ===
        (file.status === "copied" || file.status === "renamed"),
    {
      expected:
        "both line counts or neither, and a previous path only for a rename or copy",
    },
  ),
);

/** `stat` returns the file list without the patch. */
export const sessionDiffParametersEffectSchema = Schema.Struct({
  sessionId: protocolIdentifierEffectSchema,
  stat: Schema.optional(Schema.Boolean),
});

export const sessionDiffResultEffectSchema = Schema.Struct({
  baseRevision: gitRevisionEffectSchema,
  branch: sessionBranchEffectSchema,
  deletions: lineCountEffectSchema,
  files: Schema.Array(sessionDiffFileEffectSchema).check(
    Schema.isMaxLength(MAX_SESSION_DIFF_FILES),
  ),
  insertions: lineCountEffectSchema,
  method: Schema.Literal("session.diff"),
  patch: Schema.optional(
    Schema.String.check(
      Schema.makeFilter(
        (value) =>
          utf8.encode(value).byteLength <= MAX_SESSION_DIFF_PATCH_BYTES,
        { expected: "a patch of up to 48 KiB" },
      ),
    ),
  ),
  patchTruncated: Schema.optional(Schema.Literal(true)),
  sessionId: protocolIdentifierEffectSchema,
  totalFiles: lineCountEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.totalFiles >= result.files.length &&
      (result.patchTruncated === undefined || result.patch !== undefined),
    {
      expected:
        "a total covering the listed files and a truncation mark only with a patch",
    },
  ),
);

export const sessionGitStatusParametersEffectSchema = Schema.Struct({
  sessionId: protocolIdentifierEffectSchema,
});

const commitCountEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);

/** A branch or remote-tracking branch name as Git prints it. */
const gitNameEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      value.length > 0 &&
      utf8.encode(value).byteLength <= 1024 &&
      !hasControlCharacter(value),
    { expected: "a Git name of up to 1024 bytes without control characters" },
  ),
);

/**
 * A coding Session's worktree as Git sees it now, read without the network:
 * `ahead` and `behind` count commits against what `baseRef` names now
 * (`baseRevision`), and are absent with it when the ref no longer names a
 * commit; `upstream` counts against the remote-tracking branch as of the last
 * fetch. `branch` is absent on a detached head. `changedFiles` counts the
 * entries `git status` lists (an untracked folder once). A value Maia cannot
 * read is absent, never 0.
 */
export const sessionGitStatusResultEffectSchema = Schema.Struct({
  ahead: Schema.optional(commitCountEffectSchema),
  baseRef: sessionBaseRefEffectSchema,
  baseRevision: Schema.optional(gitRevisionEffectSchema),
  behind: Schema.optional(commitCountEffectSchema),
  branch: Schema.optional(gitNameEffectSchema),
  changedFiles: commitCountEffectSchema,
  dirty: Schema.Boolean,
  headRevision: gitRevisionEffectSchema,
  method: Schema.Literal("session.git.status"),
  observedAt: recordedAtEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
  upstream: Schema.optional(
    Schema.Struct({
      ahead: Schema.optional(commitCountEffectSchema),
      behind: Schema.optional(commitCountEffectSchema),
      name: gitNameEffectSchema,
    }),
  ),
}).check(
  Schema.makeFilter(
    (result) =>
      (result.baseRevision === undefined) === (result.ahead === undefined) &&
      (result.ahead === undefined) === (result.behind === undefined) &&
      result.dirty === result.changedFiles > 0 &&
      (result.upstream?.ahead === undefined) ===
        (result.upstream?.behind === undefined),
    {
      expected:
        "ahead and behind with the base revision, both upstream counts or neither, and dirty exactly when files changed",
    },
  ),
);

/** A caller-written note of up to 2 KiB, kept with the archive receipt. */
export const sessionArchiveSummaryEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      value.length > 0 &&
      utf8.encode(value).byteLength <= MAX_SESSION_ARCHIVE_SUMMARY_BYTES,
    { expected: "a summary of 1 to 2048 bytes" },
  ),
);

/** Where the caller says the vendor transcript lives; the Node records the path, never the content. */
export const sessionTranscriptPathEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      value.length > 0 &&
      !hasControlCharacter(value) &&
      utf8.encode(value).byteLength <= MAX_SESSION_TRANSCRIPT_PATH_BYTES,
    {
      expected:
        "a transcript path without control characters, up to 4096 bytes",
    },
  ),
);

/**
 * `summary` and `transcriptPath` are what the caller wants kept with the
 * archive ([D-201](https://maia-os.vllnt.com/en/docs/decisions#d-201)): both are optional,
 * bound into the command's identity, and returned in its receipt.
 */
export const sessionArchiveParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: aggregateRevisionEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
  summary: Schema.optional(sessionArchiveSummaryEffectSchema),
  transcriptPath: Schema.optional(sessionTranscriptPathEffectSchema),
});

/**
 * Archive keeps the work on the Session branch: `committed` when Maia
 * committed uncommitted changes there, `clean` when there were none. After
 * `pruneAfter` the Node removes the worktree itself with a cleanup proof.
 */
export const sessionArchiveEffectSchema = Schema.Struct({
  branch: sessionBranchEffectSchema,
  branchRevision: gitRevisionEffectSchema,
  pruneAfter: recordedAtEffectSchema,
  snapshot: Schema.Literals(["clean", "committed"]),
});

/**
 * The Node removed an archived coding Session's worktree after its delay;
 * `cleanupOperationId` names the worktree removal that proved the folder is
 * gone and unregistered. The branch stays.
 */
export const sessionWorktreeRemovedEffectSchema = Schema.Struct({
  branch: sessionBranchEffectSchema,
  cleanupOperationId: protocolIdentifierEffectSchema,
});
