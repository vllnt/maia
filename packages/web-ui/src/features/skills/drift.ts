import {
  type SkillsSyncPreviewResult,
  skillsSyncShowParametersSchema,
  type SkillsSyncShowResult,
} from "@maiaos/sdk";

/** How one skill's folder on this Node stands against the pin. */
export type LocalState = SkillsSyncShowResult["skills"][number]["state"];

/** A file the pin holds for a skill: its path and digest, never its content. */
export type PinnedFile = { readonly digest: string; readonly path: string };

/** One skill as the list shows it: its local state and the files the pin holds for it. */
export type SkillRow = SkillsSyncShowResult["skills"][number] & {
  readonly files: readonly PinnedFile[];
};

const DIGEST_PREFIX = "sha256:";
const SHORT_HEX = 12;

/**
 * What a state says. `edited` and `added` mean this Node's folder differs from
 * the pin; `missing` means the pin holds a skill that this Node lacks.
 */
export const STATE_TEXT: Readonly<
  Record<LocalState, { readonly detail: string; readonly label: string }>
> = {
  added: {
    detail: "This Node's folder holds a skill the pin does not.",
    label: "Added here",
  },
  edited: {
    detail: "This Node's folder differs from the pin.",
    label: "Edited here",
  },
  ["in_sync"]: {
    detail: "This Node's folder matches the pin.",
    label: "In sync",
  },
  missing: {
    detail: "The pin holds this skill, and this Node's folder does not.",
    label: "Missing here",
  },
};

/** The first characters of a digest: enough to tell two apart. */
export const shortDigest = (digest: string): string =>
  digest.slice(0, DIGEST_PREFIX.length + SHORT_HEX);

/** The first characters of a Git commit name. */
export const shortCommit = (commit: string): string =>
  commit.slice(0, SHORT_HEX);

/** Whether text is a Workspace key, by the protocol's own rule: a lowercase slug. */
export const isWorkspaceKey = (text: string): boolean =>
  skillsSyncShowParametersSchema.safeParse({ workspace: text }).success;

/** Each skill the Node reports, with the files the pin holds for it. A skill the pin does not hold has none. */
export const skillRows = (shown: SkillsSyncShowResult): readonly SkillRow[] => {
  const pinned = new Map(
    (shown.pin?.skills ?? []).map(({ files, name }) => [name, files]),
  );
  return shown.skills.map((skill) => ({
    ...skill,
    files: pinned.get(skill.name) ?? [],
  }));
};

/** The skills whose folder differs from the pin. */
export const drifted = (rows: readonly SkillRow[]): readonly SkillRow[] =>
  rows.filter(({ state }) => state !== "in_sync");

/** `1 skill`, `3 skills`. */
export const skillCount = (count: number): string =>
  `${String(count)} ${count === 1 ? "skill" : "skills"}`;

/** One line on how the Workspace stands: unpinned, an empty set, in sync, or the count of skills that differ from the pin. */
export const standingText = (
  shown: SkillsSyncShowResult,
  rows: readonly SkillRow[],
): string => {
  if (shown.pin === undefined)
    return rows.length === 0
      ? "No skills set is pinned for this Workspace yet."
      : `No skills set is pinned for this Workspace yet. This Node's folder holds ${skillCount(rows.length)}.`;
  if (rows.length === 0) return "The pinned set holds no skills.";
  const differing = drifted(rows).length;
  return differing === 0
    ? "Every skill matches the pin."
    : `Differs from the pin: ${String(differing)} of ${skillCount(rows.length)}.`;
};

/** What the Node's plan would do to one skill. */
export const ACTION_TEXT: Readonly<
  Record<SkillsSyncPreviewResult["plan"]["changes"][number]["action"], string>
> = { add: "Add", remove: "Remove", update: "Update" };

type Conflict = SkillsSyncPreviewResult["plan"]["conflicts"][number];

/**
 * Why one skill blocks a rollback: its folder on this Node differs from the
 * pin, and the earlier set would replace or remove it. The Node keeps the edit.
 */
export const conflictText = ({ incomingDigest, reason }: Conflict): string => {
  const here = STATE_TEXT[reason].label;
  if (incomingDigest === undefined)
    return `${here}. The earlier set does not hold it, so the rollback would remove it.`;
  return reason === "missing"
    ? `${here}. The earlier set holds it.`
    : `${here}. The earlier set holds a different version.`;
};
