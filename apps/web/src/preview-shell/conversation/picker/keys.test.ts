import { describe, expect, it } from "vitest";

import { FAVORITES_TAB, harnessesOf, modelsOf, visibleModels } from "./columns";
import { modelDigits, modelKeyOf, nextIndex, plainKey } from "./keys";
import { favoriteId } from "./remember";
import {
  choose,
  effortSection,
  pickerSections,
  sessionCreateFieldsOf,
} from "./rules";

const enabled = [true, false, true, true];
const digits = modelDigits(enabled);
const press = {
  altKey: false,
  ctrlKey: false,
  getModifierState: () => false,
  metaKey: false,
  nativeEvent: { isComposing: false, keyCode: 0 },
  shiftKey: false,
};

describe("picker keys", () => {
  it("assigns digits to enabled visible models and keeps digits typed in search", () => {
    expect(digits).toEqual(["1", undefined, "2", "3"]);
    expect(
      modelKeyOf("2", { active: 0, digits, enabled, inSearch: false }),
    ).toEqual({
      index: 2,
      kind: "pick",
    });
    expect(
      modelKeyOf("2", { active: 0, digits, enabled, inSearch: true }),
    ).toBeUndefined();
    expect(
      modelKeyOf("9", { active: 0, digits, enabled, inSearch: false }),
    ).toBeUndefined();
    expect(
      modelDigits(Array.from({ length: 10 }, () => true)).at(-1),
    ).toBeUndefined();
  });

  it("leaves modifiers and composition alone", () => {
    expect(plainKey(press)).toBe(true);
    expect(plainKey({ ...press, ctrlKey: true })).toBe(false);
    expect(
      plainKey({ ...press, getModifierState: (key) => key === "AltGraph" }),
    ).toBe(false);
    expect(
      plainKey({ ...press, nativeEvent: { isComposing: true, keyCode: 0 } }),
    ).toBe(false);
    expect(
      plainKey({ ...press, nativeEvent: { isComposing: false, keyCode: 229 } }),
    ).toBe(false);
  });

  it("wraps around disabled rows, supports Enter from search, and stars from the focused list", () => {
    expect(nextIndex(enabled, 0, -1)).toBe(3);
    expect(nextIndex(enabled, 3, 1)).toBe(0);
    expect(
      modelKeyOf("ArrowDown", { active: 0, digits, enabled, inSearch: true }),
    ).toEqual({
      index: 2,
      kind: "move",
    });
    expect(
      modelKeyOf("Enter", { active: 2, digits, enabled, inSearch: true }),
    ).toEqual({
      index: 2,
      kind: "pick",
    });
    expect(
      modelKeyOf("Enter", { active: 1, digits, enabled, inSearch: true }),
    ).toBeUndefined();
    expect(
      modelKeyOf("f", { active: 2, digits, enabled, inSearch: false }),
    ).toEqual({
      index: 2,
      kind: "favorite",
    });
  });
});

const offer = {
  executors: [
    {
      efforts: ["low"],
      glyph: "alpha" as const,
      id: "one",
      label: "One",
      models: ["shared"],
    },
    {
      connectionId: "first-account",
      efforts: ["low", "high"],
      glyph: "beta" as const,
      id: "two",
      label: "Beta harness",
      modelAccounts: new Map([["shared", "second-account"]]),
      modelFacts: new Map([["shared", { efforts: [], name: "Shared 2" }]]),
      models: ["shared", "a", "b", "c", "d", "e", "f", "g"],
    },
  ],
};
const input = {
  choice: { executor: "one", model: "shared" },
  options: offer,
  phase: "started" as const,
};
const sections = pickerSections(input);
const all = modelsOf(input, harnessesOf(sections, true), {
  canSwitch: true,
  sections,
});

describe("picker offers", () => {
  it("keeps full offered identities for cross-harness switch matches", () => {
    const found = visibleModels(all, {
      expanded: false,
      favorites: new Set(),
      query: "beta shared 2",
      tab: "one",
    }).rows;
    expect(found).toHaveLength(1);
    expect(found[0]?.switches).toBe(true);
    expect(found[0]?.target).toEqual({
      connectionId: "second-account",
      executor: "two",
      model: "shared",
    });
    expect(found[0]?.id).not.toBe(all[0]?.id);
  });

  it("shows the first six and keeps favorites only when the exact offer remains", () => {
    const favorites = new Set([
      favoriteId({
        connectionId: "first-account",
        executor: "two",
        model: "g",
      }),
      favoriteId({
        connectionId: "replaced-account",
        executor: "two",
        model: "shared",
      }),
    ]);
    const folded = visibleModels(all, {
      expanded: false,
      favorites: favorites,
      query: "",
      tab: "two",
    });
    expect(folded.rows.map(({ target }) => target.model)).toEqual([
      "shared",
      "a",
      "b",
      "c",
      "d",
      "e",
      "g",
    ]);
    expect(folded.hidden).toBe(1);
    expect(
      visibleModels(all, {
        expanded: false,
        favorites: favorites,
        query: "",
        tab: FAVORITES_TAB,
      }).rows.map(({ target }) => target.model),
    ).toEqual(["g"]);
    expect(
      visibleModels(all, {
        expanded: true,
        favorites: favorites,
        query: "",
        tab: "two",
      }).rows,
    ).toHaveLength(8);
  });

  it("uses the picked model's account and leaves an explicit empty effort list empty", () => {
    const choice = choose(input.choice, offer, {
      executor: "two",
      kind: "model",
      value: "shared",
    });
    expect(sessionCreateFieldsOf(choice, offer)).toMatchObject({
      connectionId: "second-account",
      executor: "two",
      model: "shared",
    });
    expect(
      effortSection(offer.executors[1], choice, {
        changeable: true,
        phase: "started",
      }),
    ).toBeUndefined();
  });
});
