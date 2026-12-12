import { describe, expect, it } from "vitest";

import {
  claimsOf,
  PROTOCOL_SLOTS,
  SHELL_SLOT_PLACEMENTS,
  slotProblemsOf,
} from "./placements";

const protocol = ["navigation.page", "composer.chip"];
const placements = {
  ["composer.chip"]: "many",
  ["navigation.page"]: "single",
} as const;
const agreeing = {
  claims: [
    { feature: "screen", slot: "navigation.page" },
    { feature: "goal", slot: "composer.chip" },
    { feature: "branch", slot: "composer.chip" },
  ],
  placements,
  protocol,
  rendered: ["navigation.page", "composer.chip"],
};

describe("slotProblemsOf", () => {
  it("finds none when the shell's slots agree with the protocol's list", () => {
    expect(slotProblemsOf(agreeing)).toEqual([]);
  });

  it("names a protocol slot the shell does not place", () => {
    expect(
      slotProblemsOf({
        ...agreeing,
        protocol: [...protocol, "home.widget"],
      }),
    ).toEqual(["home.widget has no shell placement."]);
  });

  it("names a slot id the protocol does not list, once, wherever the shell uses it", () => {
    expect(
      slotProblemsOf({
        ...agreeing,
        claims: [...agreeing.claims, { feature: "x", slot: "chrome.header" }],
        placements: { ...placements, ["chrome.header"]: "single" },
        rendered: [...agreeing.rendered, "chrome.header", "chrome.footer"],
      }),
    ).toEqual([
      "chrome.header is not a protocol slot.",
      "chrome.footer is not a protocol slot.",
    ]);
  });

  it("names a single-occupancy slot two features claim", () => {
    expect(
      slotProblemsOf({
        ...agreeing,
        claims: [
          ...agreeing.claims,
          { feature: "other", slot: "navigation.page" },
        ],
      }),
    ).toEqual([
      "navigation.page holds one feature, and screen, other claim it.",
    ]);
  });

  it("names a claimed slot the shell renders nowhere", () => {
    expect(
      slotProblemsOf({ ...agreeing, rendered: ["navigation.page"] }),
    ).toEqual(["composer.chip is claimed, and the shell renders it nowhere."]);
  });
});

describe("claimsOf", () => {
  it("lists each feature with its slot, in the registry's order", () => {
    expect(
      claimsOf({
        ["composer.chip"]: [{ feature: "goal" }, { feature: "branch" }],
        ["navigation.page"]: [{ feature: "screen" }],
        ["panel.task"]: undefined,
      }),
    ).toEqual([
      { feature: "goal", slot: "composer.chip" },
      { feature: "branch", slot: "composer.chip" },
      { feature: "screen", slot: "navigation.page" },
    ]);
  });
});

describe("SHELL_SLOT_PLACEMENTS", () => {
  it("places exactly the protocol's slots", () => {
    expect(Object.keys(SHELL_SLOT_PLACEMENTS).toSorted()).toEqual(
      PROTOCOL_SLOTS.toSorted(),
    );
  });
});
