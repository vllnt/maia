import { describe, expect, it } from "vitest";

import type { CommandFailure } from "../../../command/index.js";

import { proposalFailureText } from "./words.js";

describe("a failed decision on a bot's proposal", () => {
  it.each([
    [{ reason: "conflict" }, "or the bot that made it was revoked"],
    [{ reason: "denied" }, "may not decide proposals"],
    [{ reason: "offline" }, "retry sends the same decision again"],
    [{ reason: "unavailable" }, "does not take decisions on proposals yet"],
    [
      { code: "approval_expired", reason: "unknown" },
      "Ask the bot to propose it again.",
    ],
    [{ reason: "unknown" }, "The Node refused this decision, so nothing ran."],
    [{ code: "frame_invalid", reason: "invalid" }, "(frame_invalid)"],
  ] satisfies readonly (readonly [CommandFailure, string])[])(
    "words %j",
    (failure, words) => {
      expect(proposalFailureText(failure)).toContain(words);
    },
  );
});
