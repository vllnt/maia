import { isAbsolute, join } from "node:path";

import {
  EXECUTOR_IDS,
  type SkillsSyncShowResult,
  VENDOR_EXECUTOR_IDS,
  type VendorExecutorId,
} from "@maiaos/protocol";
import {
  Duration,
  Effect,
  Fiber,
  type FileSystem,
  Option,
  type Semaphore,
} from "effect";

import {
  classifyMaiaSkillCopy,
  MAIA_SKILLS,
  type MaiaSkill,
} from "../maia-skills/index.js";
import { insideDirectory } from "../runtime/process/resource/index.js";

import { fileDigestOf } from "./session-skills/index.js";

type Shown = NonNullable<SkillsSyncShowResult["maiaSkills"]>[number];
type Copy = Shown["harnesses"][number];
/** The user skills folders each harness reads on this Node's machine. */
export type MaiaSkillFolders = Readonly<
  Record<VendorExecutorId, readonly string[]>
>;

/** A larger `SKILL.md` is no copy of a Maia skill, and is never read whole. */
const MAX_COPY_BYTES = 256 * 1024;
/** One read, of the folders or of one copy; a slower one reads as unreadable. */
const READ_TIMEOUT = Duration.seconds(2);

/**
 * One permit, owned by the skills sync service, for every read of a harness
 * folder. A read stuck in an open that nothing can interrupt keeps it, so
 * at most one file-system thread is ever lost, and later reads give up at
 * once.
 */
export type MaiaSkillReads = Semaphore.Semaphore;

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
 * file before any open. Reads, never writes; an absent copy is missing.
 */
const readCopy = Effect.fn("SkillsSync.readMaiaSkillCopy")(
  function* (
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
  },
  (reading) =>
    reading.pipe(
      Effect.catch((error) =>
        Effect.succeed<Reading>(
          error.reason._tag === "NotFound"
            ? { kind: "missing" }
            : unreadable(error.reason._tag),
        ),
      ),
    ),
);

/**
 * Opening a FIFO blocks until a writer comes, and a real path or a stat on a
 * hung mount never returns; interrupting the fiber would free the permit but
 * not the file-system thread the call holds. So each read runs to its end on
 * a detached fiber holding the one permit, and the deadline cuts the wait,
 * not the read. None when the read took longer, or an earlier one still holds
 * the permit.
 */
const bounded = <TValue>(reads: MaiaSkillReads, read: Effect.Effect<TValue>) =>
  Effect.forkDetach(
    reads.withPermitsIfAvailable(1)(Effect.uninterruptible(read)),
  ).pipe(
    Effect.flatMap((fiber) =>
      Fiber.join(fiber).pipe(Effect.timeoutOption(READ_TIMEOUT)),
    ),
    Effect.map(Option.flatten),
  );

const warned = (reading: Reading): Effect.Effect<Reading> =>
  reading.kind === "unreadable"
    ? Effect.as(
        Effect.logWarning(
          `A Maia skill copy is unreadable: ${reading.reason}.`,
        ),
        reading,
      )
    : Effect.succeed(reading);

const copyReading = (
  fileSystem: FileSystem.FileSystem,
  [reads, roots]: readonly [MaiaSkillReads, readonly string[]],
  path: string,
): Effect.Effect<Reading> =>
  bounded(reads, readCopy(fileSystem, roots, path)).pipe(
    Effect.map(Option.getOrElse(() => unreadable("timeout"))),
    Effect.flatMap(warned),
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
  [skill, reads, roots]: readonly [
    MaiaSkill,
    MaiaSkillReads,
    Option.Option<readonly string[]>,
  ],
  [id, folders]: readonly [VendorExecutorId, readonly string[]],
) =>
  Effect.forEach(folders, (folder) =>
    Option.match(roots, {
      onNone: () => warned(unreadable("timeout")),
      onSome: (real) =>
        copyReading(
          fileSystem,
          [reads, real],
          join(folder, skill.name, "SKILL.md"),
        ),
    }),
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
 * injects into Sessions are not listed. Each read gives up after 2 seconds,
 * and while one hangs the others give up at once, so a `show` waits about
 * 2 seconds at most.
 */
export const readMaiaSkills = Effect.fn("SkillsSync.readMaiaSkills")(function* (
  fileSystem: FileSystem.FileSystem,
  folders: MaiaSkillFolders,
  reads: MaiaSkillReads,
) {
  const roots = yield* bounded(reads, realRoots(fileSystem, folders));
  return yield* Effect.forEach(
    MAIA_SKILLS.filter(({ install }) => install === "user"),
    (skill) =>
      Effect.forEach(VENDOR_EXECUTOR_IDS, (id) =>
        harnessCopy(fileSystem, [skill, reads, roots], [id, folders[id]]),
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
