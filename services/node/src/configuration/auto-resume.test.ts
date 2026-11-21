import { it } from "@effect/vitest";
import { ConfigProvider, Effect } from "effect";
import { describe, expect } from "vitest";

import { defaultAutoResumeLimit, readAutoResumeLimit } from "./auto-resume.js";

const load = (values: Record<string, unknown>) =>
  readAutoResumeLimit.pipe(
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(values))),
  );

describe("automatic resume limit", () => {
  it.effect(
    "allows three resumes an hour unless the Node is told otherwise",
    () =>
      Effect.gen(function* () {
        expect(defaultAutoResumeLimit).toBe(3);
        expect(yield* load({})).toBe(3);
      }),
  );

  it.effect("reads a custom limit, and 0 turns automatic resumes off", () =>
    Effect.gen(function* () {
      expect(yield* load({ ["MAIA_NODE_AUTO_RESUME_LIMIT"]: "5" })).toBe(5);
      expect(yield* load({ ["MAIA_NODE_AUTO_RESUME_LIMIT"]: "0" })).toBe(0);
    }),
  );

  ["-1", "101", "2.5", "many"].forEach((value) => {
    it.effect(`refuses "${value}" with the setting's name`, () =>
      Effect.gen(function* () {
        const error = yield* load({
          ["MAIA_NODE_AUTO_RESUME_LIMIT"]: value,
        }).pipe(Effect.flip);
        expect(error).toMatchObject({ code: "configuration_invalid" });
        expect(error.message).toContain("MAIA_NODE_AUTO_RESUME_LIMIT");
      }),
    );
  });
});
