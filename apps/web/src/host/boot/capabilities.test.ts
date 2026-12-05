import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  bridgeKindOf,
  capabilitiesAtBoot,
  hostKindOf,
  NO_CAPABILITIES,
} from "./capabilities";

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

/** What the shell's answer reads as, and the shell's calls. */
const readOf = async (answer: () => Promise<unknown>) => {
  const shell = fakeInvoke(answer);
  const capabilities = await Effect.runPromise(
    capabilitiesAtBoot(shell.invoke),
  );
  return { calls: shell.calls, capabilities };
};

describe("the shell's capabilities at boot", () => {
  it.each([
    [true, true],
    [true, false],
    [false, false],
  ] as const)(
    "reads what the shell reports, asking once: service %s, installed %s",
    async (service, installed) => {
      await expect(readOf(reportOf(service, installed))).resolves.toEqual({
        calls: ["shell_capabilities"],
        capabilities: {
          channel: "stable",
          folderPicker: false,
          nodeService: service,
          nodeServiceInstalled: installed,
          pairing: false,
          secretEntry: false,
        },
      });
    },
  );

  it("reads a refused command as every capability absent, asking once", async () => {
    await expect(
      readOf(() =>
        Promise.reject(new Error("command shell_capabilities not found")),
      ),
    ).resolves.toEqual({
      calls: ["shell_capabilities"],
      capabilities: NO_CAPABILITIES,
    });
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
