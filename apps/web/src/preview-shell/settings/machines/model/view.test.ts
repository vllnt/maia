import { describe, expect, it } from "vitest";

import { SETTINGS_MACHINES as MACHINES } from "../../../testing/settings-machines";

import type { Machine } from "./model";
import {
  capacityText,
  executorsText,
  executorText,
  executorTone,
  healthRows,
  machineHref,
  machineOf,
  meterOf,
  nameText,
  observedText,
  resourceReadings,
  sessionView,
  sortMachines,
  stateView,
  summaryText,
  transportText,
  UNKNOWN,
  updateText,
  usageParts,
  versionText,
} from "./view";

const NOW = Date.parse("2026-11-25T22:00:00Z");

const machine = (id: string): Machine => {
  const found = machineOf(MACHINES, id);
  if (found === undefined) throw new Error(`No machine ${id}.`);
  return found;
};

const THIS = machine("this_machine");
const BUILD = machine("build-box");

describe("machine addresses", () => {
  it("puts each machine under Settings › Machines, this one at an address no name can take", () => {
    expect(machineHref("build-box")).toBe(
      "/preview/settings/machines/build-box",
    );
    expect(machineHref(THIS.id)).toBe(
      "/preview/settings/machines/this_machine",
    );
    expect(machineOf(MACHINES, "nope")).toBeUndefined();
  });
});

describe("sortMachines", () => {
  it("puts this machine first, then ready, then failed, removed last", () => {
    expect(sortMachines(MACHINES).map(({ id }) => id)).toEqual([
      "this_machine",
      "build-box",
      "lab",
      "old-box",
    ]);
  });
});

describe("stateView", () => {
  it("names each state with a status tone", () => {
    expect(stateView(THIS)).toEqual({ label: "Online", tone: "ok" });
    expect(stateView({ state: "unknown" })).toEqual({
      label: "No reading",
      tone: "off",
    });
    expect(stateView(machine("lab"))).toEqual({
      label: "Install failed",
      tone: "broken",
    });
    expect(stateView(machine("old-box")).tone).toBe("off");
  });
});

describe("readings", () => {
  it("shows CPU, RAM and disk as shares, warning from 80%", () => {
    expect(
      healthRows(THIS).map(({ label, meter }) => [
        label,
        meter.figure,
        meter.tone,
      ]),
    ).toEqual([
      ["CPU", "42%", "off"],
      ["RAM", "85%", "needs-you"],
      ["Disk", "38%", "off"],
    ]);
  });

  it("caps a load over one per core at a full meter", () => {
    expect(meterOf(1.7)).toMatchObject({ figure: "100%", tone: "broken" });
    expect(meterOf(Number.NaN).figure).toBe("0%");
  });

  it("says unknown, never 0, for a machine the Node reports no host for", () => {
    expect(healthRows(BUILD)).toEqual([]);
    expect(usageParts(BUILD).map(({ figure }) => figure)).toEqual([
      UNKNOWN,
      UNKNOWN,
      UNKNOWN,
    ]);
    expect(
      usageParts(THIS).map(({ figure, label }) => `${label} ${figure}`),
    ).toEqual(["CPU 0.42 load/core", "RAM 85%", "Disk 38%"]);
  });

  it("leaves missing readings unscaled, including load on an older Node", () => {
    expect(
      resourceReadings().map(({ figure, percent }) => [figure, percent]),
    ).toEqual([
      ["—", undefined],
      ["—", undefined],
      ["—", undefined],
    ]);
    const health = {
      disk: 0.75,
      diskTotalGib: 42,
      load: 0.05,
      memory: 0,
      observedAt: "2026-12-01T10:00:00.000Z",
    };
    expect(
      resourceReadings(health).map(({ figure, percent }) => [figure, percent]),
    ).toEqual([
      ["0.05 load", undefined],
      ["0%", 0],
      ["75%", 75],
    ]);
    expect(resourceReadings({ ...health, cpuUsedPercent: 0 })[0]).toMatchObject(
      { figure: "0%", percent: 0 },
    );
  });

  it("dates the reading", () => {
    expect(observedText(THIS, NOW)).toBe("Read now");
    expect(observedText(THIS, NOW + 120_000)).toBe("Read 2m ago");
    expect(observedText(BUILD, NOW)).toBe("Not reported yet");
  });
});

describe("machine lines", () => {
  it("names the profile when it is not the default", () => {
    expect(nameText(BUILD)).toBe("build-box · ci");
    expect(nameText(THIS)).toBe("This machine");
  });

  it("states the room, the executors found and how the machine is reached", () => {
    expect(capacityText(THIS)).toBe("2 of 8 Sessions");
    expect(capacityText(BUILD)).toBeUndefined();
    expect(executorsText(THIS)).toBe("Claude Code");
    expect(executorsText(machine("lab"))).toBe("No executor found");
    expect(transportText(THIS.transport)).toBe("This machine");
    expect(transportText(BUILD.transport)).toBe(
      "SSH to ops@build.example.test",
    );
  });

  it("says each executor's sign-in, and that another machine's is not reported", () => {
    expect(THIS.executors.map(executorText)).toEqual([
      "Found · Signed in",
      "This Node has no account for it",
    ]);
    expect(
      executorText({
        id: "claude-code",
        name: "Claude Code",
        state: "available",
      }),
    ).toBe("Found · sign-in not reported yet");
  });

  it("colours each executor red when it cannot run or is signed out, green signed in, gray unknown", () => {
    const found = {
      id: "codex-cli",
      name: "Codex",
      state: "available",
    } as const;
    expect(
      [
        { ...found, signIn: "signed-in" as const },
        { ...found, signIn: "signed-out" as const },
        { ...found, signIn: "unknown" as const },
        found,
        {
          ...found,
          reason: "Not found on this machine",
          state: "unavailable" as const,
        },
      ].map(executorTone),
    ).toEqual(["ok", "broken", "off", "off", "broken"]);
  });

  it("compares a machine's version with this Node's", () => {
    expect(versionText(BUILD, "0.1.0-canary.70")).toBe(
      "Maia 0.1.0-canary.69, this Node runs 0.1.0-canary.70",
    );
    expect(versionText(THIS, "0.1.0-canary.70")).toBe("Maia 0.1.0-canary.70");
    expect(versionText(machine("lab"))).toBe("Version not reported");
  });

  it("says what the updater knows", () => {
    expect(updateText(THIS)).toBe("Up to date as far as the updater knows");
    expect(updateText(BUILD)).toBe("Updates paused: Soak");
    expect(updateText(machine("lab"))).toBe(
      "The updater keeps no record of it",
    );
  });

  it("sums the list up without claiming the others are online", () => {
    expect(summaryText(MACHINES)).toBe("This machine and 2 others.");
    expect(summaryText([THIS])).toContain("Only this machine");
  });
});

describe("sessionView", () => {
  it("shows a waiting Session as needing the person", () => {
    const [running, waiting] = THIS.sessions ?? [];
    if (running === undefined || waiting === undefined)
      throw new Error("fixture");
    expect(sessionView(running, NOW)).toMatchObject({
      meta: "Claude Code · started 1h ago",
      motion: "run",
      state: { label: "Running", tone: "busy" },
    });
    expect(sessionView(waiting, NOW).state).toEqual({
      label: "Waiting for you",
      tone: "needs-you",
    });
  });
});
