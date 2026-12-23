import { describe, expect, it } from "vitest";

import { choose } from "./choice";
import { startsOf } from "./fan-out";
import { pickerSections } from "./sections";
import { NEW_CHOICE, OFFER, sectionsOf } from "./testing/offers-fixture";

describe("fan-out", () => {
  const fanned = choose(NEW_CHOICE, OFFER, {
    kind: "fanOut",
    value: "gateway",
  });

  it("offers the other executors of a new Session where worktrees are offered", () => {
    const section = sectionsOf(NEW_CHOICE).find(({ id }) => id === "fanOut");
    expect(section?.items.map(({ value }) => value)).toEqual([
      "exec-two",
      "gateway",
    ]);
    expect(section?.items[0]).toMatchObject({ disabled: true });
    expect(
      pickerSections({
        choice: NEW_CHOICE,
        options: { ...OFFER, worktrees: false },
        phase: "new",
      }).some(({ id }) => id === "fanOut"),
    ).toBe(false);
  });

  it("puts every Session in a worktree, and leaves it with the executor or this checkout", () => {
    expect(
      choose({ ...NEW_CHOICE, permission: "plan" }, OFFER, {
        kind: "fanOut",
        value: "gateway",
      }),
    ).toMatchObject({ checkout: "worktree", fanOut: ["gateway"] });
    expect(fanned.permission).toBeUndefined();
    expect(
      choose(fanned, OFFER, { kind: "fanOut", value: "gateway" }).fanOut,
    ).toBeUndefined();
    expect(
      choose(fanned, OFFER, { kind: "executor", value: "gateway" }).fanOut,
    ).toBeUndefined();
    expect(
      choose(fanned, OFFER, { kind: "checkout", value: "local" }).fanOut,
    ).toBeUndefined();
  });

  it("starts one Session per executor, each with what that executor offers", () => {
    expect(
      startsOf(
        { ...fanned, branch: "maia/fix", fanOut: ["gateway", "exec-two"] },
        OFFER,
      ),
    ).toEqual([
      {
        connectionId: "conn-one",
        effort: "medium",
        executor: "exec-one",
        model: "model-a",
        worktree: { baseRef: "HEAD", branch: "maia/fix" },
      },
      {
        connectionId: "conn-gateway",
        model: "gw-model",
        worktree: { baseRef: "HEAD", branch: "maia/fix-gateway" },
      },
    ]);
    expect(startsOf(NEW_CHOICE, OFFER)).toHaveLength(1);
  });
});
