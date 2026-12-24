import { join } from "node:path";

import { Effect, FileSystem, Option } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  readSessionSkillFiles,
  type SessionSkill,
  type SessionSkills,
} from "../../../skills-sync/index.js";
import {
  MAIA_WORKER_SKILL,
  WORKER_SKILL_WORKTREE_PATH,
} from "../../../worker-skill/index.js";
import type {
  InjectedSkill,
  SessionWorktreeRecord,
} from "../../storage/index.js";
import { sessionWorktreePolicy } from "../config/index.js";
import {
  gitFor,
  requireLiveWorktree,
  type SessionWorktreeServiceInput,
} from "../context/index.js";
import { pathKind, readRegularFile, writeNewFile } from "../files/index.js";
import { isIgnoredPath, type SessionGit } from "../git/index.js";

import {
  COPIED_FILE_MODE,
  invalidCopy,
  makeRealFolders,
  requireRealFolders,
  sameBytes,
} from "./folders.js";
import {
  described,
  ensureExcluded,
  isDelivered,
  isMaiaFolder,
  isSkipped,
  notWritten,
  SKILL_FILE_MODE,
  skipped,
  SYNCED_SKILLS_FOLDER,
  syncedIgnore,
  writeSkill,
} from "./skills.js";

/** The source bytes of one listed file, checked against the policy. */
const readSource = Effect.fn("SessionWorktree.readCopySource")(function* (
  git: SessionGit,
  canonicalRoot: string,
  path: string,
) {
  yield* requireRealFolders(canonicalRoot, path);
  if (!(yield* isIgnoredPath(git, canonicalRoot, path)))
    return yield* Effect.fail(
      invalidCopy(path, "Git does not ignore it in the canonical checkout."),
    );
  const bytes = yield* readRegularFile(
    join(canonicalRoot, path),
    sessionWorktreePolicy.maximumCopyBytes,
  ).pipe(
    Effect.mapError(() =>
      invalidCopy(path, "it is not a regular file of up to 1 MiB."),
    ),
  );
  return Option.isSome(bytes)
    ? bytes.value
    : yield* Effect.fail(invalidCopy(path, "it does not exist."));
});

/**
 * Reads every listed file before the worktree exists, so a bad list fails
 * without leaving a worktree behind.
 */
export const readCopySources = Effect.fn("SessionWorktree.readCopySources")(
  function* (git: SessionGit, canonicalRoot: string, paths: readonly string[]) {
    const sources = yield* Effect.forEach(paths, (path) =>
      readSource(git, canonicalRoot, path).pipe(
        Effect.map((bytes) => ({ bytes, path })),
      ),
    );
    const total = sources.reduce(
      (sum, source) => sum + source.bytes.byteLength,
      0,
    );
    return total <= sessionWorktreePolicy.maximumCopyTotalBytes
      ? sources
      : yield* Effect.fail(
          makeNodeRuntimeError(
            "configuration_invalid",
            "The Project's copied files exceed 8 MiB together.",
          ),
        );
  },
);

/**
 * Writes one copied file into the new worktree without following a link; a
 * retry that finds the same bytes already there succeeds.
 */
const writeCopy = Effect.fn("SessionWorktree.writeCopy")(function* (
  worktreeRoot: string,
  source: { readonly bytes: Uint8Array; readonly path: string },
) {
  yield* makeRealFolders(worktreeRoot, source.path);
  const target = join(worktreeRoot, source.path);
  const kind = yield* pathKind(target);
  if (kind === "missing")
    return yield* writeNewFile(target, source.bytes, COPIED_FILE_MODE);
  const existing =
    kind === "file"
      ? yield* readRegularFile(target, sessionWorktreePolicy.maximumCopyBytes)
      : Option.none();
  if (Option.isSome(existing) && sameBytes(existing.value, source.bytes))
    return;
  return yield* Effect.fail(
    invalidCopy(source.path, "the worktree already has something else there."),
  );
});

