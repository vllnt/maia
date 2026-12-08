import { describe, expect, it } from "vitest";

import { NO_CAPABILITIES } from "./capabilities";
import { bootScreenOf } from "./screen";

describe("the boot screen's words", () => {
  it("shows nothing while the shell looks for the Node, installs or starts it, or has it ready", () => {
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

  it.each([
    { step: "missing" },
    { reason: "install_failed", step: "failed" },
    { reason: "readiness_timeout", step: "unavailable" },
    { reason: "a_reason_from_a_newer_shell", step: "failed" },
  ] as const)(
    "says one plain sentence and never puts a command in it: %o",
    (state) => {
      const screen = bootScreenOf(state, NO_CAPABILITIES, "work");
      expect(screen?.line).toMatch(/^[^.]+\.$/u);
      expect(screen?.line).not.toMatch(/maia-node|--/u);
      expect(Object.keys(screen ?? {}).toSorted()).toEqual(["details", "line"]);
    },
  );

  it("says why in plain words, and a reason it does not know generically", () => {
    expect(
      bootScreenOf({ step: "missing" }, NO_CAPABILITIES, "work")?.line,
    ).toBe("Maia is not running on this computer.");
    expect(
      bootScreenOf(
        { reason: "install_failed", step: "failed" },
        NO_CAPABILITIES,
        "work",
      )?.line,
    ).toBe("Maia could not finish setting up on this computer.");
    expect(
      bootScreenOf(
        { reason: "readiness_timeout", step: "unavailable" },
        NO_CAPABILITIES,
        "default",
      )?.line,
    ).toBe("Maia took too long to start.");
    expect(
      bootScreenOf(
        { reason: "a_reason_from_a_newer_shell", step: "failed" },
        NO_CAPABILITIES,
        "default",
      )?.line,
    ).toBe("Maia could not start.");
  });

  it("keeps the commands for technical people in the details", () => {
    const details = bootScreenOf(
      { reason: "spawn_failed", step: "failed" },
      {
        channel: "stable",
        folderPicker: false,
        nodeService: true,
        nodeServiceInstalled: true,
        pairing: false,
        secretEntry: false,
      },
      "work",
    )?.details;
    expect(details).toBe(
      [
        "Maia Node: failed",
        "Reason: spawn_failed",
        "Profile: work",
        "Node service: installed",
        "",
        "To check or start the Node from a terminal:",
        "maia-node service show --profile work",
        "maia-node --desktop --profile work",
      ].join("\n"),
    );
    expect(
      bootScreenOf({ step: "missing" }, NO_CAPABILITIES)?.details,
    ).toContain("Node service: not confirmed");
  });

  it("offers pairing while the shell pairs, with the command folded into the details", () => {
    const screen = bootScreenOf({ step: "pairing" }, NO_CAPABILITIES);
    expect(screen?.line).toBe(
      "Pair this device with your Maia Node: type its address and a one-time pairing code.",
    );
    expect(screen?.line).not.toContain("maia node pair");
    expect(screen?.details).toContain("maia node pair --role operator");
    expect(screen?.pairing).toEqual({ pending: false });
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
