import { describe, expect, it } from "vitest";

import { NO_CAPABILITIES } from "./capabilities";
import { bootScreenOf } from "./screen";

describe("the boot screen's words", () => {
  it("shows nothing while the shell looks for the Node, starts it, or has it ready", () => {
    expect(bootScreenOf({ step: "looking" }, NO_CAPABILITIES, "default")).toBe(
      undefined,
    );
    expect(bootScreenOf({ step: "starting" }, NO_CAPABILITIES, "default")).toBe(
      undefined,
    );
    expect(
      bootScreenOf(
        { instanceId: "instance_one", step: "ready" },
        NO_CAPABILITIES,
        "default",
      ),
    ).toBe(undefined);
  });

  it("offers the way to start a Node that does not run, for its profile", () => {
    const screen = bootScreenOf({ step: "missing" }, NO_CAPABILITIES, "work");
    expect(screen?.title).toBe("Start the Maia Node");
    expect(screen?.action?.steps[0]?.command).toBe(
      "maia-node --desktop --profile work",
    );
  });

  it("shows the profile placeholder on an unavailable Node when the shell named no profile", () => {
    const screen = bootScreenOf(
      { reason: "node_unreachable", step: "unavailable" },
      NO_CAPABILITIES,
    );
    expect(screen?.action?.steps[0]?.command).toBe(
      "maia-node --desktop --profile <profile>",
    );
    expect(screen?.action?.note).toBe(
      "Use the profile this app was opened with.",
    );
  });

  it("says why in plain words, and a reason it does not know generically", () => {
    expect(
      bootScreenOf(
        { reason: "readiness_timeout", step: "unavailable" },
        NO_CAPABILITIES,
        "default",
      )?.line,
    ).toBe("The Maia Node did not get ready within a minute.");
    expect(
      bootScreenOf(
        { reason: "a_reason_from_a_newer_shell", step: "failed" },
        NO_CAPABILITIES,
        "default",
      )?.line,
    ).toBe("Something stopped the Maia Node from starting.");
  });

  it("offers pairing, without the lines that start a Node, while the shell pairs", () => {
    expect(bootScreenOf({ step: "pairing" }, NO_CAPABILITIES)).toEqual({
      line: "Run maia node pair on the computer that runs the Node, then type its address and the code it printed.",
      pairing: { pending: false },
      title: "Pair with a Maia Node",
    });
    expect(
      bootScreenOf(
        { failure: "The pairing code expired.", step: "pairing" },
        NO_CAPABILITIES,
      )?.pairing,
    ).toEqual({ failure: "The pairing code expired.", pending: false });
    expect(
      bootScreenOf({ pending: true, step: "pairing" }, NO_CAPABILITIES)
        ?.pairing,
    ).toEqual({ pending: true });
  });
});
