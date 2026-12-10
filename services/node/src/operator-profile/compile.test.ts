import { describe, expect, it } from "vitest";

import { compileProfile } from "./compile.js";
import type { ProfileLayer, ProfileRule, ProfileScope } from "./rules.js";

const rule = (
  id: string,
  slot: string,
  extra: Partial<ProfileRule> = {},
): ProfileRule => ({
  id,
  mode: "prefer",
  pin: false,
  rule: `Rule ${id}.`,
  slot,
  state: "active",
  ...extra,
});

const layer = (
  scope: ProfileScope,
  rules: readonly ProfileRule[],
  inherit: ProfileLayer["inherit"] = "full",
): ProfileLayer => ({ inherit, rules, scope, skipped: 0 });

const winnerIds = (layers: readonly ProfileLayer[]) =>
  compileProfile(layers).winners.map(({ id }) => id);

describe("the effective profile keeps one rule per slot (I-2)", () => {
  it("fails a slot closed when one layer holds two active rules on it", () => {
    const compiled = compileProfile([
      layer("project", [
        rule("r-a", "workflow.git.merge", { value: "squash" }),
        rule("r-b", "workflow.git.merge", { value: "rebase" }),
        rule("r-c", "style.tone"),
      ]),
    ]);
    expect(compiled.winners.map(({ id }) => id)).toEqual(["r-c"]);
    expect(compiled.conflicts).toEqual(["workflow.git.merge"]);
  });

  it("never falls back to a broader layer when the deciding layer conflicts", () => {
    expect(
      winnerIds([
        layer("workspace", [rule("r-ws", "workflow.git.merge")]),
        layer("project", [
          rule("r-a", "workflow.git.merge"),
          rule("r-b", "workflow.git.merge"),
        ]),
      ]),
    ).toEqual([]);
  });

  it("fails a policy slot closed when any layer conflicts on it", () => {
    expect(
      winnerIds([
        layer("person", [
          rule("r-p1", "policy.secrets"),
          rule("r-p2", "policy.secrets"),
        ]),
        layer("project", [rule("r-proj", "policy.secrets")]),
      ]),
    ).toEqual([]);
  });

  it("lets the most specific layer win, except a Workspace policy lock", () => {
    expect(
      winnerIds([
        layer("person", [rule("r-person", "workflow.git.merge")]),
        layer("workspace", [
          rule("r-ws", "workflow.git.merge"),
          rule("r-lock", "policy.secrets", { mode: "lock" }),
        ]),
        layer("project", [
          rule("r-proj", "workflow.git.merge"),
          rule("r-proj-secrets", "policy.secrets"),
        ]),
      ]),
    ).toEqual(["r-lock", "r-proj"]);
  });

  it("ignores paused and revoked rules, so they cause no conflict", () => {
    expect(
      winnerIds([
        layer("project", [
          rule("r-a", "style.tone"),
          rule("r-b", "style.tone", { state: "paused" }),
          rule("r-c", "style.tone", { state: "revoked" }),
        ]),
      ]),
    ).toEqual(["r-a"]);
  });

  it("keeps only broader policy rules under inherit=none", () => {
    expect(
      winnerIds([
        layer("workspace", [
          rule("r-ws-style", "style.tone"),
          rule("r-ws-policy", "policy.secrets"),
        ]),
        layer("project", [], "none"),
      ]),
    ).toEqual(["r-ws-policy"]);
  });

  it("orders winners: pinned, then policy, then specificity, then id", () => {
    expect(
      winnerIds([
        layer("workspace", [rule("r-a", "style.a"), rule("r-p", "policy.p")]),
        layer("project", [
          rule("r-z", "style.z"),
          rule("r-b", "style.b"),
          rule("r-pin", "review.pin", { pin: true }),
        ]),
      ]),
    ).toEqual(["r-pin", "r-p", "r-b", "r-z", "r-a"]);
  });
});
