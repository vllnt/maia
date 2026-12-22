import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

import {
  SKILLS_SYNC_LIMITS,
  type SkillsSyncPreviewParameters,
  type SkillsSyncPreviewResult,
  type SkillsSyncShowResult,
} from "@maiaos/protocol";

import { canonicalJson, hash } from "../../canonical-json/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

/** The one file every skill holds, at its root. */
export const SKILL_FILE = "SKILL.md";

export type FileDigest = { readonly digest: string; readonly path: string };
export type SkillDigest = {
  readonly digest: string;
  readonly files: readonly FileDigest[];
  readonly name: string;
};
/** What a Node pins: names and digests, never content. */
export type SetPin = {
  readonly digest: string;
  readonly skills: readonly SkillDigest[];
  readonly source: { readonly commit: string };
};
export type SkillFile = FileDigest & { readonly bytes: Uint8Array };
export type SkillContent = Omit<SkillDigest, "files"> & {
  readonly files: readonly SkillFile[];
};
/** A set whose digests all match its content. */
export type VerifiedSet = Omit<SetPin, "skills"> & {
  readonly skills: readonly SkillContent[];
};

type Change = SkillsSyncPreviewParameters["change"];
export type ApplySet = Extract<Change, { kind: "apply" }>["set"];
type Plan = SkillsSyncPreviewResult["plan"];
type LocalState = SkillsSyncShowResult["skills"][number]["state"];

const digestOf = (value: unknown): string =>
  `sha256:${hash(canonicalJson(value))}`;

export const fileDigestOf = (bytes: Uint8Array): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

const byPath = (left: FileDigest, right: FileDigest): number =>
  left.path < right.path ? -1 : Number(left.path > right.path);
const byName = (left: { name: string }, right: { name: string }): number =>
  left.name < right.name ? -1 : Number(left.name > right.name);

/** A skill's digest covers its files' paths and digests, in path order. */
export const skillDigestOf = (files: readonly FileDigest[]): string =>
  digestOf(
    files.map(({ digest, path }) => ({ digest, path })).toSorted(byPath),
  );

/** A set's digest covers its skills' names and digests, in name order: equal content, equal digest, on every Node. */
export const setDigestOf = (
  skills: readonly { readonly digest: string; readonly name: string }[],
): string =>
  digestOf(
    skills.map(({ digest, name }) => ({ digest, name })).toSorted(byName),
  );

const mismatch = (what: string) =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `The skills set does not match its digest: ${what}.`,
  );

const verifiedFile = (
  skill: string,
  file: ApplySet["skills"][number]["files"][number],
): SkillFile => {
  const bytes = Buffer.from(file.content, "base64");
  if (bytes.byteLength > SKILLS_SYNC_LIMITS.fileBytes)
    throw makeNodeRuntimeError(
      "configuration_invalid",
      `A file of skill ${skill} is over the size limit.`,
    );
  if (fileDigestOf(bytes) !== file.digest)
    throw mismatch(`a file of skill ${skill}`);
  return { bytes, digest: file.digest, path: file.path };
};

/**
 * Recomputes every digest from the content, so a set that lies about its
 * digest fails before the Node writes or pins anything.
 */
export const verifySet = (set: ApplySet): VerifiedSet => {
  let total = 0;
  const skills = set.skills.map((skill): SkillContent => {
    const files = skill.files.map((file) => verifiedFile(skill.name, file));
    total += files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
    if (!files.some((file) => file.path === SKILL_FILE))
      throw makeNodeRuntimeError(
        "configuration_invalid",
        `Skill ${skill.name} holds no ${SKILL_FILE}.`,
      );
    if (skillDigestOf(files) !== skill.digest)
      throw mismatch(`skill ${skill.name}`);
    return { digest: skill.digest, files, name: skill.name };
  });
  if (total > SKILLS_SYNC_LIMITS.setBytes)
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The skills set is over the size limit.",
    );
  if (setDigestOf(skills) !== set.digest) throw mismatch("the set");
  return { digest: set.digest, skills, source: set.source };
};

