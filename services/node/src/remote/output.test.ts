import { describe, expect, it } from "vitest";

import { RemoteInstallError } from "./install/index.js";
import { writeFailure } from "./output.js";

const capture = () => {
  const written: string[] = [];
  return {
    io: {
      stderr: (text: string) => {
        written.push(text);
      },
      stdout: (text: string) => {
        written.push(text);
      },
    },
    written,
  };
};

const failure = new RemoteInstallError({
  code: "not_ready",
  detail: "journal: boom\u001B]0;owned\u0007 \u009B31m \u202Etxt.exe",
  message: "maia-node-dev.service failed to start.",
  remedy:
    "maia-node-dev.service stays enabled; maia-node remote rollback vps --root /home/u/.maia --profile dev returns to 0.0.0-0123456789ab.",
});

describe("remote command failures", () => {
  it("prints the diagnostics and the recovery without terminal controls", () => {
    const { io, written } = capture();
    expect(writeFailure(io, false, failure)).toBe(75);
    expect(written.join("")).toBe(
      [
        "maia-node: maia-node-dev.service failed to start.",
        "journal: boom?]0;owned? ?31m ?txt.exe",
        failure.remedy,
        "",
      ].join("\n"),
    );
  });

  it("keeps the recovery in the JSON failure and escapes every control", () => {
    const { io, written } = capture();
    writeFailure(io, true, failure);
    const line = written.join("");
    expect(line).toContain(
      String.raw`\u001b]0;owned\u0007 \u009b31m \u202etxt.exe`,
    );
    expect(line).not.toMatch(/[\u007F-\u009F]/u);
    expect(JSON.parse(line)).toMatchObject({
      detail: failure.detail,
      error: { code: "not_ready", retryable: true },
      ok: false,
      remedy: failure.remedy,
    });
  });
});
