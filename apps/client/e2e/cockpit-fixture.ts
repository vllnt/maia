import { fileURLToPath } from "node:url";

import type { Page } from "@playwright/test";
import { Effect } from "effect";

export type CockpitFixture = {
  readonly connections: number;
  /** Session 0 of every n-th Project failed; Session 1 of the next waits for approval. */
  readonly failEvery: number;
  readonly maxConcurrent: number;
  readonly projectsPerWorkspace: number;
  readonly sessionsPerProject: number;
  readonly turnsPerSession: number;
  readonly workspaces: number;
};

export const SMALL_FIXTURE: CockpitFixture = {
  connections: 2,
  failEvery: 3,
  maxConcurrent: 2,
  projectsPerWorkspace: 2,
  sessionsPerProject: 3,
  turnsPerSession: 3,
  workspaces: 3,
};

/** DF-20: 24 Workspaces, 96 Projects, 1,000 Sessions (rounded up to 1,056). */
export const SCALE_FIXTURE: CockpitFixture = {
  connections: 4,
  failEvery: 7,
  maxConcurrent: 16,
  projectsPerWorkspace: 4,
  sessionsPerProject: 11,
  turnsPerSession: 3,
  workspaces: 24,
};

/** The 2x case: 48 Workspaces, 192 Projects, 2,112 Sessions. */
export const DOUBLE_FIXTURE: CockpitFixture = {
  ...SCALE_FIXTURE,
  workspaces: 48,
};

const browser = <T>(run: () => Promise<T>) =>
  Effect.tryPromise({ catch: (error) => error, try: run });

/** Installs the inert synthetic Node before the exported client loads. */
export const installCockpitFixture = (page: Page, fixture: CockpitFixture) =>
  Effect.gen(function* () {
    yield* browser(() =>
      page.addInitScript((config) => {
        Reflect.set(globalThis, "__COCKPIT_FIXTURE__", config);
      }, fixture),
    );
    yield* browser(() =>
      page.addInitScript({
        path: fileURLToPath(
          new URL("cockpit-browser.fixture.js", import.meta.url),
        ),
      }),
    );
  });

export type RecordedCall = {
  readonly method: string;
  readonly parameters: Readonly<Record<string, unknown>>;
};

export const recordedCalls = (page: Page) =>
  browser(() =>
    page.evaluate(
      () =>
        (Reflect.get(globalThis, "__COCKPIT__") as { calls: RecordedCall[] })
          .calls,
    ),
  );
