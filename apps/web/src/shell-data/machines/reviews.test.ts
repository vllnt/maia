import type { NodeUpdateApplyPreviewResult } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { updateReview } from "./reviews";

const ISSUED = {
  commandId: "command_1",
  inputDigest: "a".repeat(64),
  proof: "b".repeat(43),
  validUntil: "2026-11-26T20:05:00.000Z",
} as const;

const UPDATE: NodeUpdateApplyPreviewResult = {
  ...ISSUED,
  from: "0.1.0-canary.69",
  method: "node.update.apply.preview",
  node: "build-box",
  revision: "4",
  to: "0.1.0-canary.70",
};

describe("updateReview", () => {
  it("names the machine and both releases", () => {
    expect(updateReview(UPDATE)).toEqual({
      confirm: "Update to 0.1.0-canary.70",
      description: expect.stringContaining("in place of 0.1.0-canary.69"),
      title: "Update build-box?",
    });
  });
});
