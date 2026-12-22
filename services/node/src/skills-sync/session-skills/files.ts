import { dirname, join } from "node:path";

import { SKILLS_SYNC_LIMITS } from "@maiaos/protocol";
import { Effect, type FileSystem } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import {
  type Digests,
  type FileDigest,
  fileDigestOf,
  type SkillContent,
  skillDigestOf,
  type VerifiedSet,
} from "./manifest.js";

/**
 * Under one Node folder, a Workspace holds `skills/<name>/...`, the skills the
 * sync owns and reads, and `private/<name>/...`, which it never reads. The
 * `.blobs` folder keeps every applied file by its digest, so a rollback needs
 * nothing from the client.
 */
const SHARED = "skills";
const BLOBS = ".blobs";
const STAGING = ".staging";
const ASIDE = ".aside";
const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/u;
const SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/u;
const MAX_DEPTH = 4;
const FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;

export type SkillsFolders = {
  readonly fileSystem: FileSystem.FileSystem;
  readonly root: string;
  readonly workspace: string;
};

const storage = (message: string) => (error: unknown) =>
  makeNodeRuntimeError(
    "storage_failed",
    `The skills folder could not be ${message}: ${error instanceof Error ? error.name : "failed"}.`,
  );

const unreadable = (skill: string, why: string) =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `Skill ${skill} cannot be synced: ${why}.`,
  );

const sharedFolder = (folders: SkillsFolders) =>
  join(folders.root, folders.workspace, SHARED);

/** One entry of a skill folder: a file's digest, nothing for a folder. A link, a special file, a path the set cannot carry or a file over the limit refuses the read. */
const readEntry = (
  fileSystem: FileSystem.FileSystem,
  skill: { readonly directory: string; readonly name: string },
  entry: string,
) =>
  Effect.gen(function* () {
    const { directory, name } = skill;
    const segments = entry.split("/");
    if (
      segments.length > MAX_DEPTH ||
      !segments.every((segment) => SEGMENT.test(segment))
    )
      return yield* Effect.fail(unreadable(name, "a path is not allowed"));
    const path = join(directory, entry);
    if ((yield* fileSystem.realPath(path)) !== path)
      return yield* Effect.fail(unreadable(name, "it holds a link"));
    const info = yield* fileSystem.stat(path);
    if (info.type === "Directory") return;
    if (
      info.type !== "File" ||
      Number(info.size) > SKILLS_SYNC_LIMITS.fileBytes
    )
      return yield* Effect.fail(
        unreadable(name, "a file is special or over the size limit"),
      );
    return {
      digest: fileDigestOf(yield* fileSystem.readFile(path)),
      path: entry,
    };
  });

/** One skill as the sync holds it: its folder, its files by relative path and digest, and its digest. */
export type SharedSkill = {
  readonly digest: string;
  readonly directory: string;
  readonly files: readonly FileDigest[];
};

/** One skill's folder, files and digest. */
const readSkill = (folders: SkillsFolders, shared: string, name: string) =>
  Effect.gen(function* () {
    const { fileSystem } = folders;
    const directory = yield* fileSystem.realPath(join(shared, name));
    if (directory !== join(shared, name))
      return yield* Effect.fail(unreadable(name, "it is a link"));
    const entries = yield* fileSystem.readDirectory(directory, {
      recursive: true,
    });
    const found = yield* Effect.forEach(entries.toSorted(), (entry) =>
      readEntry(fileSystem, { directory, name }, entry),
    );
    const files = found.filter((file) => file !== undefined);
    if (files.length === 0 || files.length > SKILLS_SYNC_LIMITS.filesPerSkill)
      return yield* Effect.fail(
        unreadable(name, "its file count is outside the limits"),
      );
    return {
      digest: skillDigestOf(files),
      directory,
      files,
    } satisfies SharedSkill;
  }).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(storage("read")(error)),
    ),
  );

/** Every skill under `skills/`, by name. A missing folder holds none; a name that is not a skill name is not a skill. */
export const readSharedSkills = (
  folders: SkillsFolders,
): Effect.Effect<ReadonlyMap<string, SharedSkill>, NodeRuntimeError> =>
  Effect.gen(function* () {
    const { fileSystem } = folders;
    if (!(yield* fileSystem.exists(sharedFolder(folders)))) return new Map();
    const shared = yield* fileSystem.realPath(sharedFolder(folders));
    const names = (yield* fileSystem.readDirectory(shared)).filter((name) =>
      SKILL_NAME.test(name),
    );
    if (names.length > SKILLS_SYNC_LIMITS.skills)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "The skills folder holds more skills than a set may carry.",
        ),
      );
    const skills = yield* Effect.forEach(names.toSorted(), (name) =>
      Effect.map(
        readSkill(folders, shared, name),
        (skill) => [name, skill] as const,
      ),
    );
    return new Map(skills);
  }).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(storage("read")(error)),
    ),
  );

/** The digest of every skill under `skills/`, by name. */
export const readLocalSkills = (
  folders: SkillsFolders,
): Effect.Effect<Digests, NodeRuntimeError> =>
  Effect.map(
    readSharedSkills(folders),
    (skills) =>
      new Map([...skills].map(([name, skill]) => [name, skill.digest])),
  );