export const pinOf = (set: VerifiedSet): SetPin => ({
  digest: set.digest,
  skills: set.skills.map(({ digest, files, name }) => ({
    digest,
    files: files.map(({ digest: fileDigest, path }) => ({
      digest: fileDigest,
      path,
    })),
    name,
  })),
  source: set.source,
});

/** Whether a recorded pin still matches its own digests; a pin that does not has changed since the Node recorded it. */
export const pinHolds = (pin: SetPin): boolean =>
  pin.skills.every((skill) => skillDigestOf(skill.files) === skill.digest) &&
  setDigestOf(pin.skills) === pin.digest;

export type Digests = ReadonlyMap<string, string>;

export const digestsOf = (
  skills: readonly { readonly digest: string; readonly name: string }[],
): Digests => new Map(skills.map(({ digest, name }) => [name, digest]));

const namesOf = (...maps: readonly Digests[]): readonly string[] =>
  [...new Set(maps.flatMap((map) => [...map.keys()]))].toSorted();

/**
 * How one skill stands against the pin: the same, edited, added or gone. A
 * Node that cannot trust its pin passes an empty one, so every local skill
 * then reads as added.
 */
const localStateOf = (
  pinned: string | undefined,
  local: string | undefined,
): LocalState => {
  if (pinned === local) return "in_sync";
  if (local === undefined) return "missing";
  return pinned === undefined ? "added" : "edited";
};

export const showSkills = (
  pinned: Digests,
  local: Digests,
): SkillsSyncShowResult["skills"] =>
  namesOf(pinned, local).map((name) => ({
    ...(local.has(name) ? { localDigest: local.get(name) } : {}),
    name,
    ...(pinned.has(name) ? { pinnedDigest: pinned.get(name) } : {}),
    state: localStateOf(pinned.get(name), local.get(name)),
  }));

type Step = {
  readonly change?: Plan["changes"][number];
  readonly conflict?: Plan["conflicts"][number];
  readonly proposal?: Plan["proposals"][number];
};

const actionOf = (incoming: string | undefined, local: string | undefined) => {
  if (incoming === undefined) return "remove";
  return local === undefined ? "add" : "update";
};

/** What one skill adds to the plan: a change, or a conflict with, for a local edit or addition, a proposal. */
const stepOf = (
  name: string,
  input: {
    readonly incoming: Digests;
    readonly local: Digests;
    readonly pinned: Digests;
  },
): Step => {
  const incoming = input.incoming.get(name);
  const local = input.local.get(name);
  const state = localStateOf(input.pinned.get(name), local);
  if (incoming === local) return {};
  if (state === "in_sync")
    return { change: { action: actionOf(incoming, local), name } };
  const conflict = {
    ...(incoming === undefined ? {} : { incomingDigest: incoming }),
    ...(local === undefined ? {} : { localDigest: local }),
    name,
    reason: state,
  };
  return state === "missing" || local === undefined
    ? { conflict }
    : { conflict, proposal: { kind: state, localDigest: local, name } };
};

/**
 * What applying `incoming` would do. A skill the person changed here that the
 * incoming set would change differently is a conflict and the Node never
 * overwrites it; a skill that already matches needs nothing; a clean skill
 * gets added, updated or removed. A local edit or addition also shows as a
 * proposal for upstream, unless upstream already holds it. The Node reads
 * `skills/` alone, so a private skill appears nowhere.
 */
export const planOf = (input: {
  readonly incoming: Digests;
  readonly local: Digests;
  readonly pinned: Digests;
}): Plan => {
  const steps = namesOf(input.pinned, input.incoming, input.local).map((name) =>
    stepOf(name, input),
  );
  return {
    changes: steps.flatMap(({ change }) => change ?? []),
    conflicts: steps.flatMap(({ conflict }) => conflict ?? []),
    proposals: steps.flatMap(({ proposal }) => proposal ?? []),
  };
};
