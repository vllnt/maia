import { EXECUTOR_IDS } from "@maiaos/protocol/executor";
import type { SkillsSyncShowResult } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { MISSING } from "../../preview-shell/skills";

import {
  BUNDLE_CAP_BYTES,
  bytesOf,
  type DetectedCLIs,
  executorColumnsOf,
  type InstalledCLIs,
  instructionStackOf,
  isSetKey,
  pinBadgeOf,
  pinViewOf,
  resolveSkills,
  setKeyOf,
  STATUS_BADGE,
  syncMatrixOf,
  textLayer,
} from "./view";

const digest = (fill: string) => `sha256:${fill.repeat(64)}`;

const show = (
  overrides: Partial<SkillsSyncShowResult> = {},
): SkillsSyncShowResult => ({
  method: "skills.sync.show",
  pin: {
    digest: digest("a"),
    previousDigest: digest("b"),
    skills: [],
    source: { commit: "c".repeat(40) },
  },
  revision: "3",
  skills: [
    {
      localDigest: digest("1"),
      name: "deploy",
      pinnedDigest: digest("2"),
      state: "edited",
    },
    {
      localDigest: digest("3"),
      name: "review",
      pinnedDigest: digest("3"),
      state: "in_sync",
    },
    { name: "lint-fix", pinnedDigest: digest("4"), state: "missing" },
    { localDigest: digest("5"), name: "scratch", state: "added" },
  ],
  state: "drift",
  tampered: false,
  workspace: "team",
  ...overrides,
});

describe("resolveSkills", () => {
  it("lets the most specific level win and marks a clash with different content shadowed", () => {
    const rows = resolveSkills([
      { digest: digest("1"), level: "user", name: "review", status: "current" },
      {
        digest: digest("2"),
        level: "project",
        name: "review",
        status: "current",
      },
      {
        digest: digest("3"),
        level: "workspace",
        name: "review",
        status: "current",
      },
    ]);
    expect(rows).toEqual([
      {
        digest: digest("2"),
        level: "project",
        name: "review",
        shadows: ["workspace", "user"],
        status: "shadowed",
      },
    ]);
  });

  it("keeps the same content at two levels as one Skill, not a clash", () => {
    const [row] = resolveSkills([
      { digest: digest("1"), level: "user", name: "deploy", status: "current" },
      {
        digest: digest("1"),
        level: "agent",
        name: "deploy",
        status: "modified",
      },
    ]);
    expect(row).toMatchObject({
      level: "agent",
      shadows: [],
      status: "modified",
    });
  });

  it("lists every name once, in name order, whatever the input order", () => {
    const rows = resolveSkills([
      { level: "workspace", name: "zeta", status: "current" },
      { level: "user", name: "alpha", status: "missing" },
    ]);
    expect(rows.map(({ name }) => name)).toEqual(["alpha", "zeta"]);
    expect(rows[0]).not.toHaveProperty("digest");
  });
});

describe("pinViewOf: the Node's sync state as the screen shows it", () => {
  it("maps each local state to the list's word", () => {
    const pin = pinViewOf(show());
    expect(pin.rows.map(({ name, status }) => [name, status])).toEqual([
      ["deploy", "modified"],
      ["lint-fix", "missing"],
      ["review", "current"],
      ["scratch", "added"],
    ]);
  });

  it("keeps the pin's digests and commit, and the digest a rollback restores", () => {
    expect(pinViewOf(show())).toMatchObject({
      commit: "c".repeat(40),
      digest: digest("a"),
      kind: "pinned",
      previousDigest: digest("b"),
      state: "drift",
      tampered: false,
    });
  });

  it("offers no rollback target before a second apply", () => {
    const pin = pinViewOf(
      show({
        pin: {
          digest: digest("a"),
          skills: [],
          source: { commit: "c".repeat(40) },
        },
      }),
    );
    expect(pin).not.toHaveProperty("previousDigest");
  });

  it("reads a Node with no pin as unpinned, keeping the Skills it found", () => {
    const { pin: _pin, ...rest } = show({ state: "unpinned" });
    const view = pinViewOf(rest);
    expect(view.kind).toBe("unpinned");
    expect(view.rows).toHaveLength(4);
  });

  it("shadows a Workspace Skill that another level holds with other content", () => {
    const view = pinViewOf(show(), [
      { digest: digest("9"), level: "user", name: "review", status: "current" },
    ]);
    expect(view.rows.find(({ name }) => name === "review")).toMatchObject({
      level: "workspace",
      shadows: ["user"],
      status: "shadowed",
    });
  });

  it("puts tampering before drift, since the Node refuses to build on that pin", () => {
    expect(pinBadgeOf(pinViewOf(show({ tampered: true })))).toEqual({
      text: "tampered",
      tone: "failed",
    });
    expect(pinBadgeOf(pinViewOf(show()))).toEqual({
      text: "drift",
      tone: "needs-you",
    });
    expect(pinBadgeOf(pinViewOf(show({ state: "in_sync" })))).toEqual({
      text: "in sync",
      tone: "done",
    });
    expect(pinBadgeOf({ kind: "unpinned", rows: [] }).tone).toBe("muted");
  });
});

