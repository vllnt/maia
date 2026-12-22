import { describe, expect, it } from "vitest";

import {
  COMMIT,
  digest,
  DRIFTED,
  PIN,
  UNPINNED,
} from "../testing/skills-fixtures.js";

import {
  conflictText,
  drifted,
  isWorkspaceKey,
  shortCommit,
  shortDigest,
  skillRows,
  standingText,
  STATE_TEXT,
} from "./drift.js";

describe("the rows of a pinned set", () => {
  it("join each skill the Node reports with the files its pin holds", () => {
    const rows = skillRows(DRIFTED);
    expect(
      rows.map(({ files, name, state }) => [name, state, files.length]),
    ).toEqual([
      ["review", "in_sync", 1],
      ["lint", "edited", 2],
      ["deploy", "missing", 1],
    ]);
    expect(rows[1]?.files.map(({ path }) => path)).toEqual([
      "SKILL.md",
      "scripts/check.sh",
    ]);
  });

  it("hold no files for a skill the pin does not hold", () => {
    const rows = skillRows({
      ...DRIFTED,
      skills: [{ localDigest: digest("f"), name: "mine", state: "added" }],
    });
    expect(rows).toEqual([
      { files: [], localDigest: digest("f"), name: "mine", state: "added" },
    ]);
  });

  it("show no row before anything is pinned", () => {
    expect(skillRows(UNPINNED)).toEqual([]);
  });

  it("name as drift every state but in sync: edited, added and missing", () => {
    const states = skillRows({
      ...DRIFTED,
      skills: [
        { name: "a", state: "in_sync" },
        { name: "b", state: "edited" },
        { name: "c", state: "added" },
        { name: "d", state: "missing" },
      ],
    });
    expect(drifted(states).map(({ name }) => name)).toEqual(["b", "c", "d"]);
  });
});

describe("the words of a state", () => {
  it("say plainly how this Node's folder differs from the pin", () => {
    expect(STATE_TEXT.edited).toEqual({
      detail: "This Node's folder differs from the pin.",
      label: "Edited here",
    });
    expect(STATE_TEXT.added.label).toBe("Added here");
    expect(STATE_TEXT.missing.detail).toMatch(/pin holds this skill/u);
    expect(STATE_TEXT.in_sync.label).toBe("In sync");
  });
});

const standing = (shown: Parameters<typeof standingText>[0]) =>
  standingText(shown, skillRows(shown));

describe("how a Workspace stands", () => {
  it("says no set is pinned, with or without skills in this Node's folder", () => {
    expect(standing(UNPINNED)).toBe(
      "No skills set is pinned for this Workspace yet.",
    );
    expect(
      standing({
        ...UNPINNED,
        skills: [{ localDigest: digest("f"), name: "mine", state: "added" }],
      }),
    ).toBe(
      "No skills set is pinned for this Workspace yet. This Node's folder holds 1 skill.",
    );
  });

  it("counts the skills that differ from the pin", () => {
    expect(standing(DRIFTED)).toBe("Differs from the pin: 2 of 3 skills.");
  });

  it("says every skill matches when none differs, and when the set is empty", () => {
    expect(
      standing({
        ...DRIFTED,
        skills: [
          { name: "review", pinnedDigest: digest("1"), state: "in_sync" },
        ],
        state: "in_sync",
      }),
    ).toBe("Every skill matches the pin.");
    expect(
      standing({ ...DRIFTED, pin: { ...PIN, skills: [] }, skills: [] }),
    ).toBe("The pinned set holds no skills.");
  });
});

describe("the short forms", () => {
  it("keep the algorithm and 12 characters of a digest, and 12 of a commit", () => {
    expect(shortDigest(digest("a"))).toBe("sha256:aaaaaaaaaaaa");
    expect(shortCommit(COMMIT)).toBe("cccccccccccc");
  });
});

describe("a Workspace key", () => {
  it.each(["team", "a", "my-team-2", "0abc"])("accepts %j", (key) => {
    expect(isWorkspaceKey(key)).toBe(true);
  });

  it.each(["", "Team", "-team", "my team", "../team", "a".repeat(64)])(
    "refuses %j, by the protocol's own rule",
    (key) => {
      expect(isWorkspaceKey(key)).toBe(false);
    },
  );
});

describe("why a local edit blocks a rollback", () => {
  it("says what the earlier set holds against the edit", () => {
    expect(
      conflictText({
        incomingDigest: digest("4"),
        localDigest: digest("e"),
        name: "lint",
        reason: "edited",
      }),
    ).toBe("Edited here. The earlier set holds a different version.");
    expect(
      conflictText({
        incomingDigest: digest("5"),
        name: "deploy",
        reason: "missing",
      }),
    ).toBe("Missing here. The earlier set holds it.");
  });

  it("says the rollback would remove a skill the earlier set does not hold", () => {
    expect(
      conflictText({ localDigest: digest("f"), name: "mine", reason: "added" }),
    ).toBe(
      "Added here. The earlier set does not hold it, so the rollback would remove it.",
    );
  });
});
