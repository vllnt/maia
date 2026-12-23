import { describe, expect, it } from "vitest";

import {
  helperEnvironment,
  PROCESS_HOST_FILESYSTEM_VARIABLE,
  PROCESS_HOST_READ_DENIALS_VARIABLE,
  PROCESS_HOST_SEATBELT_PARAMETERS_VARIABLE,
  PROCESS_HOST_SEATBELT_PROFILE_VARIABLE,
} from "./environment.js";
import type { HelperLaunch } from "./inputs.js";

const linux = { targetTriple: "linux-x64" } as const;
const darwin = { targetTriple: "darwin-arm64" } as const;
const launch: HelperLaunch = { owner: { kind: "execution-command" } };

describe("helperEnvironment", () => {
  it("starts a Linux helper with no variables when nothing is denied", () => {
    expect(helperEnvironment(linux, launch)).toEqual({});
  });

  it("lists the read denials of a Linux helper one per line", () => {
    expect(
      helperEnvironment(linux, { ...launch, readDenials: ["/a", "/b"] }),
    ).toEqual({ [PROCESS_HOST_READ_DENIALS_VARIABLE]: "/a\n/b" });
  });

  it("asks a Linux helper for the vendor sandbox of a bubblewrap command", () => {
    expect(
      helperEnvironment(linux, {
        ...launch,
        filesystem: "vendor-sandbox",
        target: "bubblewrap",
      }),
    ).toEqual({ [PROCESS_HOST_FILESYSTEM_VARIABLE]: "vendor-sandbox" });
  });

  it("gives a macOS helper its Seatbelt profile and parameters", () => {
    expect(
      helperEnvironment(darwin, {
        ...launch,
        darwinSeatbelt: {
          parameters: { ["HOME"]: "/home", ["TMP"]: "/tmp" },
          profile: "(version 1)",
        },
      }),
    ).toEqual({
      [PROCESS_HOST_SEATBELT_PARAMETERS_VARIABLE]: "HOME=/home\nTMP=/tmp",
      [PROCESS_HOST_SEATBELT_PROFILE_VARIABLE]: "(version 1)",
    });
  });

  it("gives a macOS helper nothing without a Seatbelt profile", () => {
    expect(helperEnvironment(darwin, launch)).toEqual({});
  });

  it("gives a helper on another platform nothing", () => {
    expect(helperEnvironment({ targetTriple: "win32-x64" }, launch)).toEqual(
      {},
    );
  });
});
