import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { bridgeKindOf, capabilitiesAtBoot, hostKindOf } from "./capabilities";
import { bootActionOf } from "./commands";

/** A shell whose `shell_capabilities` gives `answer`, counting the calls. */
const fakeInvoke = (answer: () => Promise<unknown>) => {
  const calls: string[] = [];
  const invoke = (command: string) => {
    calls.push(command);
    return command === "shell_capabilities"
      ? answer()
      : Promise.reject(new Error(`command ${command} not found`));
  };
  return { calls, invoke };
};

const reportOf = (nodeService: boolean, nodeServiceInstalled: boolean) => () =>
  Promise.resolve({
    nodeService,
    nodeServiceInstalled,
    schemaVersion: "maia.shell/capabilities/v1",
  });

/** The boot tier the shell's answer gives, and the shell's calls. */
const tierOf = async (answer: () => Promise<unknown>) => {
  const shell = fakeInvoke(answer);
  const capabilities = await Effect.runPromise(
    capabilitiesAtBoot(shell.invoke),
  );
  return { calls: shell.calls, kind: bootActionOf(capabilities, "work").kind };
};

describe("the shell's capabilities at boot", () => {
  it("gives the installed tier when the shell holds the service", async () => {
    await expect(tierOf(reportOf(true, true))).resolves.toEqual({
      calls: ["shell_capabilities"],
      kind: "installed",
    });
  });

  it("gives the service tier when the shell can set the service up", async () => {
    await expect(tierOf(reportOf(true, false))).resolves.toEqual({
      calls: ["shell_capabilities"],
      kind: "service",
    });
  });

  it("gives the terminal tier when the shell offers no service", async () => {
    await expect(tierOf(reportOf(false, false))).resolves.toEqual({
      calls: ["shell_capabilities"],
      kind: "terminal",
    });
  });

  it("gives the terminal tier, asking once, when the shell refuses the command", async () => {
    await expect(
      tierOf(() =>
        Promise.reject(new Error("command shell_capabilities not found")),
      ),
    ).resolves.toEqual({ calls: ["shell_capabilities"], kind: "terminal" });
  });
});

describe("the host of a window", () => {
  it("is the shell only where the shell marked the window", () => {
    expect(hostKindOf({ ["__TAURI_INTERNALS__"]: {} })).toBe("shell");
    expect(hostKindOf({ ["__MAIA_SHELL__"]: {} })).toBe("shell");
    expect(hostKindOf({})).toBe("browser");
  });

  it("speaks to each shell through the adapter its mark names", () => {
    expect(bridgeKindOf({ ["__MAIA_SHELL__"]: {} })).toBe("message");
    expect(bridgeKindOf({ ["__TAURI_INTERNALS__"]: {} })).toBe("tauri");
    expect(bridgeKindOf({ webkit: {} })).toBeUndefined();
  });
});
