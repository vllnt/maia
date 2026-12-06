import { isAbsolute, join } from "node:path";

import {
  EXECUTOR_IDS,
  type SkillsSyncShowResult,
  VENDOR_EXECUTOR_IDS,
  type VendorExecutorId,
} from "@maiaos/protocol";
import { Duration, Effect, Fiber, type FileSystem, Option } from "effect";

import {
  classifyMaiaSkillCopy,
  MAIA_SKILLS,
  type MaiaSkill,
} from "../maia-skills/index.js";
import { insideDirectory } from "../runtime/process/resource/index.js";

import { fileDigestOf } from "./manifest.js";

type Shown = NonNullable<SkillsSyncShowResult["maiaSkills"]>[number];
type Copy = Shown["harnesses"][number];
/** The user skills folders each harness reads on this Node's machine. */
export type MaiaSkillFolders = Readonly<
  Record<VendorExecutorId, readonly string[]>
>;

/** A larger `SKILL.md` is no copy of a Maia skill, and is never read whole. */
const MAX_COPY_BYTES = 256 * 1024;
/** One copy's read, from its path to its digest; a slower one reads as unreadable. */
const COPY_TIMEOUT = Duration.seconds(2);

/**
 * A harness's own folder: the variable when it names an absolute path,
 * otherwise the folder under an absolute home, as `claudeConfigRoot` in
 * `discovery/sources/claude.ts` resolves Claude's (imported here, it would
 * close an import cycle). None without either.
 */
const rootOf = (
  explicit: string | undefined,
  home: string | undefined,
  fallback: string,
): string | undefined => {
  if (explicit !== undefined && isAbsolute(explicit)) return explicit;
  return home !== undefined && isAbsolute(home)
    ? join(home, fallback)
    : undefined;
};

const skillsIn = (root: string | undefined, ...path: string[]) =>
  root === undefined ? [] : [join(root, ...path)];

/**
 * Claude Code reads `<config>/skills`, `<config>` being `CLAUDE_CONFIG_DIR`
 * or `~/.claude` (`discovery/sources/claude.ts`). Codex reads
 * `$CODEX_HOME/skills` (`~/.codex` by default, as
 * `connection/testing/vendor-fakes.ts` renders it) and `~/.agents/skills`
 * (`docs/getting-started/sync-skills.mdx`); the pinned skills CLI lists the
 * same three folders. Each resolves on its own: a folder without a root is
 * left out.
 */
export const maiaSkillFoldersOf = (
  environment: Readonly<Record<string, string | undefined>>,
): MaiaSkillFolders => {
  const home = environment.HOME;
  return {
    [EXECUTOR_IDS.claudeCode]: skillsIn(
      rootOf(environment.CLAUDE_CONFIG_DIR, home, ".claude"),
      "skills",
    ),
    [EXECUTOR_IDS.codex]: [
      ...skillsIn(rootOf(environment.CODEX_HOME, home, ".codex"), "skills"),
      ...skillsIn(rootOf(undefined, home, ".agents"), "skills"),
    ],
  };
};

type Reading =
  | { readonly digest: string; readonly kind: "read" }
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable"; readonly reason: string };

const unreadable = (reason: string): Reading => ({
  kind: "unreadable",
  reason,
});

/**
 * The bytes of one regular file within the bound, read through one handle.
 * A file that grew or shrank since the handle's stat is mid-write.
 */
const boundedBytes = (fileSystem: FileSystem.FileSystem, path: string) =>
  Effect.gen(function* () {
    const file = yield* fileSystem.open(path, { flag: "r" });
    const info = yield* file.stat;
    if (info.type !== "File") return unreadable("not_a_file");
    if (Number(info.size) > MAX_COPY_BYTES) return unreadable("too_large");
    const bytes = yield* file.readAlloc(MAX_COPY_BYTES + 1, {
      position: BigInt(0),
    });
    const read = Option.getOrElse(bytes, () => new Uint8Array());
    return read.byteLength === Number(info.size)
      ? ({ digest: fileDigestOf(read), kind: "read" } as const)
      : unreadable("changed");
  }).pipe(Effect.scoped);

/**
 * One copy's digest. A copy counts when its real path lies inside one of the
 * harness folders, themselves real paths, so a linked `SKILL.md` never
 * reports the digest of a file elsewhere. The type check refuses a special
 * file before any open. Reads, never writes.
 */
