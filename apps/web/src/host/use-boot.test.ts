import { describe, expect, it } from "vitest";

import { type BootScreen, sessionGateOf } from "./use-boot";

const retry = () => {
  // The screen alone is under test: nothing retries.
};

const SCREEN: BootScreen = {
  line: "No Maia Node runs on this machine yet.",
  onRetry: retry,
  title: "Start the Maia Node",
};

describe("the gate in front of the app", () => {
  it("shows the app once signed in, on a shell's page or a browser's", () => {
    expect(sessionGateOf("signed-in", true)).toEqual({ kind: "app" });
    expect(sessionGateOf("signed-in", false)).toEqual({ kind: "app" });
  });

  it("shows a shell's page the boot screen when its Node went away, never the sign-in notice", () => {
    expect(sessionGateOf("starting", true, SCREEN)).toEqual({
      kind: "boot",
      screen: SCREEN,
    });
  });

  it("waits on a shell's page while the shell looks for its Node or starts it", () => {
    expect(sessionGateOf("starting", true)).toEqual({ kind: "waiting" });
  });

  it("shows a browser page without a session the sign-in notice", () => {
    expect(sessionGateOf("starting", false)).toEqual({
      kind: "sign-in",
      state: "starting",
    });
    expect(sessionGateOf("signed-out", false)).toEqual({
      kind: "sign-in",
      state: "signed-out",
    });
  });
});
