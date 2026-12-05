import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  SESSION_SKILL_SKIP_REASONS as skipReasons,
  SKILLS_SYNC_LIMITS as limits,
  skillsSyncConfirmParametersEffectSchema,
  skillsSyncConfirmResultEffectSchema,
  skillsSyncPreviewParametersEffectSchema,
  skillsSyncPreviewResultEffectSchema,
  skillsSyncShowParametersEffectSchema,
  skillsSyncShowResultEffectSchema,
} from "./effect-schema.js";

export const skillsSyncShowParametersSchema = makeEffectRuntimeSchema(
  skillsSyncShowParametersEffectSchema,
);
export type SkillsSyncShowParameters = InferRuntimeSchema<
  typeof skillsSyncShowParametersSchema
>;

export const skillsSyncShowResultSchema = makeEffectRuntimeSchema(
  skillsSyncShowResultEffectSchema,
);
export type SkillsSyncShowResult = InferRuntimeSchema<
  typeof skillsSyncShowResultSchema
>;

export const skillsSyncPreviewParametersSchema = makeEffectRuntimeSchema(
  skillsSyncPreviewParametersEffectSchema,
);
export type SkillsSyncPreviewParameters = InferRuntimeSchema<
  typeof skillsSyncPreviewParametersSchema
>;

export const skillsSyncPreviewResultSchema = makeEffectRuntimeSchema(
  skillsSyncPreviewResultEffectSchema,
);
export type SkillsSyncPreviewResult = InferRuntimeSchema<
  typeof skillsSyncPreviewResultSchema
>;

export const skillsSyncConfirmParametersSchema = makeEffectRuntimeSchema(
  skillsSyncConfirmParametersEffectSchema,
);
export type SkillsSyncConfirmParameters = InferRuntimeSchema<
  typeof skillsSyncConfirmParametersSchema
>;

export const skillsSyncConfirmResultSchema = makeEffectRuntimeSchema(
  skillsSyncConfirmResultEffectSchema,
);
export type SkillsSyncConfirmResult = InferRuntimeSchema<
  typeof skillsSyncConfirmResultSchema
>;

/** The change stream of a Workspace's synced skills; a record names it as `sync.` and the Workspace's name. */
export const SKILLS_SYNC_AGGREGATE_TYPE = "skills";

/** Keep public declarations independent of the private Effect schema module. */
export const SKILLS_SYNC_LIMITS: {
  readonly fileBytes: 131_072;
  readonly files: 192;
  readonly filesPerSkill: 32;
  readonly setBytes: 393_216;
  readonly skills: 64;
} = limits;

/** Why a Session did not get a synced Skill; `Session.syncedSkills` lists each. */
export const SESSION_SKILL_SKIP_REASONS: readonly [
  "name_taken",
  "no_worktree",
  "over_limit",
  "repository_path",
  "unreadable",
] = skipReasons;
