import { Buffer } from "node:buffer";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  type ApplySet,
  fileDigestOf,
  setDigestOf,
  skillDigestOf,
} from "../../skills-sync/index.js";

/** One skill folder: each file as a path and its text. */
export type SkillFolder = readonly (readonly [path: string, text: string])[];

export const SKILLS_COMMIT = "a".repeat(40);

/** A skill folder with its `SKILL.md` and any further files. */
export const skillFolder = (
  skillText: string,
  ...more: SkillFolder
): SkillFolder => [["SKILL.md", skillText], ...more];

const digestsOfFolder = (folder: SkillFolder) =>
  folder.map(([path, text]) => {
    const bytes = Buffer.from(text);
    return {
      content: bytes.toString("base64"),
      digest: fileDigestOf(bytes),
      path,
    };
  });

/** A set to apply, built from skill folders, with every digest computed from the text. */
export const setOf = (
  skills: Readonly<Record<string, SkillFolder>>,
  commit = SKILLS_COMMIT,
): ApplySet => {
  const built = Object.entries(skills).map(([name, folder]) => {
    const files = digestsOfFolder(folder);
    return { digest: skillDigestOf(files), files, name };
  });
  return { digest: setDigestOf(built), skills: built, source: { commit } };
};

/** The digest a folder has as a skill of a set. */
export const skillDigestOfFolder = (folder: SkillFolder): string =>
  skillDigestOf(digestsOfFolder(folder));

/**
 * Writes `folder` as skill `name` of the synced set `key` under a Node's
 * skills sync `root`, where a confirmed apply leaves it.
 */
export const writeSyncedSkill = async (
  root: string,
  [key, name]: readonly [key: string, name: string],
  folder: SkillFolder,
): Promise<void> => {
  await Promise.all(
    folder.map(async ([path, text]) => {
      const target = join(root, key, "skills", name, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, text);
    }),
  );
};

/**
 * A synced Skill as a launch's preparation carries it: written as skill
 * `name` of set `key` under `root`, with its digests.
 */
export const syncedSkillAt = async (
  root: string,
  [key, name]: readonly [key: string, name: string],
  folder: SkillFolder,
) => {
  await writeSyncedSkill(root, [key, name], folder);
  return {
    digest: skillDigestOfFolder(folder),
    directory: join(root, key, "skills", name),
    files: digestsOfFolder(folder)
      .map(({ digest, path }) => ({ digest, path }))
      .toSorted((left, right) => (left.path < right.path ? -1 : 1)),
    key,
    name,
  };
};