export const writeCopies = (
  worktreeRoot: string,
  sources: readonly { readonly bytes: Uint8Array; readonly path: string }[],
): Effect.Effect<void, NodeRuntimeError, FileSystem.FileSystem> =>
  Effect.forEach(sources, (source) => writeCopy(worktreeRoot, source), {
    discard: true,
  });

/**
 * What Git must never commit or diff in a coding Session's worktree: the
 * Project's copied files, and the Skill Maia injected when a worker or person
 * changed the ignore rules so Git no longer ignores it. Git refuses a
 * pathspec that names an ignored path, so an ignored Skill needs none.
 */
export const excludedFromGit = Effect.fn("SessionWorktree.excludedFromGit")(
  function* (
    git: SessionGit,
    rootPath: string,
    record: Pick<SessionWorktreeRecord, "copiedPaths" | "skills">,
  ) {
    const injected = (record.skills ?? []).some(
      (skill) => skill.name === MAIA_WORKER_SKILL.name,
    );
    if (
      !injected ||
      (yield* isIgnoredPath(git, rootPath, WORKER_SKILL_WORKTREE_PATH))
    )
      return record.copiedPaths;
    return [...record.copiedPaths, WORKER_SKILL_WORKTREE_PATH];
  },
);

const inject = Effect.fn("SessionWorktree.injectWorkerSkill")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  const worktree = yield* requireLiveWorktree(input, record.workspaceId);
  yield* ensureExcluded(
    input.fileSystem,
    worktree.gitCommonDirectory,
    record.sessionId,
  );
  const git = gitFor(
    input,
    { workspaceId: record.workspaceId },
    worktree.gitDirectory,
  );
  if (
    !(yield* isIgnoredPath(git, worktree.rootPath, WORKER_SKILL_WORKTREE_PATH))
  )
    return yield* Effect.fail(
      notWritten("the repository tracks or re-includes its path."),
    );
  yield* writeSkill(input.fileSystem, worktree.rootPath);
  return [
    { digest: MAIA_WORKER_SKILL.digest, name: MAIA_WORKER_SKILL.name },
  ] satisfies readonly InjectedSkill[];
});

/**
 * Puts the `maia-worker` Skill in a coding Session's worktree before each
 * launch, in the project Skills folder Codex reads, kept out of Git.
 * A Project that turned worker Skills off gets none. When the Node cannot
 * write the Skill without following a link or touching a tracked file, the
 * launch goes on without it and the Node logs a warning.
 */
export const injectWorkerSkills = (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
): Effect.Effect<readonly InjectedSkill[]> =>
  record.skills === undefined
    ? Effect.succeed([])
    : inject(input, record).pipe(
        Effect.catch((error) =>
          Effect.logWarning(error.message).pipe(Effect.as([])),
        ),
      );

type SyncedSkillTarget = {
  readonly git: SessionGit;
  readonly input: SessionWorktreeServiceInput;
  readonly root: string;
};

const removeFolder = (target: SyncedSkillTarget, folder: string) =>
  target.input.fileSystem
    .remove(join(target.root, folder), { recursive: true })
    .pipe(Effect.mapError(() => notWritten("an old synced Skill stays.")));

/** Writes the Skill's folder afresh: Maia's marker first, then each file; answers the files. */
const writeSyncedFolder = Effect.fn("SessionWorktree.writeSyncedSkill")(
  function* (target: SyncedSkillTarget, skill: SessionSkill, folder: string) {
    const files = yield* readSessionSkillFiles(target.input.fileSystem, skill);
    if ((yield* pathKind(join(target.root, folder))) !== "missing")
      yield* removeFolder(target, folder);
    yield* Effect.forEach(
      [{ bytes: syncedIgnore, path: ".gitignore" }, ...files],
      (file) =>
        makeRealFolders(target.root, `${folder}/${file.path}`).pipe(
          Effect.andThen(
            writeNewFile(
              join(target.root, folder, file.path),
              file.bytes,
              SKILL_FILE_MODE,
            ),
          ),
        ),
      { discard: true },
    );
    return files;
  },
);

