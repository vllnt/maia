import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { CurrentNodeSettings, defaultNodeSettings } from "../settings/index.js";

import { defaultAutoResumeLimit, readAutoResumeLimit } from "./auto-resume.js";

const limitOf = (autoResumeLimit: number) =>
  readAutoResumeLimit.pipe(
    Effect.provideService(CurrentNodeSettings, {
      ...defaultNodeSettings,
      autoResumeLimit,
    }),
  );

describe("automatic resume limit", () => {
  it.effect(
    "allows three resumes an hour unless the Node is told otherwise",
    () =>
      Effect.gen(function* () {
        expect(defaultAutoResumeLimit).toBe(3);
        expect(yield* readAutoResumeLimit).toBe(3);
      }),
  );

  it.effect(
    "reads the limit from the node settings, and 0 turns resumes off",
    () =>
      Effect.gen(function* () {
        expect(yield* limitOf(5)).toBe(5);
        expect(yield* limitOf(0)).toBe(0);
      }),
  );
});
