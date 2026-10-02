import { fileURLToPath } from "node:url";

import type { Page } from "@playwright/test";
import { Effect } from "effect";

type LifecycleRecord = {
  readonly instanceId?: string;
  readonly reason?: string;
  readonly state: "detecting" | "failed" | "ready" | "starting" | "unavailable";
};

/** What the emulated host answers, in order; each list's last entry repeats. */
export type LifecycleScript = {
  readonly start: readonly LifecycleRecord[];
  readonly status: readonly LifecycleRecord[];
};

export const READY: LifecycleRecord = {
  instanceId: "instance_lifecycle",
  state: "ready",
};

/**
 * Installs the emulated Desktop lifecycle commands. Call it before any
 * bridge fixture so it wraps the bridge the fixture sets.
 */
const ALWAYS_READY: LifecycleScript = { start: [READY], status: [READY] };

export const installLifecycleFixture = (
  page: Page,
  script: LifecycleScript = ALWAYS_READY,
) =>
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      catch: (error) => error,
      try: () =>
        page.addInitScript((value) => {
          if (!Reflect.has(globalThis, "__LIFECYCLE_SCRIPT__"))
            Reflect.set(globalThis, "__LIFECYCLE_SCRIPT__", value);
        }, script),
    });
    yield* Effect.tryPromise({
      catch: (error) => error,
      try: () =>
        page.addInitScript({
          path: fileURLToPath(
            new URL("lifecycle-browser.fixture.js", import.meta.url),
          ),
        }),
    });
  });
