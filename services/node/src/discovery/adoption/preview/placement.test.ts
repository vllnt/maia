import { ADOPTION_REFUSED_ERROR_CODE, EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { originOf, requireRecordedCwd } from "./placement.js";

const checkoutPath = "/work/repo";

describe("originOf", () => {
  it("calls a session that ran in the checkout original", async () => {
    await expect(
      Effect.runPromise(
        originOf(EXECUTOR_IDS.claudeCode, {
          checkoutPath,
          directory: checkoutPath,
        }),
      ),
    ).resolves.toBe("original");
  });

  it("refuses a Claude Code session that ran outside the checkout", async () => {
    const error = await Effect.runPromise(
      Effect.flip(
        originOf(EXECUTOR_IDS.claudeCode, {
          checkoutPath,
          directory: "/elsewhere",
        }),
      ),
    );
    expect(error.code).toBe(ADOPTION_REFUSED_ERROR_CODE);
    expect(error.message).toContain(checkoutPath);
  });

  it("calls another executor's session outside the checkout relocated", async () => {
    await expect(
      Effect.runPromise(
        originOf(EXECUTOR_IDS.codex, { checkoutPath, directory: "/elsewhere" }),
      ),
    ).resolves.toBe("relocated");
  });
});

describe("requireRecordedCwd", () => {
  it("accepts no cwd, the recorded one and its real path", async () => {
    await Promise.all(
      [undefined, "/recorded", "/real"].map((given) =>
        Effect.runPromise(requireRecordedCwd(given, "/recorded", "/real")),
      ),
    );
  });

  it("refuses a cwd that is neither the recorded directory nor its real path", async () => {
    const error = await Effect.runPromise(
      Effect.flip(requireRecordedCwd("/other", "/recorded", "/real")),
    );
    expect(error.code).toBe(ADOPTION_REFUSED_ERROR_CODE);
    expect(error.message).toContain("/recorded");
    expect(error.message).toContain("/other");
  });
});
