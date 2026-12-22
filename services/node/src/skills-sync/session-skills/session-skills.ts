import { join } from "node:path";

import {
  EXECUTOR_IDS,
  type Session,
  type SESSION_SKILL_SKIP_REASONS,
  SKILLS_SYNC_LIMITS,
} from "@maiaos/protocol";
import { Effect, type FileSystem } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { MAIA_WORKER_SKILL } from "../../worker-skill/index.js";

import { readSharedSkills, type SharedSkill } from "./files.js";
import { fileDigestOf } from "./manifest.js";

const SET_KEY = /^[a-z0-9][a-z0-9-]{0,62}$/u;

/** A synced Skill a Session gets: its set's key, its name and its files in the sync. */
export type SessionSkill = SharedSkill & {
  /** The `description` of its SKILL.md, once a copy read the file. */
  readonly description?: string;
  readonly key: string;
  readonly name: string;
};

/** Why a Session does not get a synced Skill. */
export type SkipReason = (typeof SESSION_SKILL_SKIP_REASONS)[number];

/**
 * A synced Skill a Session does not get. For `name_taken`, `winner` names the
 * set whose Skill of that name it gets; absent when Maia's own Skill holds it.
 */
export type SkippedSessionSkill = {
  readonly key: string;
  readonly name: string;
  readonly reason: SkipReason;
  readonly winner?: string;
};

export type SessionSkills = {
  readonly delivered: readonly SessionSkill[];
  readonly skipped: readonly SkippedSessionSkill[];
};

/** One Skill's files as bytes, each checked against the digest the sync listed. */
export type SessionSkillFile = {
  readonly bytes: Uint8Array;
  readonly path: string;
};

const setKeys = (fileSystem: FileSystem.FileSystem, root: string) =>
  fileSystem.exists(root).pipe(
    Effect.flatMap((exists) =>
      exists ? fileSystem.readDirectory(root) : Effect.succeed([]),
    ),
    Effect.map((names) =>
      names.filter((name) => SET_KEY.test(name)).toSorted(),
    ),
  );

/** One set's Skills; the Node logs a set it cannot read and gives none of it. */
const readSet = (
  fileSystem: FileSystem.FileSystem,
  root: string,
  key: string,
) =>
  readSharedSkills({ fileSystem, root, workspace: key }).pipe(
    Effect.map((skills) => [key, skills] as const),
    Effect.catch((error) =>
      Effect.logWarning(
        `Synced Skills set ${key} reaches no Session: ${error.message}`,
      ).pipe(Effect.as([key, new Map<string, SharedSkill>()] as const)),
    ),
  );

type Choice = {
  readonly delivered: SessionSkill[];
  readonly owners: Map<string, string>;
  readonly skipped: SkippedSessionSkill[];
};

const choose = (
  choice: Choice,
  skill: SessionSkill,
): SkippedSessionSkill | undefined => {
  const { key, name } = skill;
  const winner = choice.owners.get(name);
  if (name === MAIA_WORKER_SKILL.name)
    return { key, name, reason: "name_taken" };
  if (winner !== undefined) return { key, name, reason: "name_taken", winner };
  if (choice.delivered.length >= SKILLS_SYNC_LIMITS.skills)
    return { key, name, reason: "over_limit" };
  choice.owners.set(name, key);
  choice.delivered.push(skill);
  return undefined;
};

/**
 * Every synced set in ascending key order: the first set holding a name
 * gives the Session that Skill. The Session gets no later Skill of the same
 * name, nor one named like Maia's own Skill, and at most one set's worth of
 * Skills; the skipped list holds as much.
 */
export const chooseSessionSkills = (
  sets: readonly (readonly [string, ReadonlyMap<string, SharedSkill>])[],
): SessionSkills => {
  const choice: Choice = { delivered: [], owners: new Map(), skipped: [] };
  sets.forEach(([key, skills]) => {
    skills.forEach((skill, name) => {
      const skipped = choose(choice, { ...skill, key, name });
      if (skipped !== undefined) choice.skipped.push(skipped);
    });
  });
  return {
    delivered: choice.delivered,
    skipped: choice.skipped.slice(0, SKILLS_SYNC_LIMITS.skills),
  };
};

const logSkipped = (skipped: readonly SkippedSessionSkill[]) =>
  Effect.forEach(
    skipped,
    (skill) =>
      Effect.logWarning(
        `Synced Skill ${skill.name} of set ${skill.key} reaches no Session: ${skill.reason}${skill.winner === undefined ? "" : `, set ${skill.winner} holds the name`}.`,
      ),
    { discard: true },
  );

