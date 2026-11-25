import { createHash } from "node:crypto";
import { appendFile, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { LocalNodeClient } from "@maiaos/sdk";

import type { AreaSeed } from "./areas.js";

type Change = Parameters<LocalNodeClient["previewSkillsSync"]>[0]["change"];
type SkillsSet = Extract<Change, { kind: "apply" }>["set"];

/** One skill folder as the specs write it: each file's path and text. */
type Folder = readonly (readonly [path: string, text: string])[];
/** Skill folders by skill name. */
export type Skills = Readonly<Record<string, Folder>>;

/** The Workspaces this area seeds, each for one spec, so no spec depends on another's edits. */
export const SKILLS_SEEDED = {
  /** Holds the set `SET_B` alone, so it has no earlier set to restore. */
  browse: "browse",
  /** Never synced: the Node holds no pin for it. */
  empty: "empty-space",
  /** Holds `SET_A`, then `SET_B`: a rollback restores `SET_A`. */
  refused: "refused",
  /** Holds `SET_A`, then `SET_B`: a rollback restores `SET_A`. */
  rollback: "rollback",
} as const;

const REVIEW: Folder = [["SKILL.md", "Review every change.\n"]];

/** The set a Workspace syncs first. `lint` and `deploy` differ from `SET_B`; `review` does not. */
export const SET_A: Skills = {
  deploy: [["SKILL.md", "Deploy by hand.\n"]],
  lint: [
    ["SKILL.md", "Lint with the first rules.\n"],
    ["scripts/check.sh", "echo first\n"],
  ],
  review: REVIEW,
};

/** The set a Workspace syncs second. */
export const SET_B: Skills = {
  deploy: [["SKILL.md", "Deploy with the pipeline.\n"]],
  lint: [
    ["SKILL.md", "Lint with the strict rules.\n"],
    ["scripts/check.sh", "echo strict\n"],
  ],
  review: REVIEW,
};

/** The Git commits the two sets claim as their source. */
export const COMMITS = { a: "a".repeat(40), b: "b".repeat(40) } as const;

const sha = (value: Buffer | string): string =>
  createHash("sha256").update(value).digest("hex");

/**
 * A set to apply, with every digest computed as the Node computes it: a file's
 * digest covers its bytes, a skill's its paths and file digests in path order,
 * and a set's its names and skill digests in name order, as compact JSON with
 * sorted keys.
 */
export const setOf = (skills: Skills, commit: string): SkillsSet => {
  const built = Object.entries(skills)
    .toSorted(([left], [right]) => (left < right ? -1 : 1))
    .map(([name, folder]) => {
      const files = folder
        .toSorted(([left], [right]) => (left < right ? -1 : 1))
        .map(([path, text]) => ({
          content: Buffer.from(text).toString("base64"),
          digest: `sha256:${sha(text)}`,
          path,
        }));
      const digest = `sha256:${sha(
        JSON.stringify(
          files.map((file) => ({ digest: file.digest, path: file.path })),
        ),
      )}`;
      return { digest, files, name };
    });
  return {
    digest: `sha256:${sha(
      JSON.stringify(built.map(({ digest, name }) => ({ digest, name }))),
    )}`,
    skills: built,
    source: { commit },
  };
};

/** One apply: the set, the Workspace it goes to, and a key that names its requests. */
type Applied = {
  readonly key: string;
  readonly set: SkillsSet;
  readonly workspace: string;
};

/** Previews and confirms one apply of a set, as the SDK's two requests. */
const apply = async (
  client: LocalNodeClient,
  { key, set, workspace }: Applied,
) => {
  const change: Change = { kind: "apply", set };
  const commandId = `command_panel_skills_${key}`;
  const preview = await client.previewSkillsSync(
    { change, commandId, workspace },
    { messageId: `request_panel_skills_${key}_preview` },
  );
  await client.confirmSkillsSync(
    {
      change,
      commandId,
      inputDigest: preview.inputDigest,
      proof: preview.proof,
      revision: preview.revision,
      validUntil: preview.validUntil,
      workspace,
    },
    { messageId: `request_panel_skills_${key}_confirm` },
  );
};

/**
 * The skills area's seed: it runs after the base seed. It syncs `SET_B` into
 * one Workspace and `SET_A`, then `SET_B`, into two more, so a rollback has an
 * earlier set to restore. A fourth Workspace stays unsynced. The Node writes
 * each set's folders as it applies them; a spec then edits them on disk to
 * make the drift it shows.
 */
export const seed: AreaSeed = async ({ client }) => {
  const a = setOf(SET_A, COMMITS.a);
  const b = setOf(SET_B, COMMITS.b);
  await apply(client, {
    key: "browse_b",
    set: b,
    workspace: SKILLS_SEEDED.browse,
  });
  await apply(client, {
    key: "rollback_a",
    set: a,
    workspace: SKILLS_SEEDED.rollback,
  });
  await apply(client, {
    key: "rollback_b",
    set: b,
    workspace: SKILLS_SEEDED.rollback,
  });
  await apply(client, {
    key: "refused_a",
    set: a,
    workspace: SKILLS_SEEDED.refused,
  });
  await apply(client, {
    key: "refused_b",
    set: b,
    workspace: SKILLS_SEEDED.refused,
  });
};

/** With a runtime root override, the Node keeps its state in a folder of the root named by a hash; find the one that holds skills. */
const syncRoot = async (root: string): Promise<string> => {
  const names = await readdir(root);
  const found = await Promise.all(
    names.map(async (name) => {
      const folder = join(root, name, "skills-sync");
      return readdir(folder).then(
        () => [folder],
        () => [],
      );
    }),
  );
  const [folder] = found.flat();
  if (folder === undefined)
    throw new Error("The test Node has no skills folder.");
  return folder;
};

/** The folder one Workspace's shared skills live in on the test Node. */
const skillsFolder = async (root: string, workspace: string) =>
  join(await syncRoot(root), workspace, "skills");

/** Puts a Workspace's skill folders back as `skills` says: every skill, every file, nothing else of those skills. */
export const restore = async (
  root: string,
  workspace: string,
  skills: Skills,
): Promise<void> => {
  const base = await skillsFolder(root, workspace);
  await Promise.all(
    Object.entries(skills).map(async ([name, folder]) => {
      await rm(join(base, name), { force: true, recursive: true });
      await Promise.all(
        folder.map(async ([path, text]) => {
          const file = join(base, name, path);
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, text);
        }),
      );
    }),
  );
};

/** Edits one skill's `SKILL.md` on the test Node, as a person editing it by hand. */
export const edit = async (
  root: string,
  workspace: string,
  skill: string,
): Promise<void> => {
  await appendFile(
    join(await skillsFolder(root, workspace), skill, "SKILL.md"),
    "A line added by hand.\n",
  );
};

/** Deletes one skill's folder from the test Node. */
export const remove = async (
  root: string,
  workspace: string,
  skill: string,
): Promise<void> => {
  await rm(join(await skillsFolder(root, workspace), skill), {
    force: true,
    recursive: true,
  });
};
