import { Effect } from "effect";
import { KeyValueStore } from "effect/persistence";
import { describe, expect, it } from "vitest";

import { readKey } from "../../../../browser-store";

import type { PickerOffer } from "./offer";
import {
  decodeChoice,
  encodeChoice,
  favoriteId,
  FAVORITES_KEY,
  favoritesOf,
  rememberFavorites,
} from "./remember";

const OFFER: PickerOffer = {
  executors: [
    {
      efforts: ["low", "medium"],
      glyph: "alpha",
      id: "exec-one",
      label: "Executor One",
      models: ["model-a"],
      permissions: ["plan"],
    },
    {
      efforts: [],
      glyph: "beta",
      id: "exec-two",
      label: "Executor Two",
      models: [],
      unavailable: "Signed out",
    },
  ],
  worktrees: true,
};

describe("the remembered choice", () => {
  it("round-trips the protocol values, but never a host permission mode", () => {
    const choice = {
      effort: "low",
      executor: "exec-one",
      model: "model-a",
    };
    expect(
      decodeChoice(encodeChoice({ ...choice, permission: "plan" }), OFFER),
    ).toEqual(choice);
  });

  it("drops a permission mode stored before host consent covered one Session only", () => {
    const stored = JSON.stringify({ executor: "exec-one", permission: "plan" });
    expect(decodeChoice(stored, OFFER)).toEqual({ executor: "exec-one" });
    expect(decodeChoice(stored, OFFER)?.permission).toBeUndefined();
  });

  it("keeps a worktree's base but never its branch, which the Node refuses twice", () => {
    const stored = encodeChoice({
      baseRef: "main",
      branch: "maia/fix-login",
      checkout: "worktree",
      executor: "exec-one",
    });
    expect(decodeChoice(stored, OFFER)).toEqual({
      baseRef: "main",
      checkout: "worktree",
      executor: "exec-one",
    });
    expect(decodeChoice(stored, { ...OFFER, worktrees: false })).toEqual({
      executor: "exec-one",
    });
  });

  it("drops values the executor no longer offers", () => {
    const stored = encodeChoice({
      effort: "ultra",
      executor: "exec-one",
      machine: "gone",
      model: "model-z",
    });
    expect(decodeChoice(stored, OFFER)).toEqual({ executor: "exec-one" });
  });

  it("gives none for an executor that cannot start now, or unreadable text", () => {
    expect(
      decodeChoice(encodeChoice({ executor: "exec-two" }), OFFER),
    ).toBeUndefined();
    expect(
      decodeChoice(encodeChoice({ executor: "gone" }), OFFER),
    ).toBeUndefined();
    expect(decodeChoice("{", OFFER)).toBeUndefined();
    expect(decodeChoice(undefined, OFFER)).toBeUndefined();
  });
});

describe("model favorites", () => {
  it("round-trips distinct bounded identities through the store", () => {
    const models = Array.from({ length: 50 }, (_, index) => ({
      connectionId: "account-a",
      executor: "exec-one",
      model: `model-${String(index)}`,
    }));
    const last = models.at(-1);
    if (last === undefined) throw new Error("Missing fixture model");
    const otherAccount = { ...last, connectionId: "account-b" };
    const saved = Effect.runSync(
      rememberFavorites(
        new Map(
          [...models, last, otherAccount].map((model) => [
            favoriteId(model),
            model,
          ]),
        ),
      ).pipe(
        Effect.andThen(readKey(FAVORITES_KEY)),
        Effect.provide(KeyValueStore.layerMemory),
      ),
    );
    const favorites = favoritesOf(saved);
    expect(favorites.size).toBe(48);
    expect(favorites.has(favoriteId(last))).toBe(true);
    expect(favorites.has(favoriteId(otherAccount))).toBe(true);
    expect(favorites.has(favoriteId({ ...last, model: "model-0" }))).toBe(
      false,
    );
  });

  it("rejects unsupported versions, malformed rows and unbounded values", () => {
    expect(favoritesOf('{"version":2,"models":[]}')).toEqual(new Map());
    expect(
      favoritesOf('{"version":1,"models":[{"executor":"exec-one"}]}'),
    ).toEqual(new Map());
    const row = { executor: "exec-one", model: "model" };
    expect(
      favoritesOf(
        JSON.stringify({
          models: Array.from({ length: 49 }, () => row),
          version: 1,
        }),
      ),
    ).toEqual(new Map());
  });
});
