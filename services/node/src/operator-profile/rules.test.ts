import type { ProjectPageActor } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import type { OperatorProfilePage } from "../project-page/index.js";

import { isHonored, profileLayerOf } from "./rules.js";

type StoredBlock = OperatorProfilePage["blocks"][number];

const PERSON: ProjectPageActor = {
  principal: { id: "actor_local_user", kind: "person" },
};
/** A Session acts for the operator, so its Session id alone tells it apart. */
const SESSION: ProjectPageActor = { ...PERSON, sessionId: "session_01" };
const BOT: ProjectPageActor = { principal: { id: "bot_01", kind: "bot" } };
const NODE: ProjectPageActor = { principal: { id: "node", kind: "node" } };
const COLUMNS = ["id", "slot", "value", "rule", "mode", "pin", "state"];

/** A rules table of id, slot, value, rule, mode, pin and state rows; a person keeps and wrote it unless told. */
const rulesBlock = (
  rows: readonly (readonly string[])[],
  options: {
    readonly id?: string;
    readonly keeper?: string;
    readonly writer?: ProjectPageActor;
  } = {},
): StoredBlock => ({
  block: {
    body: {
      columns: COLUMNS.map((key) => ({ key, label: key, type: "text" })),
      rows: rows.map((row) => COLUMNS.map((_, at) => row[at] ?? "")),
    },
    id: options.id ?? "blk_profile_rules",
    keeper: options.keeper ?? "person:actor_local_user",
    purpose: "Rules.",
    revision: "1",
    type: "table",
  },
  writer: options.writer ?? PERSON,
});

const settingsBlock = (
  items: readonly { readonly key: string; readonly value: string }[],
  writer: ProjectPageActor = PERSON,
): StoredBlock => ({
  block: {
    body: { items },
    id: "blk_profile_settings",
    keeper: "person:actor_local_user",
    purpose: "Settings.",
    revision: "1",
    type: "kv",
  },
  writer,
});

const pageOf = (blocks: readonly StoredBlock[]): OperatorProfilePage => ({
  archived: false,
  blocks,
  projectId: "project_01",
});

describe("an Operator Profile rule counts only when a person wrote it", () => {
  it("honors a person-kept block a person wrote and nothing a Session, bot or the Node wrote", () => {
    expect(isHonored(rulesBlock([]))).toBe(true);
    [SESSION, BOT, NODE].forEach((writer) => {
      expect(isHonored(rulesBlock([], { writer }))).toBe(false);
    });
    expect(
      isHonored(rulesBlock([], { writer: { ...PERSON, agent: "agent_01" } })),
    ).toBe(false);
    expect(isHonored(rulesBlock([], { keeper: "session:session_01" }))).toBe(
      false,
    );
  });

  it("drops a Session-written block that spoofs a person keeper and counts it", () => {
    const row = ["r-merge", "workflow.git.merge", "squash", "Squash merge."];
    const layer = profileLayerOf(
      pageOf([rulesBlock([row], { writer: SESSION })]),
      "project",
    );
    expect(layer.rules).toEqual([]);
    expect(layer.skipped).toBe(1);
  });

  it("parses a well-formed row with defaults", () => {
    const layer = profileLayerOf(
      pageOf([
        rulesBlock([
          ["r-merge", "workflow.git.merge", "squash", "Squash merge PRs."],
        ]),
      ]),
      "project",
    );
    expect(layer).toEqual({
      inherit: "full",
      rules: [
        {
          id: "r-merge",
          mode: "prefer",
          pin: false,
          rule: "Squash merge PRs.",
          slot: "workflow.git.merge",
          state: "active",
          value: "squash",
        },
      ],
      scope: "project",
      skipped: 0,
    });
  });

  it("skips and counts a bad id, slot, value, multi-line or control-only rule, or unknown state", () => {
    const layer = profileLayerOf(
      pageOf([
        rulesBlock([
          ["R-UPPER", "workflow.git", "", "Bad id."],
          ["r-slot", "secrets.all", "", "Bad slot."],
          ["r-value", "style.tone", "Not Canonical", "Bad value."],
          ["r-lines", "style.tone", "", "One\nTwo"],
          ["r-state", "style.tone", "", "Bad state.", "", "", "maybe"],
          ["r-bell", "style.tone", "", "\u0007\u0007"],
          ["r-ok", "style.tone", "terse", "Be terse."],
        ]),
      ]),
      "project",
    );
    expect(layer.rules.map(({ id }) => id)).toEqual(["r-ok"]);
    expect(layer.skipped).toBe(6);
  });

  it("drops every row of a duplicated id instead of letting one overwrite the other", () => {
    const layer = profileLayerOf(
      pageOf([
        rulesBlock([["r-dup", "style.tone", "terse", "Be terse."]]),
        rulesBlock([["r-dup", "style.tone", "verbose", "Be verbose."]], {
          id: "blk_profile_rules_2",
        }),
      ]),
      "project",
    );
    expect(layer.rules).toEqual([]);
    expect(layer.skipped).toBe(2);
  });

  it("reads only allow-listed rules blocks, in fixed order whatever the Page order", () => {
    const layer = profileLayerOf(
      pageOf([
        rulesBlock([["r-b", "style.b", "", "B."]], {
          id: "blk_profile_rules_8",
        }),
        rulesBlock([["r-x", "style.x", "", "X."]], {
          id: "blk_profile_rules_9",
        }),
        rulesBlock([["r-a", "style.a", "", "A."]]),
        rulesBlock([["r-y", "style.y", "", "Y."]], {
          id: "blk_profile_rules_extra",
        }),
      ]),
      "project",
    );
    expect(layer.rules.map(({ id }) => id)).toEqual(["r-a", "r-b"]);
  });

  it("refuses and counts mode=lock outside a Workspace policy slot", () => {
    const rows = [
      ["r-lock", "policy.secrets", "", "Never print secrets.", "lock"],
      ["r-style", "style.tone", "", "Terse.", "lock"],
    ];
    const project = profileLayerOf(pageOf([rulesBlock(rows)]), "project");
    expect(project.rules).toEqual([]);
    expect(project.skipped).toBe(2);
    const workspace = profileLayerOf(pageOf([rulesBlock(rows)]), "workspace");
    expect(workspace.rules.map(({ id }) => id)).toEqual(["r-lock"]);
    expect(workspace.skipped).toBe(1);
  });

  it("fails an unknown or non-person inherit setting closed to none", () => {
    const inherit = (value: string, writer?: ProjectPageActor) =>
      profileLayerOf(
        pageOf([settingsBlock([{ key: "inherit", value }], writer)]),
        "project",
      ).inherit;
    expect(inherit("scoped-exclude")).toBe("scoped-exclude");
    expect(inherit("everything")).toBe("none");
    expect(inherit("full", SESSION)).toBe("none");
    expect(profileLayerOf(pageOf([]), "project").inherit).toBe("full");
  });
});
