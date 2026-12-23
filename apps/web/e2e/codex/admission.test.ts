import { describe, expect, it } from "vitest";

import { heldAtAdmission } from "./admission.ts";

const ADMISSION =
  '{"error":{"code":"saturated","saturation":"admission","message":"The local Maia node is saturated.","retryable":true},"ok":false}\n';

/** A failed CLI run as `execFile` rejects it: the streams ride on the error. */
const failedRun = (streams: { stderr?: string; stdout?: string }) =>
  Object.assign(new Error("Command failed"), {
    stderr: "",
    stdout: "",
    ...streams,
  });

describe("a sign-in held at admission", () => {
  it("is read from stderr, where the CLI prints its refusal", () => {
    expect(heldAtAdmission(failedRun({ stderr: ADMISSION }))).toBe(true);
  });

  it("is read from stdout when stderr holds none", () => {
    expect(heldAtAdmission(failedRun({ stdout: ADMISSION }))).toBe(true);
  });

  it("is no other refusal, and no failure that printed none", () => {
    expect(
      heldAtAdmission(
        failedRun({
          stderr: '{"error":{"code":"saturated","saturation":"sessions"}}',
        }),
      ),
    ).toBe(false);
    expect(
      heldAtAdmission(failedRun({ stderr: '{"error":{"code":"conflict"}}' })),
    ).toBe(false);
    expect(heldAtAdmission(failedRun({ stderr: "not json" }))).toBe(false);
    expect(heldAtAdmission(new Error("spawn failed"))).toBe(false);
  });
});
