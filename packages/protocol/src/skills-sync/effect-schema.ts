import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema as revision,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { VENDOR_EXECUTOR_IDS } from "../executor/index.js";

/**
 * What one set may hold (D-234). A set travels in one request, so its decoded
 * bytes stay under the Node API body limit once encoded.
 */
export const SKILLS_SYNC_LIMITS = {
  fileBytes: 131_072,
  files: 192,
  filesPerSkill: 32,
  setBytes: 393_216,
  skills: 64,
} as const;
const LIMITS = SKILLS_SYNC_LIMITS;

/** A Workspace key and a skill name: a lowercase slug that is also a safe folder name. */
const slug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/u),
);
/** A path inside one skill: one to four segments, none empty, hidden or `..`, in at most 96 characters. */
const filePath = Schema.String.check(
  Schema.isMaxLength(96),
  Schema.isPattern(
    /^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*){0,3}$/u,
  ),
);
const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));
/** The Git commit the client took the set from: an object name, recorded as provenance. */
const commit = Schema.String.check(
  Schema.isPattern(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u),
);
const source = Schema.Struct({ commit });
const base64 = Schema.String.check(
  Schema.isMaxLength(Math.ceil(LIMITS.fileBytes / 3) * 4),
);

const filePin = Schema.Struct({ digest, path: filePath });
const skillPin = Schema.Struct({
  digest,
  files: Schema.Array(filePin).check(
    Schema.isBetweenLength(1, LIMITS.filesPerSkill),
  ),
  name: slug,
});
/** What a Node pins: names and digests, never content. */
export const skillsSyncPinEffectSchema = Schema.Struct({
  digest,
  skills: Schema.Array(skillPin).check(Schema.isMaxLength(LIMITS.skills)),
  source,
});

const fileContent = Schema.Struct({ ...filePin.fields, content: base64 });
const skillContent = Schema.Struct({
  ...skillPin.fields,
  files: Schema.Array(fileContent).check(
    Schema.isBetweenLength(1, LIMITS.filesPerSkill),
  ),
});
/** A set to apply, with its content; the Node recomputes every digest from the content. */
const skillsSet = Schema.Struct({
  digest,
  skills: Schema.Array(skillContent).check(Schema.isMaxLength(LIMITS.skills)),
  source,
}).check(
  Schema.makeFilter(
    (set) => {
      const files = set.skills.flatMap((skill) => skill.files);
      return (
        new Set(set.skills.map((skill) => skill.name)).size ===
          set.skills.length &&
        set.skills.every(
          (skill) =>
            new Set(skill.files.map((file) => file.path)).size ===
            skill.files.length,
        ) &&
        files.length <= LIMITS.files &&
        files.reduce((sum, file) => sum + file.content.length, 0) <=
          Math.ceil(LIMITS.setBytes / 3) * 4
      );
    },
    {
      expected:
        "a set with unique skill names and file paths within the file and size limits",
    },
  ),
);

/** Apply a set, or restore the set this Node pinned before its current one. */
export const skillsSyncChangeEffectSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("apply"), set: skillsSet }),
  Schema.Struct({ kind: Schema.Literal("rollback") }),
]);

/** Why a Session did not get a synced Skill. */
export const SESSION_SKILL_SKIP_REASONS = [
  "name_taken",
  "no_worktree",
  "over_limit",
  "repository_path",
  "unreadable",
] as const;

/**
 * The synced Skills a Session's latest launch got, and each one it did not
 * get with the reason. Sets count in ascending key order: the first set
 * holding a name wins, and `winner` names it for a later Skill of that name.
 * Without `winner`, Maia's own Skill holds the name.
 */
export const sessionSyncedSkillsEffectSchema = Schema.Struct({
  delivered: Schema.Array(
    Schema.Struct({ digest, key: slug, name: slug }),
  ).check(Schema.isMaxLength(LIMITS.skills)),
  skipped: Schema.Array(
    Schema.Struct({
      key: slug,
      name: slug,
      reason: Schema.Literals(SESSION_SKILL_SKIP_REASONS),
      winner: Schema.optional(slug),
    }),
  ).check(Schema.isMaxLength(LIMITS.skills)),
});

const workspace = { workspace: slug };

/** `edited` and `added` are local changes a person may propose upstream; `missing` is a pinned skill gone from this Node. */
const localState = Schema.Literals(["added", "edited", "in_sync", "missing"]);

/** The bound on Maia skills in one answer; Maia ships two. */
const MAIA_SKILLS_LIMIT = 16;

/** A Maia skill's version: the place of its digest among its released digests, from 1. */
const version = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const harness = Schema.Literals(VENDOR_EXECUTOR_IDS);

