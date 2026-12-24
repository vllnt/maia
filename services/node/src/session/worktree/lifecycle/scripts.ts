import { join } from "node:path";

import { Effect } from "effect";

import { canonicalJson, hash } from "../../../canonical-json/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type { SessionWorktreeRecord } from "../../storage/index.js";
import { readSessionWorktreeConfig } from "../config/index.js";
import {
  checkoutOf,
  requireLiveWorktree,
  requireRecord,
  type SessionWorktreeServiceInput,
} from "../context/index.js";
import { readSetupScript, type SetupScript } from "../setup/index.js";

export const setupTemporaryDirectory = (
  input: SessionWorktreeServiceInput,
  sessionId: string,
) => {
  const directory = join(
    input.nodePrivateRoot,
    "session-worktrees",
    sessionId,
    "tmp",
  );
  return input.fileSystem
    .makeDirectory(directory, { mode: 0o700, recursive: true })
    .pipe(
      Effect.as(directory),
      Effect.mapError(() =>
        makeNodeRuntimeError(
          "path_invalid",
          "The setup temporary folder cannot be created.",
        ),
      ),
    );
};

/** A Project script as a person reviews it: its command and the files it names. */
type ScriptView = Pick<SetupScript, "command" | "files">;

/**
 * The Project's scripts for a Session: its setup, with the one digest a
 * person confirms, and its teardown and dev command when the Project names
 * them. Without either, the digest is the setup script's own; without a
 * dev command, the digest equals the setup and teardown digest from before
 * dev commands existed, so earlier confirmations stay confirmed.
 */
export type ProjectScripts = {
  readonly dev?: ScriptView;
  readonly script: SetupScript;
  readonly teardown?: ScriptView;
};

/** The commands the Project names beside its setup, none without a setup. */
export type ProjectCommands = {
  readonly dev?: readonly string[];
  readonly teardown?: readonly string[];
};

/** What a person reviews before the script runs. */
export type SetupReview = ProjectScripts & {
  /** Whether the Project's confirmed digest matches this script. */
  readonly approved: boolean;
  /** The digest the Project has confirmed now, none before any; a confirmation replaces that digest. */
  readonly previousDigest?: string;
  readonly sourceWorkspaceId: string;
};

/** What a person's confirmation records. */
export type SetupApproval = {
  readonly actorId: string;
  readonly commandId: string;
  /** The Project's confirmed digest when the person previewed; a different one now refuses the confirmation. */
  readonly previousDigest?: string;
  readonly requestDigest: string;
  readonly sessionId: string;
  readonly setupDigest: string;
};

/**
 * The teardown and dev commands the Project names now, read from its
 * checkout as the setup command was at creation. A Session without a setup
 * has neither.
 */
export const readProjectCommands = Effect.fn(
  "SessionWorktree.readProjectCommands",
)(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  if (record.setupCommand === undefined) return {} satisfies ProjectCommands;
  const checkout = yield* checkoutOf(input, record.sourceWorkspaceId);
  const { dev, teardown } = yield* readSessionWorktreeConfig(checkout.rootPath);
  return {
    ...(dev === undefined ? {} : { dev }),
    ...(teardown === undefined ? {} : { teardown }),
  } satisfies ProjectCommands;
});

type BesideSetup = "dev" | "teardown";

/** One script beside the setup, as a person reviews it, or none. */
const scriptView = (
  input: SessionWorktreeServiceInput,
  rootPath: string,
  {
    command,
    role,
  }: { readonly command?: readonly string[]; readonly role: BesideSetup },
): Effect.Effect<Partial<Record<BesideSetup, ScriptView>>, NodeRuntimeError> =>
  command === undefined
    ? Effect.succeed({})
    : readSetupScript(input.fileSystem, { command, role, rootPath }).pipe(
        Effect.map((script) => ({
          [role]: { command: script.command, files: script.files },
        })),
      );