const blobPath = (root: string, digest: string) =>
  join(root, BLOBS, digest.slice("sha256:".length));

/** Writes through a sibling name and renames, so a reader never sees half a file. */
const writeWhole = (
  fileSystem: FileSystem.FileSystem,
  path: string,
  bytes: Uint8Array,
) =>
  Effect.gen(function* () {
    yield* fileSystem.makeDirectory(dirname(path), {
      mode: DIRECTORY_MODE,
      recursive: true,
    });
    yield* fileSystem.writeFile(`${path}.part`, bytes, { mode: FILE_MODE });
    yield* fileSystem.rename(`${path}.part`, path);
  });

/** Reads the retained files of a pinned set back by digest and checks each one again: a blob that no longer hashes to its name is not used. */
export const readBlobs = (
  folders: SkillsFolders,
  skills: readonly {
    readonly digest: string;
    readonly files: readonly FileDigest[];
    readonly name: string;
  }[],
): Effect.Effect<readonly SkillContent[], NodeRuntimeError> =>
  Effect.forEach(skills, (skill) =>
    Effect.forEach(skill.files, (file) =>
      folders.fileSystem.readFile(blobPath(folders.root, file.digest)).pipe(
        Effect.mapError(storage("read")),
        Effect.filterOrFail(
          (bytes) => fileDigestOf(bytes) === file.digest,
          () =>
            makeNodeRuntimeError(
              "storage_corrupt",
              `A retained file of skill ${skill.name} no longer matches its digest.`,
            ),
        ),
        Effect.map((bytes) => ({ ...file, bytes })),
      ),
    ).pipe(Effect.map((files) => ({ ...skill, files }))),
  );

const discard = (fileSystem: FileSystem.FileSystem, path: string) =>
  fileSystem.remove(path, { force: true, recursive: true });

/** Moves a skill out of `skills/` in one rename, so a cut leaves it whole in one place or the other; the path comes back even when no skill moved. */
const setAside = (folders: SkillsFolders, name: string) =>
  Effect.gen(function* () {
    const { fileSystem, root, workspace } = folders;
    const aside = join(root, workspace, ASIDE, name);
    const target = join(sharedFolder(folders), name);
    yield* discard(fileSystem, aside);
    if (yield* fileSystem.exists(target)) {
      yield* fileSystem.makeDirectory(dirname(aside), {
        mode: DIRECTORY_MODE,
        recursive: true,
      });
      yield* fileSystem.rename(target, aside);
    }
    return aside;
  });

/** Stages the whole skill, sets the old one aside, then moves the new one in; a failed move puts the old one back. */
const writeSkill = (folders: SkillsFolders, skill: SkillContent) =>
  Effect.gen(function* () {
    const { fileSystem, root, workspace } = folders;
    const staging = join(root, workspace, STAGING, skill.name);
    const target = join(sharedFolder(folders), skill.name);
    yield* discard(fileSystem, staging);
    yield* Effect.forEach(
      skill.files,
      (file) => writeWhole(fileSystem, join(staging, file.path), file.bytes),
      { discard: true },
    );
    const aside = yield* setAside(folders, skill.name);
    yield* fileSystem.makeDirectory(dirname(target), {
      mode: DIRECTORY_MODE,
      recursive: true,
    });
    yield* fileSystem
      .rename(staging, target)
      .pipe(
        Effect.onError(() => Effect.ignore(fileSystem.rename(aside, target))),
      );
    yield* discard(fileSystem, aside);
  });

const removeSkill = (folders: SkillsFolders, name: string) =>
  Effect.flatMap(setAside(folders, name), (aside) =>
    discard(folders.fileSystem, aside),
  );

const keepFiles = (folders: SkillsFolders, set: VerifiedSet) =>
  Effect.forEach(
    set.skills.flatMap(({ files }) => files),
    (file) =>
      writeWhole(
        folders.fileSystem,
        blobPath(folders.root, file.digest),
        file.bytes,
      ),
    { discard: true },
  );

const applyChange = (
  folders: SkillsFolders,
  set: VerifiedSet,
  change: {
    readonly action: "add" | "remove" | "update";
    readonly name: string;
  },
) => {
  const skill = set.skills.find(({ name }) => name === change.name);
  return change.action === "remove" || skill === undefined
    ? removeSkill(folders, change.name)
    : writeSkill(folders, skill);
};

/**
 * Keeps every file of the set by digest, then writes each skill the plan adds
 * or updates and removes each it removes. Renames swap a skill, so a cut
 * leaves each skill whole, old or new, and the next apply finishes: a skill
 * already new equals the incoming one, and one still old matches the pin.
 */
export const applySet = (
  folders: SkillsFolders,
  input: {
    readonly changes: readonly {
      readonly action: "add" | "remove" | "update";
      readonly name: string;
    }[];
    readonly set: VerifiedSet;
  },
): Effect.Effect<void, NodeRuntimeError> =>
  keepFiles(folders, input.set).pipe(
    Effect.andThen(
      Effect.forEach(
        input.changes,
        (change) => applyChange(folders, input.set, change),
        { discard: true },
      ),
    ),
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(storage("written")(error)),
    ),
  );