/** The synced Skills a Session launching now gets, from every set under `root`. */
export const readSessionSkills = (
  fileSystem: FileSystem.FileSystem,
  root: string,
): Effect.Effect<SessionSkills, NodeRuntimeError> =>
  setKeys(fileSystem, root).pipe(
    Effect.flatMap((keys) =>
      Effect.forEach(keys, (key) => readSet(fileSystem, root, key)),
    ),
    Effect.map(chooseSessionSkills),
    Effect.tap(({ skipped }) => logSkipped(skipped)),
    Effect.catchTag("PlatformError", () =>
      Effect.fail(
        makeNodeRuntimeError(
          "storage_failed",
          "The synced Skills folder could not be read.",
        ),
      ),
    ),
  );

const changed = (skill: SessionSkill) =>
  makeNodeRuntimeError(
    "storage_conflict",
    `Synced Skill ${skill.name} of set ${skill.key} changed while a Session launched.`,
  );

/**
 * Reads a Skill's files for a copy. A file that no longer matches its
 * digest, because a sync replaced the set meanwhile, fails the read.
 */
export const readSessionSkillFiles = (
  fileSystem: FileSystem.FileSystem,
  skill: SessionSkill,
): Effect.Effect<readonly SessionSkillFile[], NodeRuntimeError> =>
  Effect.forEach(skill.files, (file) =>
    fileSystem.readFile(join(skill.directory, file.path)).pipe(
      Effect.mapError(() => changed(skill)),
      Effect.filterOrFail(
        (bytes) => fileDigestOf(bytes) === file.digest,
        () => changed(skill),
      ),
      Effect.map((bytes) => ({ bytes, path: file.path })),
    ),
  );

/** No synced Skills: a Node without a skills sync, or a launch that takes none. */
export const NO_SESSION_SKILLS: SessionSkills = { delivered: [], skipped: [] };

/**
 * Where a launch's synced Skills go: Claude Code takes them in its launch
 * plugin, sandboxed or on the host; Codex reads them in its coding
 * worktree's `.agents/skills`. A Codex Session with no worktree of its own,
 * reading or on the host, gets none (`withheld`). Other runtimes take no
 * Skills.
 */
export const sessionSkillsRoute = (launch: {
  readonly access: "read" | "write";
  readonly executorKind?: string;
  readonly hostAuthority: boolean;
}): "plugin" | "withheld" | "worktree" | undefined => {
  if (launch.executorKind === EXECUTOR_IDS.claudeCode) return "plugin";
  if (launch.executorKind !== EXECUTOR_IDS.codex) return;
  return launch.access === "write" && !launch.hostAuthority
    ? "worktree"
    : "withheld";
};

/** Every chosen Skill becomes a `no_worktree` skip. */
export const withheldSessionSkills = (
  skills: SessionSkills,
): SessionSkills => ({
  delivered: [],
  skipped: [
    ...skills.skipped,
    ...skills.delivered.map(({ key, name }) => ({
      key,
      name,
      reason: "no_worktree" as const,
    })),
  ].slice(0, SKILLS_SYNC_LIMITS.skills),
});

/** The Session fact a launch records: none while no set holds a Skill. */
export const sessionSkillsFact = (
  skills: SessionSkills,
): Session["syncedSkills"] =>
  skills.delivered.length === 0 && skills.skipped.length === 0
    ? undefined
    : {
        delivered: skills.delivered.map(({ digest, key, name }) => ({
          digest,
          key,
          name,
        })),
        skipped: skills.skipped,
      };

/** The longest description a Session's instructions carry for one Skill. */
const DESCRIPTION_LIMIT = 1024;

const BLOCK_SCALAR = /^[>|][+-]?$/u;

const unquote = (value: string) =>
  /^(["']).*\1$/u.test(value) ? value.slice(1, -1) : value;

/** A `description:` value: plain, quoted, or a block of indented lines. */
const descriptionValue = (lines: readonly string[], index: number) => {
  const value = (lines[index] ?? "").slice("description:".length).trim();
  if (!BLOCK_SCALAR.test(value)) return unquote(value);
  const block = lines.slice(index + 1);
  const end = block.findIndex((line) => !/^\s/u.test(line));
  return (end === -1 ? block : block.slice(0, end)).join(" ");
};

/**
 * The `description` in a SKILL.md's front matter, on one line and cut to
 * 1024 characters; none without front matter or a description.
 */
export const skillDescriptionOf = (bytes: Uint8Array): string | undefined => {
  const lines = new TextDecoder().decode(bytes).split(/\r?\n/u);
  if (lines[0]?.trim() !== "---") return;
  const end = lines.indexOf("---", 1);
  const header = lines.slice(1, end === -1 ? 0 : end);
  const index = header.findIndex((line) => line.startsWith("description:"));
  if (index === -1) return;
  const text = descriptionValue(header, index).replaceAll(/\s+/gu, " ").trim();
  return text === "" ? undefined : text.slice(0, DESCRIPTION_LIMIT);
};
