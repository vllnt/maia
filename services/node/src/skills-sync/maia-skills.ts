import { join } from "node:path";

import {
  EXECUTOR_IDS,
  type SkillsSyncShowResult,
  VENDOR_EXECUTOR_IDS,
  type VendorExecutorId,
} from "@maiaos/protocol";
import { Effect, type FileSystem, Option } from "effect";

import { claudeConfigRoot } from "../discovery/index.js";
import {
  classifyMaiaSkillCopy,
  MAIA_SKILLS,
  type MaiaSkill,
} from "../maia-skills/index.js";

import { fileDigestOf } from "./manifest.js";

type Shown = NonNullable<SkillsSyncShowResult["maiaSkills"]>[number];
type Copy = Shown["harnesses"][number];

/** The user skills folders each harness reads on this Node's machine. */
export type MaiaSkillFolders = Readonly<
  Record<VendorExecutorId, readonly string[]>
>;

/** A larger `SKILL.md` is no copy of a Maia skill, and is never read. */
const MAX_COPY_BYTES = 256 * 1024;

const present = (value: string | undefined): value is string =>
  value !== undefined && value.length > 0;

/**
 * Claude Code reads `<config>/skills`, where `<config>` is
 * `CLAUDE_CONFIG_DIR` or `~/.claude` (the SDK's rule in
 * `discovery/sources/claude.ts`). Codex reads `$CODEX_HOME/skills`
 * (`~/.codex` by default, as `connection/testing/vendor-fakes.ts` renders
 * it) and `~/.agents/skills` (`docs/getting-started/sync-skills.mdx`); the
 * pinned skills CLI lists the same three folders. None without a home.
 */
export const maiaSkillFoldersOf = (
  environment: Readonly<Record<string, string | undefined>>,
): MaiaSkillFolders | undefined => {
  const home = environment.HOME;
  const claude = claudeConfigRoot(environment);
  if (!present(home) || claude === undefined) return undefined;
  const codex = present(environment.CODEX_HOME)
    ? environment.CODEX_HOME
    : join(home, ".codex");
  return {
    [EXECUTOR_IDS.claudeCode]: [join(claude, "skills")],
    [EXECUTOR_IDS.codex]: [
      join(codex, "skills"),
      join(home, ".agents", "skills"),
    ],
  };
};

/** The digest of a regular `SKILL.md` within the bound, or none. Reads, never writes. */
const copyDigest = (fileSystem: FileSystem.FileSystem, path: string) =>
  Effect.gen(function* () {
    const info = yield* fileSystem.stat(path);
    if (info.type !== "File" || Number(info.size) > MAX_COPY_BYTES)
      return Option.none<string>();
    return Option.some(fileDigestOf(yield* fileSystem.readFile(path)));
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()));

/** An edit outranks an earlier release, which outranks the current one. */
const RANK: Readonly<Record<Copy["state"], number>> = {
  edited: 3,
  installed: 1,
  missing: 0,
  outdated: 2,
};

const copyOf = (
  skill: MaiaSkill,
  id: VendorExecutorId,
  digest: string,
): Copy => {
  const copy = classifyMaiaSkillCopy(skill, digest);
  return copy.state === "edited"
    ? { digest, id, state: copy.state }
    : { digest, id, state: copy.state, version: copy.version };
};

/** A harness with copies in two folders shows the one that most needs a person. */
const harnessCopy = (
  fileSystem: FileSystem.FileSystem,
  skill: MaiaSkill,
  [id, folders]: readonly [VendorExecutorId, readonly string[]],
) =>
  Effect.forEach(folders, (folder) =>
    copyDigest(fileSystem, join(folder, skill.name, "SKILL.md")),
  ).pipe(
    Effect.map((digests) =>
      digests
        .flatMap((digest) =>
          Option.isSome(digest) ? [copyOf(skill, id, digest.value)] : [],
        )
        .reduce<Copy>(
          (worst, copy) =>
            RANK[copy.state] > RANK[worst.state] ? copy : worst,
          { id, state: "missing" },
        ),
    ),
  );

/** Every Maia skill this Node embeds, and how each harness's copy stands against it. */
export const readMaiaSkills = Effect.fn("SkillsSync.readMaiaSkills")(function* (
  fileSystem: FileSystem.FileSystem,
  folders: MaiaSkillFolders,
) {
  return yield* Effect.forEach(MAIA_SKILLS, (skill) =>
    Effect.forEach(VENDOR_EXECUTOR_IDS, (id) =>
      harnessCopy(fileSystem, skill, [id, folders[id]]),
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
