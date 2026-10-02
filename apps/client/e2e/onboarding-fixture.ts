import { fileURLToPath } from "node:url";

import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "@maiaos/client-core/presentation";
import type { Page } from "@playwright/test";
import { Effect } from "effect";

import { type CockpitFixture, installCockpitFixture } from "./cockpit-fixture";

const browser = <T>(run: () => Promise<T>) =>
  Effect.tryPromise({ catch: (error) => error, try: run });

/** A first-run Node: no Workspace, Project or Session. */
const EMPTY_NODE: CockpitFixture = {
  connections: 0,
  failEvery: 3,
  maxConcurrent: 2,
  projectsPerWorkspace: 0,
  sessionsPerProject: 0,
  turnsPerSession: 0,
  workspaces: 0,
};

/**
 * The cockpit fixture over an empty Node plus the onboarding handlers. Like
 * the bridge, it refuses any unexposed method and holds consequential ones
 * for an emulated native sheet.
 */
export const installOnboardingFixture = (page: Page) =>
  Effect.gen(function* () {
    yield* browser(() =>
      page.addInitScript(
        (config) => {
          Reflect.set(globalThis, "__ONBOARDING_FIXTURE__", config);
        },
        {
          catalogDigest: PRESENTATION_CATALOG_DIGEST,
          catalogVersion: PRESENTATION_CATALOG_VERSION,
        },
      ),
    );
    yield* browser(() =>
      page.addInitScript({
        path: fileURLToPath(
          new URL("onboarding-browser.fixture.js", import.meta.url),
        ),
      }),
    );
    yield* installCockpitFixture(page, EMPTY_NODE);
  });

/** Methods the emulated native sheet held, in order. */
export const sheets = (page: Page) =>
  browser(() =>
    page.evaluate(
      () =>
        (Reflect.get(globalThis, "__COCKPIT__") as { sheets: string[] }).sheets,
    ),
  );

/** The next emulated native sheet answers with a decline. */
export const declineNextSheet = (page: Page) =>
  browser(() =>
    page.evaluate(() => {
      Reflect.set(
        Reflect.get(globalThis, "__COCKPIT__") as object,
        "declineNextSheet",
        true,
      );
    }),
  );
