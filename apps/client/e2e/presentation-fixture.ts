import { fileURLToPath } from "node:url";

import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "@maiaos/sdk";
import type { Page } from "@playwright/test";
import { Effect } from "effect";

export type PresentationFixture = (
  method: string,
  parameters: Readonly<Record<string, unknown>>,
  resources: {
    readonly items: readonly unknown[];
    readonly projects?: readonly unknown[];
  },
) => unknown;
/** Inert contract projection; never part of the exported product. */
export const installPresentationFixture = (page: Page) =>
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      catch: (error) => error,
      try: () =>
        page.addInitScript(
          (catalog) => {
            Reflect.set(globalThis, "__PRESENTATION_CATALOG__", catalog);
          },
          {
            catalogDigest: PRESENTATION_CATALOG_DIGEST,
            catalogVersion: PRESENTATION_CATALOG_VERSION,
          },
        ),
    });
    yield* Effect.tryPromise({
      catch: (error) => error,
      try: () =>
        page.addInitScript({
          path: fileURLToPath(
            new URL("presentation-browser.fixture.js", import.meta.url),
          ),
        }),
    });
  });