/**
 * One synced Skill into the worktree. A folder of that name Maia did not
 * write, or a path the repository tracks or re-includes, keeps the Skill out
 * (`repository_path`); a failed copy keeps it out too (`unreadable`).
 */
const deliverSyncedSkill = Effect.fn("SessionWorktree.deliverSyncedSkill")(
  function* (target: SyncedSkillTarget, skill: SessionSkill) {
    const folder = `${SYNCED_SKILLS_FOLDER}/${skill.name}`;
    const kind = yield* pathKind(join(target.root, folder));
    if (kind !== "missing" && !(yield* isMaiaFolder(target.root, folder)))
      return yield* skipped(
        skill,
        "repository_path",
        "its folder is not Maia's.",
      );
    const written = yield* Effect.result(
      writeSyncedFolder(target, skill, folder).pipe(
        Effect.provideService(FileSystem.FileSystem, target.input.fileSystem),
      ),
    );
    if (written._tag === "Failure")
      return yield* skipped(skill, "unreadable", written.failure.message);
    if (yield* isIgnoredPath(target.git, target.root, `${folder}/SKILL.md`))
      return described(skill, written.success);
    yield* removeFolder(target, folder);
    return yield* skipped(
      skill,
      "repository_path",
      "the repository tracks or re-includes its path.",
    );
  },
);

/** Removes the folders Maia wrote for Skills this launch no longer gives. */
const removeStaleSyncedSkills = Effect.fn("SessionWorktree.removeStaleSkills")(
  function* (target: SyncedSkillTarget, kept: ReadonlySet<string>) {
    if ((yield* pathKind(join(target.root, ".agents"))) !== "directory") return;
    if (
      (yield* pathKind(join(target.root, SYNCED_SKILLS_FOLDER))) !== "directory"
    )
      return;
    const names = yield* target.input.fileSystem
      .readDirectory(join(target.root, SYNCED_SKILLS_FOLDER))
      .pipe(Effect.catch(() => Effect.succeed([])));
    yield* Effect.forEach(
      names.filter((name) => !kept.has(name)),
      (name) =>
        isMaiaFolder(target.root, `${SYNCED_SKILLS_FOLDER}/${name}`).pipe(
          Effect.flatMap((ours) =>
            ours
              ? removeFolder(target, `${SYNCED_SKILLS_FOLDER}/${name}`)
              : Effect.void,
          ),
        ),
      { discard: true },
    );
  },
);

/**
 * Puts a Codex coding Session's synced Skills in its worktree's
 * `.agents/skills`, where Codex reads a project's Skills, each kept out of
 * Git, and removes the ones an earlier launch wrote that this one does not
 * give. Answers the Skills written and the ones kept out.
 */
export const injectSyncedSkills = Effect.fn("SessionWorktree.injectSynced")(
  function* (
    input: SessionWorktreeServiceInput,
    record: SessionWorktreeRecord,
    skills: readonly SessionSkill[],
  ) {
    const worktree = yield* requireLiveWorktree(input, record.workspaceId);
    const target: SyncedSkillTarget = {
      git: gitFor(
        input,
        { workspaceId: record.workspaceId },
        worktree.gitDirectory,
      ),
      input,
      root: worktree.rootPath,
    };
    yield* removeStaleSyncedSkills(
      target,
      new Set(skills.map((skill) => skill.name)),
    );
    const outcomes = yield* Effect.forEach(skills, (skill) =>
      deliverSyncedSkill(target, skill),
    );
    return {
      delivered: outcomes.filter(isDelivered),
      skipped: outcomes.filter(isSkipped),
    } satisfies SessionSkills;
  },
);
