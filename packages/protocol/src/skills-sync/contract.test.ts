import { describe, expect, it } from "vitest";

import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import { SKILLS_SYNC_FEATURE_OPERATIONS } from "./feature.js";
import {
  SKILLS_SYNC_LIMITS,
  skillsSyncConfirmParametersSchema,
  skillsSyncConfirmResultSchema,
  skillsSyncPreviewParametersSchema,
  skillsSyncPreviewResultSchema,
  skillsSyncShowParametersSchema,
  skillsSyncShowResultSchema,
} from "./index.js";

const digest = (character: string) => `sha256:${character.repeat(64)}`;
const file = (path: string) => ({
  content: "IyBza2lsbA==",
  digest: digest("a"),
  path,
});
const skill = (name: string, files = [file("SKILL.md")]) => ({
  digest: digest("b"),
  files,
  name,
});
const set = (skills = [skill("review")]) => ({
  digest: digest("c"),
  skills,
  source: { commit: "d".repeat(40) },
});
const preview = (change: unknown) => ({
  change,
  commandId: "cmd-1",
  workspace: "team",
});
const confirmation = {
  commandId: "cmd-1",
  inputDigest: "e".repeat(64),
  proof: "A".repeat(43),
  revision: "0",
  validUntil: "2026-11-19T10:00:30.000Z",
  workspace: "team",
};
const plan = {
  changes: [{ action: "add", name: "review" }],
  conflicts: [{ localDigest: digest("a"), name: "notes", reason: "edited" }],
  proposals: [{ kind: "edited", localDigest: digest("a"), name: "notes" }],
};

const accepts = (value: unknown) =>
  skillsSyncPreviewParametersSchema.safeParse(value).success;