const readCopy = Effect.fn("SkillsSync.readMaiaSkillCopy")(function* (
  fileSystem: FileSystem.FileSystem,
  roots: readonly string[],
  path: string,
) {
  const real = yield* fileSystem.realPath(path);
  if (!roots.some((root) => insideDirectory(root, real)))
    return unreadable("outside_folders");
  if ((yield* fileSystem.stat(real)).type !== "File")
    return unreadable("not_a_file");
  return yield* boundedBytes(fileSystem, real);
});

const settled = (
  fileSystem: FileSystem.FileSystem,
  roots: readonly string[],
  path: string,
): Effect.Effect<Reading> =>
  readCopy(fileSystem, roots, path).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        error.reason._tag === "NotFound"
          ? ({ kind: "missing" } as const)
          : unreadable(error.reason._tag),
      ),
    ),
  );

/**
 * Opening a FIFO blocks until a writer comes, and the open cannot be
 * interrupted, so the read runs on a detached fiber and the deadline cuts
 * the wait, not the read: a FIFO swapped in after the type check costs a
 * blocked open, never a hung `show`.
 */
const copyReading = (
  fileSystem: FileSystem.FileSystem,
  roots: readonly string[],
  path: string,
): Effect.Effect<Reading> =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkDetach(settled(fileSystem, roots, path));
    const reading = yield* Fiber.join(fiber).pipe(
      Effect.timeoutOption(COPY_TIMEOUT),
    );
    if (Option.isNone(reading))
      yield* Effect.forkDetach(Fiber.interrupt(fiber));
    return Option.getOrElse(reading, () => unreadable("timeout"));
  }).pipe(
    Effect.tap((reading) =>
      reading.kind === "unreadable"
        ? Effect.logWarning(
            `A Maia skill copy is unreadable: ${reading.reason}.`,
          )
        : Effect.void,
    ),
  );

/** An edit outranks a copy the Node could not read, then an earlier release, then the current one. */
const RANK: Readonly<Record<Copy["state"], number>> = {
  edited: 4,
  installed: 1,
  missing: 0,
  outdated: 2,
  unreadable: 3,
};

const copyOf = (
  skill: MaiaSkill,
  id: VendorExecutorId,
  reading: Reading,
): Copy => {
  if (reading.kind !== "read") return { id, state: reading.kind };
  const copy = classifyMaiaSkillCopy(skill, reading.digest);
  return copy.state === "edited"
    ? { digest: reading.digest, id, state: copy.state }
    : { digest: reading.digest, id, ...copy };
};

/** A harness with copies in two folders shows the one that most needs a person. */
const harnessCopy = (
  fileSystem: FileSystem.FileSystem,
  [skill, roots]: readonly [MaiaSkill, readonly string[]],
  [id, folders]: readonly [VendorExecutorId, readonly string[]],
) =>
  Effect.forEach(folders, (folder) =>
    copyReading(fileSystem, roots, join(folder, skill.name, "SKILL.md")),
  ).pipe(
    Effect.map((readings) =>
      readings
        .map((reading) => copyOf(skill, id, reading))
        .reduce<Copy>(
          (worst, copy) =>
            RANK[copy.state] > RANK[worst.state] ? copy : worst,
          { id, state: "missing" },
        ),
    ),
  );

/** The real paths of the folders that exist. */
const realRoots = (
  fileSystem: FileSystem.FileSystem,
  folders: MaiaSkillFolders,
) =>
  Effect.forEach(
    VENDOR_EXECUTOR_IDS.flatMap((id) => folders[id]),
    (folder) => fileSystem.realPath(folder).pipe(Effect.option),
  ).pipe(Effect.map((roots) => roots.flatMap(Option.toArray)));

/**
 * The Maia skills a person installs in a harness's user folder, and how each
 * harness's copy stands against the one this Node embeds. Skills the Node
 * injects into Sessions are not listed.
 */
export const readMaiaSkills = Effect.fn("SkillsSync.readMaiaSkills")(function* (
  fileSystem: FileSystem.FileSystem,
  folders: MaiaSkillFolders,
) {
  const roots = yield* realRoots(fileSystem, folders);
  return yield* Effect.forEach(
    MAIA_SKILLS.filter(({ install }) => install === "user"),
    (skill) =>
      Effect.forEach(VENDOR_EXECUTOR_IDS, (id) =>
        harnessCopy(fileSystem, [skill, roots], [id, folders[id]]),
      ).pipe(
        Effect.map((copies): Shown => ({
          digest: `sha256:${skill.digest}`,
          harnesses: copies,
          name: skill.name,
          version: skill.version,
        })),
      ),
  );
});
