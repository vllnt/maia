import type {
  SkillsSyncConfirmResult,
  SkillsSyncPreviewResult,
  SkillsSyncShowResult,
} from "@maiaos/sdk";

import type { RollbackState } from "../drift/index.js";

export const WORKSPACE = "team";
export const COMMIT = "c".repeat(40);

/** A digest made of one repeated hex digit, so a test can tell two apart. */
export const digest = (character: string): string =>
  `sha256:${character.repeat(64)}`;

const file = (path: string, character: string) => ({
  digest: digest(character),
  path,
});

/** A pin of three skills: `review`, `lint` (two files) and `deploy`. */
export const PIN: NonNullable<SkillsSyncShowResult["pin"]> = {
  digest: digest("9"),
  previousDigest: digest("8"),
  skills: [
    { digest: digest("1"), files: [file("SKILL.md", "a")], name: "review" },
    {
      digest: digest("2"),
      files: [file("SKILL.md", "b"), file("scripts/check.sh", "c")],
      name: "lint",
    },
    { digest: digest("3"), files: [file("SKILL.md", "d")], name: "deploy" },
  ],
  source: { commit: COMMIT },
};

/** What the Node shows when one skill is in sync, one differs here and one is absent here. */
export const DRIFTED: SkillsSyncShowResult = {
  method: "skills.sync.show",
  pin: PIN,
  revision: "2",
  skills: [
    {
      localDigest: digest("1"),
      name: "review",
      pinnedDigest: digest("1"),
      state: "in_sync",
    },
    {
      localDigest: digest("e"),
      name: "lint",
      pinnedDigest: digest("2"),
      state: "edited",
    },
    { name: "deploy", pinnedDigest: digest("3"), state: "missing" },
  ],
  state: "drift",
  tampered: false,
  workspace: WORKSPACE,
};

/** What the Node shows when it holds no pin. */
export const UNPINNED: SkillsSyncShowResult = {
  method: "skills.sync.show",
  revision: "0",
  skills: [],
  state: "unpinned",
  tampered: false,
  workspace: WORKSPACE,
};

type Plan = SkillsSyncPreviewResult["plan"];

/** The Node's preview of a rollback to the earlier set, with the plan a test gives. */
export const previewOf = (
  plan: Partial<Plan> = {},
): SkillsSyncPreviewResult => ({
  commandId: "command_skills",
  digest: digest("8"),
  inputDigest: "e".repeat(64),
  kind: "rollback",
  method: "skills.sync.preview",
  plan: { changes: [], conflicts: [], proposals: [], ...plan },
  proof: "A".repeat(43),
  revision: "2",
  validUntil: "2026-11-23T09:05:00.000Z",
  workspace: WORKSPACE,
});

/** The preview of a rollback that would update `lint` and remove `deploy`. */
export const CLEAN: SkillsSyncPreviewResult = previewOf({
  changes: [
    { action: "update", name: "lint" },
    { action: "remove", name: "deploy" },
  ],
});

/** The preview of a rollback blocked by an edit of `lint` and the loss of `deploy`. */
export const BLOCKED: SkillsSyncPreviewResult = previewOf({
  conflicts: [
    {
      incomingDigest: digest("4"),
      localDigest: digest("e"),
      name: "lint",
      reason: "edited",
    },
    { incomingDigest: digest("5"), name: "deploy", reason: "missing" },
  ],
});

export const RECEIPT: SkillsSyncConfirmResult = {
  digest: digest("8"),
  kind: "rollback",
  method: "skills.sync.confirm",
  previousDigest: digest("9"),
  receiptId: "receipt_skills",
  replayed: false,
  revision: "3",
  source: { commit: COMMIT },
  workspace: WORKSPACE,
};

export const IDLE: RollbackState = { status: "idle" };