describe("skills sync contract", () => {
  it("takes a set to apply or a rollback, for one Workspace", () => {
    expect(accepts(preview({ kind: "apply", set: set() }))).toBe(true);
    expect(accepts(preview({ kind: "rollback" }))).toBe(true);
    expect(
      skillsSyncShowParametersSchema.safeParse({ workspace: "team" }).success,
    ).toBe(true);
    expect(accepts({ change: { kind: "rollback" }, commandId: "cmd-1" })).toBe(
      false,
    );
  });

  it("refuses a Workspace or skill name that is not a lowercase slug", () => {
    ["Team", "-team", "te am", "a".repeat(64), "../x", ""].forEach((name) => {
      expect(
        skillsSyncShowParametersSchema.safeParse({ workspace: name }).success,
      ).toBe(false);
      expect(accepts(preview({ kind: "apply", set: set([skill(name)]) }))).toBe(
        false,
      );
    });
  });

  it("refuses a file path that leaves the skill folder, hides, or exceeds the bounds", () => {
    [
      "../SKILL.md",
      "/SKILL.md",
      ".hidden",
      "a//b",
      "a/./b",
      "a/b/c/d/e",
      "a\\b",
      "a".repeat(97),
      "",
    ].forEach((path) => {
      expect(
        accepts(
          preview({ kind: "apply", set: set([skill("review", [file(path)])]) }),
        ),
      ).toBe(false);
    });
    expect(
      accepts(
        preview({
          kind: "apply",
          set: set([skill("review", [file("references/guide.md")])]),
        }),
      ),
    ).toBe(true);
  });

  it("refuses a digest that is not a sha256, a commit that is not an object name and a repeated name or path", () => {
    expect(
      accepts(preview({ kind: "apply", set: { ...set(), digest: "abc" } })),
    ).toBe(false);
    expect(
      accepts(
        preview({
          kind: "apply",
          set: { ...set(), source: { commit: "main" } },
        }),
      ),
    ).toBe(false);
    expect(
      accepts(
        preview({
          kind: "apply",
          set: set([skill("review"), skill("review")]),
        }),
      ),
    ).toBe(false);
    expect(
      accepts(
        preview({
          kind: "apply",
          set: set([skill("review", [file("SKILL.md"), file("SKILL.md")])]),
        }),
      ),
    ).toBe(false);
  });

  it("bounds the skills, files and bytes a set may carry", () => {
    const many = Array.from(
      { length: SKILLS_SYNC_LIMITS.skills + 1 },
      (_, index) => skill(`skill-${String(index)}`),
    );
    expect(accepts(preview({ kind: "apply", set: set(many) }))).toBe(false);
    const manyFiles = Array.from(
      { length: SKILLS_SYNC_LIMITS.filesPerSkill + 1 },
      (_, index) => file(`f${String(index)}.md`),
    );
    expect(
      accepts(
        preview({ kind: "apply", set: set([skill("review", manyFiles)]) }),
      ),
    ).toBe(false);
    const wholeSet = Array.from(
      {
        length:
          Math.ceil(
            SKILLS_SYNC_LIMITS.files / SKILLS_SYNC_LIMITS.filesPerSkill,
          ) + 1,
      },
      (_, index) =>
        skill(
          `skill-${String(index)}`,
          Array.from(
            { length: SKILLS_SYNC_LIMITS.filesPerSkill },
            (__, inner) => file(`f${String(inner)}.md`),
          ),
        ),
    );
    expect(accepts(preview({ kind: "apply", set: set(wholeSet) }))).toBe(false);
    const big = {
      ...file("SKILL.md"),
      content: "A".repeat(Math.ceil(SKILLS_SYNC_LIMITS.fileBytes / 3) * 4 + 4),
    };
    expect(
      accepts(preview({ kind: "apply", set: set([skill("review", [big])]) })),
    ).toBe(false);
    const full = {
      ...file("SKILL.md"),
      content: "A".repeat(Math.ceil(SKILLS_SYNC_LIMITS.fileBytes / 3) * 4),
    };
    const overSet = Array.from({ length: 4 }, (_, index) =>
      skill(`skill-${String(index)}`, [{ ...full }]),
    );
    expect(accepts(preview({ kind: "apply", set: set(overSet) }))).toBe(false);
  });

  it("carries the proof of a preview into the confirmation that repeats it", () => {
    expect(
      skillsSyncPreviewResultSchema.safeParse({
        ...confirmation,
        digest: digest("c"),
        kind: "apply",
        method: "skills.sync.preview",
        plan,
      }).success,
    ).toBe(true);
    const parameters = { ...confirmation, change: { kind: "rollback" } };
    expect(
      skillsSyncConfirmParametersSchema.safeParse(parameters).success,
    ).toBe(true);
    [
      { proof: "short" },
      { inputDigest: "sha256:abc" },
      { validUntil: "tomorrow" },
      { revision: "-1" },
      { workspace: "Team" },
    ].forEach((patch) => {
      expect(
        skillsSyncConfirmParametersSchema.safeParse({ ...parameters, ...patch })
          .success,
      ).toBe(false);
    });
  });

  it("reports the pin, how each skill stands and whether the pin was tampered with", () => {
    const pinned = {
      digest: digest("c"),
      previousDigest: digest("f"),
      skills: [
        {
          digest: digest("b"),
          files: [{ digest: digest("a"), path: "SKILL.md" }],
          name: "review",
        },
      ],
      source: { commit: "d".repeat(40) },
    };
    const shown = {
      method: "skills.sync.show",
      pin: pinned,
      revision: "2",
      skills: [
        {
          localDigest: digest("a"),
          name: "review",
          pinnedDigest: digest("a"),
          state: "in_sync",
        },
        { localDigest: digest("b"), name: "notes", state: "added" },
        { name: "gone", pinnedDigest: digest("c"), state: "missing" },
      ],
      state: "drift",
      tampered: false,
      workspace: "team",
    };
    expect(skillsSyncShowResultSchema.safeParse(shown).success).toBe(true);
    expect(
      skillsSyncShowResultSchema.safeParse({ ...shown, state: "stale" })
        .success,
    ).toBe(false);
    expect(
      skillsSyncShowResultSchema.safeParse({
        ...shown,
        skills: [{ name: "review", state: "forked" }],
      }).success,
    ).toBe(false);
  });

  it("shows each Maia skill with every harness's copy, and an older Node's answer without them", () => {
    const shown = {
      method: "skills.sync.show",
      revision: "0",
      skills: [],
      state: "unpinned",
      tampered: false,
      workspace: "team",
    };
    const worker = (harnesses: readonly unknown[]) => ({
      digest: digest("a"),
      harnesses,
      name: "maia-worker",
      version: 3,
    });
    const copies = [
      {
        digest: digest("a"),
        id: "claude-code",
        state: "installed",
        version: 3,
      },
      { digest: digest("b"), id: "codex-cli", state: "outdated", version: 1 },
    ];
    const accepted = (maiaSkills: unknown) =>
      skillsSyncShowResultSchema.safeParse({ ...shown, maiaSkills }).success;
    expect(skillsSyncShowResultSchema.safeParse(shown).success).toBe(true);
    expect(accepted([])).toBe(true);
    expect(accepted([worker(copies)])).toBe(true);
    expect(
      accepted([
        worker([
          { digest: digest("c"), id: "claude-code", state: "edited" },
          { id: "codex-cli", state: "missing" },
        ]),
      ]),
    ).toBe(true);
    expect(accepted([worker([{ id: "codex-cli", state: "unreadable" }])])).toBe(
      true,
    );
    [
      { id: "claude-code", state: "stale" },
      { id: "pi", state: "missing" },
      { digest: digest("a"), id: "claude-code", state: "missing" },
      { digest: digest("a"), id: "claude-code", state: "unreadable" },
      { id: "claude-code", state: "edited" },
      { digest: digest("a"), id: "claude-code", state: "edited", version: 1 },
      { digest: digest("a"), id: "claude-code", state: "installed" },
      { digest: digest("a"), id: "claude-code", state: "outdated", version: 0 },
      { digest: "abc", id: "claude-code", state: "installed", version: 1 },
      { id: "claude-code", path: "/home/x/.claude/skills", state: "missing" },
    ].forEach((copy) => {
      expect(accepted([worker([copy])]), JSON.stringify(copy)).toBe(false);
    });
    expect(accepted([worker([copies[0], copies[0]])])).toBe(false);
    expect(accepted([{ ...worker(copies), version: 1.5 }])).toBe(false);
    expect(accepted([{ ...worker(copies), name: "Maia" }])).toBe(false);
    expect(accepted([{ ...worker(copies), extra: true }])).toBe(false);
    expect(accepted(Array.from({ length: 17 }, () => worker(copies)))).toBe(
      false,
    );
  });

  it("returns a receipt with the digest it pinned and the one it replaced", () => {
    const receipt = {
      digest: digest("c"),
      kind: "apply",
      method: "skills.sync.confirm",
      previousDigest: digest("d"),
      receiptId: "receipt-1",
      replayed: false,
      revision: "2",
      source: { commit: "d".repeat(40) },
      workspace: "team",
    };
    expect(skillsSyncConfirmResultSchema.safeParse(receipt).success).toBe(true);
    expect(
      skillsSyncConfirmResultSchema.safeParse({ ...receipt, kind: "remove" })
        .success,
    ).toBe(false);
  });

  it("joins the Node request and result unions", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "skills.sync.preview",
        parameters: preview({ kind: "rollback" }),
      }).success,
    ).toBe(true);
    expect(
      localNodeSuccessResultSchema.safeParse({
        digest: digest("c"),
        kind: "rollback",
        method: "skills.sync.confirm",
        receiptId: "receipt-1",
        replayed: true,
        revision: "3",
        source: { commit: "d".repeat(40) },
        workspace: "team",
      }).success,
    ).toBe(true);
  });

  it("exposes every operation to the CLI and a paired client, and its show and preview to the reviewed Desktop renderer", () => {
    expect(
      SKILLS_SYNC_FEATURE_OPERATIONS.map(({ method, projections }) => [
        method,
        projections.cli,
        projections.paired,
        projections.agent.access,
        projections.coordinator,
        projections.desktop,
        projections.mobile,
        projections.voice,
      ]),
    ).toEqual(
      ["show", "preview", "confirm"].map((name) => [
        `skills.sync.${name}`,
        true,
        true,
        "human-only",
        false,
        name === "confirm" ? false : "reviewed-renderer-local-node",
        false,
        false,
      ]),
    );
  });
});