/**
 * The scripts the Session's worktree would run, read where they would run:
 * the setup command recorded at creation and the commands given. The one
 * digest covers them all; with none beside the setup, the digest is the
 * setup's own.
 */
export const readProjectScripts = Effect.fn(
  "SessionWorktree.readProjectScripts",
)(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
  commands: ProjectCommands,
) {
  const { rootPath } = yield* requireLiveWorktree(input, record.workspaceId);
  const setup = yield* readSetupScript(input.fileSystem, {
    command: record.setupCommand ?? [],
    rootPath,
  });
  const beside = {
    ...(yield* scriptView(input, rootPath, {
      ...(commands.dev === undefined ? {} : { command: commands.dev }),
      role: "dev",
    })),
    ...(yield* scriptView(input, rootPath, {
      ...(commands.teardown === undefined
        ? {}
        : { command: commands.teardown }),
      role: "teardown",
    })),
  };
  if (beside.dev === undefined && beside.teardown === undefined)
    return { script: setup } satisfies ProjectScripts;
  const digest = hash(
    canonicalJson({ command: setup.command, files: setup.files, ...beside }),
  );
  return { script: { ...setup, digest }, ...beside } satisfies ProjectScripts;
});

const readScripts = (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) =>
  readProjectCommands(input, record).pipe(
    Effect.flatMap((commands) => readProjectScripts(input, record, commands)),
  );

const noSetup = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "The Session's Project has no setup script to confirm.",
  );

const setupRan = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Project setup script already ran for this Session.",
  );

/**
 * The Session's scripts and whether a person has confirmed these exact
 * scripts for its Project. After its setup ran, a Session still previews
 * while its Project names a teardown, so a person can confirm a changed
 * teardown before the Node removes the worktree.
 */
export const reviewSessionSetup = Effect.fn("SessionWorktree.reviewSetup")(
  function* (input: SessionWorktreeServiceInput, sessionId: string) {
    const record = yield* requireRecord(input, sessionId);
    if (record.setup === "none") return yield* Effect.fail(noSetup());
    const scripts = yield* readScripts(input, record);
    if (record.setup === "succeeded" && scripts.teardown === undefined)
      return yield* Effect.fail(setupRan());
    const previousDigest =
      yield* input.database.sessionWorktrees.readSetupApproval(
        record.sourceWorkspaceId,
      );
    return {
      ...scripts,
      approved: previousDigest === scripts.script.digest,
      ...(previousDigest === undefined ? {} : { previousDigest }),
      sourceWorkspaceId: record.sourceWorkspaceId,
    } satisfies SetupReview;
  },
);

/**
 * Before the script runs, the Project must have confirmed this exact script.
 * A new or changed one waits and the Session's setup stays pending. Answers
 * the script that passed, whose digest the Session's setup result records.
 */
export const requireSetupConfirmed = Effect.fn(
  "SessionWorktree.requireSetupConfirmed",
)(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  const { script } = yield* readScripts(input, record);
  const confirmed = yield* input.database.sessionWorktrees.readSetupApproval(
    record.sourceWorkspaceId,
  );
  if (confirmed !== script.digest)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "The Project setup script, or its teardown script, is new or changed and waits for a person's confirmation: preview it with session.setup.preview and confirm it with session.setup.confirm, then start the Session again.",
      ),
    );
  return script;
});

/** Records the confirmation of the script the worktree holds now; a script that changed since the preview fails. */
export const approveSessionSetup = Effect.fn("SessionWorktree.approveSetup")(
  function* (input: SessionWorktreeServiceInput, approval: SetupApproval) {
    const review = yield* reviewSessionSetup(input, approval.sessionId);
    if (review.script.digest !== approval.setupDigest)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The setup script changed since its preview.",
          true,
        ),
      );
    return yield* input.database.sessionWorktrees.approveSetup({
      ...approval,
      sourceWorkspaceId: review.sourceWorkspaceId,
    });
  },
);