describe("syncMatrixOf", () => {
  it("gives the set's state per Skill and marks every CLI cell not read yet", () => {
    const matrix = syncMatrixOf({
      columns: [{ id: EXECUTOR_IDS.claudeCode, label: "Claude Code" }],
      machine: "default",
      rows: pinViewOf(show()).rows,
    });
    expect(matrix.rows[0]).toEqual({
      cells: [{ kind: "unknown" }],
      name: "deploy",
      set: STATUS_BADGE.modified,
    });
  });
});

const detected: DetectedCLIs = {
  executors: [
    { binary: { found: true }, executor: EXECUTOR_IDS.claudeCode },
    { binary: { found: false }, executor: EXECUTOR_IDS.codex },
  ],
};
const installed: InstalledCLIs = {
  items: [
    { displayName: "Codex", harnessId: "codex", status: "detected" },
    { displayName: "Pi", harnessId: EXECUTOR_IDS.pi, status: "detected" },
    { displayName: "Other", harnessId: "other", status: "not_detected" },
  ],
};

describe("executorColumnsOf", () => {
  it("lists the found CLIs once each, vendor executors first", () => {
    expect(executorColumnsOf(detected, installed)).toEqual([
      { id: EXECUTOR_IDS.claudeCode, label: "Claude Code" },
      { id: EXECUTOR_IDS.codex, label: "Codex CLI" },
      { id: EXECUTOR_IDS.pi, label: "Pi" },
    ]);
  });

  it("keeps the columns one read gave when the other is missing", () => {
    expect(executorColumnsOf(undefined, installed)).toHaveLength(2);
    expect(executorColumnsOf(detected)).toHaveLength(1);
    expect(executorColumnsOf()).toEqual([]);
  });
});

const text = (body: string) => ({
  digest: digest("d"),
  revision: "2",
  text: body,
});

describe("instructionStackOf: precedence and size", () => {
  it("orders the levels broad to specific, whatever the input order", () => {
    const stack = instructionStackOf([
      textLayer("agent", text("Agent")),
      {
        level: "user",
        state: { kind: "missing", missing: MISSING.userInstructions },
      },
      textLayer("project", text("")),
      {
        level: "workspace",
        state: { kind: "missing", missing: MISSING.workspaceInstructions },
      },
    ]);
    expect(stack.layers.map(({ level }) => level)).toEqual([
      "user",
      "workspace",
      "project",
      "agent",
    ]);
    expect(stack.layers[2]?.state.kind).toBe("empty");
    expect(stack.totalBytes).toBe(5);
    expect(stack.over).toBe(false);
    expect(stack).not.toHaveProperty("largest");
  });

  it("counts UTF-8 bytes and names the largest level once over the cap", () => {
    expect(bytesOf("é")).toBe(2);
    const stack = instructionStackOf([
      textLayer("agent", text("a".repeat(BUNDLE_CAP_BYTES))),
      textLayer("project", text("b")),
    ]);
    expect(stack).toMatchObject({ largest: "agent", over: true });
    expect(stack.totalBytes).toBe(BUNDLE_CAP_BYTES + 1);
  });
});

describe("setKeyOf", () => {
  it("guesses a key the Node takes from a Workspace name", () => {
    expect(setKeyOf("Acme Platform")).toBe("acme-platform");
    expect(setKeyOf("  Équipe — Web  ")).toBe("equipe-web");
    expect(isSetKey(setKeyOf("x".repeat(80)))).toBe(true);
    expect(isSetKey("")).toBe(false);
    expect(isSetKey("Team")).toBe(false);
  });
});
