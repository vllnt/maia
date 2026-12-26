import { Buffer } from "node:buffer";

import { describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  setOf,
  skillDigestOfFolder,
  skillFolder,
} from "../../testing/storage/index.js";

import {
  type ApplySet,
  digestsOf,
  fileDigestOf,
  pinHolds,
  pinOf,
  planOf,
  setDigestOf,
  showSkills,
  skillDigestOf,
  verifySet,
} from "./manifest.js";

const digest = (name: string) => `sha256:${name.padEnd(64, "0")}`;
const REVIEW_TEXT = "# review\n";
const REVIEW = skillFolder(REVIEW_TEXT);

const refusal = (action: () => unknown): string => {
  try {
    action();
  } catch (error) {
    if (error instanceof NodeRuntimeError) return error.message;
    throw error;
  }
  return "";
};

describe("skills digests", () => {
  it("hash a file, a skill and a set to values every Node computes alike", () => {
    // Independent known answers: SHA-256 of "abc", and of the canonical JSON of
    // the path-sorted and name-sorted digests. A change here breaks equality
    // across Nodes of different versions.
    const file = fileDigestOf(Buffer.from("abc"));
    expect(file).toBe(
      "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    const skill = skillDigestOf([{ digest: file, path: "SKILL.md" }]);
    expect(skill).toBe(
      "sha256:f54b5df87e4632976f2fb41a345c4f92de35a7838c4b0f968ff5cab10ad02c4e",
    );
    expect(setDigestOf([{ digest: skill, name: "review" }])).toBe(
      "sha256:2ecbf79ae78ef2941a12b47acfd356fad93392d88770e7227d14145108d72733",
    );
  });

  it("do not depend on the order of files or skills", () => {
    const files = [
      { digest: digest("a"), path: "SKILL.md" },
      { digest: digest("b"), path: "notes/more.md" },
    ];
    expect(skillDigestOf(files)).toBe(skillDigestOf(files.toReversed()));
    const skills = [
      { digest: digest("a"), name: "alpha" },
      { digest: digest("b"), name: "beta" },
    ];
    expect(setDigestOf(skills)).toBe(setDigestOf(skills.toReversed()));
  });

  it("change with a path, a file's content or a skill's name", () => {
    const base = skillDigestOf([{ digest: digest("a"), path: "SKILL.md" }]);
    expect(skillDigestOf([{ digest: digest("a"), path: "OTHER.md" }])).not.toBe(
      base,
    );
    expect(skillDigestOf([{ digest: digest("b"), path: "SKILL.md" }])).not.toBe(
      base,
    );
    expect(setDigestOf([{ digest: base, name: "one" }])).not.toBe(
      setDigestOf([{ digest: base, name: "two" }]),
    );
  });
});

describe("verifySet", () => {
  it("accepts a set whose digests match its content and keeps the bytes", () => {
    const verified = verifySet(setOf({ review: REVIEW }));
    expect(verified.skills[0]?.files[0]?.bytes).toEqual(
      Buffer.from("# review\n"),
    );
    expect(pinHolds(pinOf(verified))).toBe(true);
    expect(pinOf(verified).skills[0]?.files[0]).not.toHaveProperty("bytes");
  });

  it("refuses a file whose content does not match its digest", () => {
    const set = setOf({ review: REVIEW });
    const tampered: ApplySet = {
      ...set,
      skills: set.skills.map((skill) => ({
        ...skill,
        files: skill.files.map((file) => ({
          ...file,
          content: Buffer.from("# other\n").toString("base64"),
        })),
      })),
    };
    expect(refusal(() => verifySet(tampered))).toContain(
      "a file of skill review",
    );
  });

  it("refuses a skill digest or a set digest that does not match", () => {
    const set = setOf({ review: REVIEW });
    expect(
      refusal(() =>
        verifySet({
          ...set,
          skills: [{ ...set.skills[0], digest: digest("f") }],
        } as ApplySet),
      ),
    ).toContain("skill review");
    expect(refusal(() => verifySet({ ...set, digest: digest("f") }))).toContain(
      "the set",
    );
  });

  it("refuses a skill with no SKILL.md and a file or set over the byte limits", () => {
    expect(
      refusal(() => verifySet(setOf({ review: [["notes.md", "x"]] }))),
    ).toContain("no SKILL.md");
    expect(
      refusal(() =>
        verifySet(
          setOf({
            review: skillFolder(REVIEW_TEXT, ["big.md", "x".repeat(131_073)]),
          }),
        ),
      ),
    ).toContain("over the size limit");
    const heavy = Object.fromEntries(
      [0, 1, 2, 3].map((index) => [
        `skill-${String(index)}`,
        skillFolder(REVIEW_TEXT, ["big.md", "x".repeat(110_000)]),
      ]),
    );
    expect(refusal(() => verifySet(setOf(heavy)))).toContain(
      "set is over the size limit",
    );
  });
});

describe("pinHolds", () => {
  it("is false once a recorded digest or file list was changed", () => {
    const pin = pinOf(verifySet(setOf({ review: REVIEW })));
    expect(pinHolds(pin)).toBe(true);
    expect(pinHolds({ ...pin, digest: digest("f") })).toBe(false);
    expect(
      pinHolds({
        ...pin,
        skills: [{ ...pin.skills[0], digest: digest("f") }],
      } as typeof pin),
    ).toBe(false);
    expect(
      pinHolds({
        ...pin,
        skills: [
          {
            ...pin.skills[0],
            files: [{ digest: digest("f"), path: "SKILL.md" }],
          },
        ],
      } as typeof pin),
    ).toBe(false);
  });
});

const maps = (
  pinned: Record<string, string>,
  incoming: Record<string, string>,
  local: Record<string, string>,
) => ({
  incoming: new Map(Object.entries(incoming)),
  local: new Map(Object.entries(local)),
  pinned: new Map(Object.entries(pinned)),
});

describe("planOf", () => {
  it("adds, updates and removes the skills that are as the pin recorded them", () => {
    const plan = planOf(
      maps(
        { keep: "k", old: "o", same: "s" },
        { added: "n", keep: "k2", same: "s" },
        { keep: "k", old: "o", same: "s" },
      ),
    );
    expect(plan).toEqual({
      changes: [
        { action: "add", name: "added" },
        { action: "update", name: "keep" },
        { action: "remove", name: "old" },
      ],
      conflicts: [],
      proposals: [],
    });
  });

  it("never overwrites a skill edited here and offers it upstream", () => {
    const plan = planOf(maps({ notes: "p" }, { notes: "u" }, { notes: "e" }));
    expect(plan).toEqual({
      changes: [],
      conflicts: [
        {
          incomingDigest: "u",
          localDigest: "e",
          name: "notes",
          reason: "edited",
        },
      ],
      proposals: [{ kind: "edited", localDigest: "e", name: "notes" }],
    });
  });

  it("flags a skill added here that the set would add differently, and one removed here that the set would change", () => {
    const plan = planOf(
      maps({ gone: "p" }, { fresh: "u", gone: "u2" }, { fresh: "e" }),
    );
    expect(plan.changes).toEqual([]);
    expect(plan.conflicts).toEqual([
      { incomingDigest: "u", localDigest: "e", name: "fresh", reason: "added" },
      { incomingDigest: "u2", name: "gone", reason: "missing" },
    ]);
    expect(plan.proposals).toEqual([
      { kind: "added", localDigest: "e", name: "fresh" },
    ]);
  });

  it("needs nothing from a skill that already equals the incoming one, and leaves an edit the set drops as a proposal", () => {
    expect(planOf(maps({ a: "p" }, { a: "u" }, { a: "u" }))).toEqual({
      changes: [],
      conflicts: [],
      proposals: [],
    });
    const dropped = planOf(maps({ a: "p" }, {}, { a: "e" }));
    expect(dropped.conflicts).toEqual([
      { localDigest: "e", name: "a", reason: "edited" },
    ]);
    expect(dropped.proposals).toEqual([
      { kind: "edited", localDigest: "e", name: "a" },
    ]);
  });

  it("reads every local skill as added when the Node has no pin it can trust", () => {
    const plan = planOf(maps({}, { a: "u" }, { a: "l" }));
    expect(plan.conflicts).toEqual([
      { incomingDigest: "u", localDigest: "l", name: "a", reason: "added" },
    ]);
  });
});

describe("showSkills", () => {
  it("names how each skill stands against the pin", () => {
    const shown = showSkills(
      digestsOf([
        { digest: "p1", name: "same" },
        { digest: "p2", name: "edited" },
        { digest: "p3", name: "missing" },
      ]),
      digestsOf([
        { digest: "p1", name: "same" },
        { digest: "e2", name: "edited" },
        { digest: "a1", name: "added" },
      ]),
    );
    expect(shown).toEqual([
      { localDigest: "a1", name: "added", state: "added" },
      {
        localDigest: "e2",
        name: "edited",
        pinnedDigest: "p2",
        state: "edited",
      },
      { name: "missing", pinnedDigest: "p3", state: "missing" },
      { localDigest: "p1", name: "same", pinnedDigest: "p1", state: "in_sync" },
    ]);
  });

  it("matches the digest a folder has once it is a skill of a set", () => {
    const set = setOf({ review: REVIEW });
    expect(set.skills[0]?.digest).toBe(skillDigestOfFolder(REVIEW));
  });
});
