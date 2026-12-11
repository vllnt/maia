import { describe, expect, it } from "vitest";

import { launchPayload } from "../testing/launch.js";

import { FrameError } from "./frame.js";
import {
  decodeLaunch,
  encodeExit,
  encodeFailed,
  encodeStarted,
} from "./payload.js";

describe("payload", () => {
  it("reads the launch fields the prototype runs", () => {
    const launch = decodeLaunch(
      launchPayload("/bin/echo", ["a", "b"], { environment: { lang: "C" } }),
    );
    expect(launch).toStrictEqual({
      arguments_: ["a", "b"],
      environment: [["lang", "C"]],
      executable: "/bin/echo",
      target: 3,
      tier: 3,
      workingDirectory: "/",
    });
  });

  it("refuses a terminal launch and trailing bytes", () => {
    expect(() =>
      decodeLaunch(launchPayload("/bin/sh", [], { tier: 4 })),
    ).toThrow(new FrameError({ reason: "platformUnsupported" }));
    const padded = Uint8Array.from([...launchPayload("/bin/sh", []), 0]);
    expect(() => decodeLaunch(padded)).toThrow(
      new FrameError({ reason: "messageInvalid" }),
    );
  });

  it("writes exit, started and failed payloads", () => {
    expect([...encodeExit(3)]).toStrictEqual([0, 1, 0, 0, 0, 0, 0, 3]);
    expect([...encodeStarted(0x1_00_00_00_05n)]).toStrictEqual([
      0, 0, 0, 1, 0, 0, 0, 5, 0, 0,
    ]);
    expect([...encodeFailed("protocol", "messageInvalid", "x")]).toStrictEqual([
      0, 4, 0, 5, 0, 1, 120,
    ]);
  });
});