/**
 * A harness's own copy of a Maia skill, in its user skills folders on this
 * Node: `installed` is this Node's digest, `outdated` an earlier release,
 * `edited` any other content, which Maia never overwrites, `missing` no copy
 * in those folders, and `unreadable` a copy the Node could not read. Paths
 * stay on the Node.
 */
const maiaSkillCopy = Schema.Union([
  Schema.Struct({
    id: harness,
    state: Schema.Literals(["missing", "unreadable"]),
  }),
  Schema.Struct({ digest, id: harness, state: Schema.Literal("edited") }),
  Schema.Struct({
    digest,
    id: harness,
    state: Schema.Literals(["installed", "outdated"]),
    version,
  }),
]);

const maiaSkill = Schema.Struct({
  digest,
  harnesses: Schema.Array(maiaSkillCopy).check(
    Schema.isMaxLength(VENDOR_EXECUTOR_IDS.length),
    Schema.makeFilter(
      (copies) => new Set(copies.map(({ id }) => id)).size === copies.length,
      { expected: "one entry per harness" },
    ),
  ),
  name: slug,
  version,
});

export const skillsSyncShowParametersEffectSchema = Schema.Struct(workspace);
export const skillsSyncShowResultEffectSchema = Schema.Struct({
  ...workspace,
  /** Maia's own skills and each harness's copy of them; absent from an older Node. */
  maiaSkills: Schema.optional(
    Schema.Array(maiaSkill).check(Schema.isMaxLength(MAIA_SKILLS_LIMIT)),
  ),
  method: Schema.Literal("skills.sync.show"),
  /** The Node's current pin; absent before the first apply. */
  pin: Schema.optional(
    Schema.Struct({
      ...skillsSyncPinEffectSchema.fields,
      previousDigest: Schema.optional(digest),
    }),
  ),
  revision,
  skills: Schema.Array(
    Schema.Struct({
      localDigest: Schema.optional(digest),
      name: slug,
      pinnedDigest: Schema.optional(digest),
      state: localState,
    }),
  ).check(Schema.isMaxLength(LIMITS.skills * 2)),
  state: Schema.Literals(["drift", "in_sync", "unpinned"]),
  /** The recorded pin no longer matches its own digests: the Node does not build on it. */
  tampered: Schema.Boolean,
});

const plan = Schema.Struct({
  changes: Schema.Array(
    Schema.Struct({
      action: Schema.Literals(["add", "remove", "update"]),
      name: slug,
    }),
  ).check(Schema.isMaxLength(LIMITS.skills * 2)),
  /** Local edits the apply would overwrite; a confirmation refuses while any remain. */
  conflicts: Schema.Array(
    Schema.Struct({
      incomingDigest: Schema.optional(digest),
      localDigest: Schema.optional(digest),
      name: slug,
      reason: Schema.Literals(["added", "edited", "missing"]),
    }),
  ).check(Schema.isMaxLength(LIMITS.skills * 2)),
  /** Local edits a person may propose upstream. Private skills are never read, so never listed. */
  proposals: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["added", "edited"]),
      localDigest: digest,
      name: slug,
    }),
  ).check(Schema.isMaxLength(LIMITS.skills * 2)),
});

const confirmation = {
  commandId: id,
  inputDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  revision,
  validUntil: recordedAtEffectSchema,
  ...workspace,
};

export const skillsSyncPreviewParametersEffectSchema = Schema.Struct({
  change: skillsSyncChangeEffectSchema,
  commandId: id,
  ...workspace,
});
export const skillsSyncPreviewResultEffectSchema = Schema.Struct({
  ...confirmation,
  /** The digest the Node would pin. */
  digest,
  kind: Schema.Literals(["apply", "rollback"]),
  method: Schema.Literal("skills.sync.preview"),
  plan,
});

export const skillsSyncConfirmParametersEffectSchema = Schema.Struct({
  ...confirmation,
  change: skillsSyncChangeEffectSchema,
});
export const skillsSyncConfirmResultEffectSchema = Schema.Struct({
  digest,
  kind: Schema.Literals(["apply", "rollback"]),
  method: Schema.Literal("skills.sync.confirm"),
  previousDigest: Schema.optional(digest),
  receiptId: id,
  replayed: Schema.Boolean,
  revision,
  source,
  ...workspace,
});

export const skillsSyncRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("skills.sync.show"),
    parameters: skillsSyncShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("skills.sync.preview"),
    parameters: skillsSyncPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("skills.sync.confirm"),
    parameters: skillsSyncConfirmParametersEffectSchema,
  }),
]);
export const skillsSyncResultEffectSchema = Schema.Union([
  skillsSyncShowResultEffectSchema,
  skillsSyncPreviewResultEffectSchema,
  skillsSyncConfirmResultEffectSchema,
]);
