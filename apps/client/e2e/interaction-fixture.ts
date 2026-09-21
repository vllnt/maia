import { fileURLToPath } from "node:url";

import type { Page } from "@playwright/test";
import { Effect } from "effect";

import { installPresentationFixture } from "./presentation-fixture";

export type InteractionFixtureMode =
  | "denied"
  | "deny-respond"
  | "drop"
  | "expired-respond"
  | "normal"
  | "stale-respond";

/** Synthetic native boundary; it does not qualify Rust or Node. */
export const installInteractionFixture = (
  page: Page,
  mode: InteractionFixtureMode = "normal",
) =>
  Effect.gen(function* () {
    yield* installPresentationFixture(page);
    yield* Effect.tryPromise({
      catch: (error) => error,
      try: () =>
        page.addInitScript((value) => {
          Reflect.set(globalThis, "__INTERACTION_MODE__", value);
        }, mode),
    });
    yield* Effect.tryPromise({
      catch: (error) => error,
      try: () =>
        page.addInitScript({
          path: fileURLToPath(
            new URL("interaction-browser.fixture.js", import.meta.url),
          ),
        }),
    });
  });
