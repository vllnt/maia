import type { RemoteNodeListResult } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { entryOf } from "../../testing/session-fixtures";

import type { MachinesReading, Placement } from "./reads";
import {
  arrivedOf,
  healthOf,
  machinesOf,
  type NodeFacts,
  pickerLoadOf,
  readyNamesOf,
  remoteMachineOf,
  runningSessionsOf,
  thisMachineOf,
} from "./view";

type RemoteRecord = RemoteNodeListResult["nodes"][number];

const AT = "2026-11-25T21:59:55.000Z";

const HOST = {
  diskFreePercent: 62,
  loadPerCpu: 0.42,
  memoryAvailablePercent: 15,
  observedAt: AT,
};

const STATUS: NodeFacts = {
  host: HOST,
  profile: "default",
  version: "0.1.0-canary.70",
};

const recordOf = (fields: Partial<RemoteRecord> = {}): RemoteRecord =>
  ({
    createdAt: AT,
    executors: [
      { executor: "claude-code", source: "discovered", state: "available" },
      {
        executor: "codex-cli",
        reason: "codex is not on the PATH",
        source: "discovered",
        state: "unavailable",
      },
    ],
    host: "ops@build.example.test",
    launcherPath: "~/.local/bin/maia-node",
    name: "build-box",
    origin: "registered",
    profile: "ci",
    revision: "3",
    schemaVersion: "maia.remote-node/v1",
    state: "ready",
    updatedAt: AT,
    ...fields,
  }) as const satisfies RemoteRecord;

const placementOf = (executor: string, registered: boolean): Placement => ({
  capacity: { activeSessions: 2, maximumActiveSessions: 8 },
  executor: { accounts: registered ? 1 : 0, id: executor, registered },
  login: registered ? "signed-in" : "signed-out",
  method: "session.placement.show",
  ready: registered,
  ...(registered ? {} : { reason: "No account can take a Session" }),
});

const READING: MachinesReading = {
  now: Date.parse(AT),
  placements: {
    ok: true,
    value: [placementOf("claude-code", true), placementOf("codex-cli", false)],
  },
  remote: {
    ok: true,
    value: {
      local: {
        update: {
          name: "workshop",
          paused: false,
          state: "recorded",
          version: "0.1.0-canary.70",
        },
      },
      method: "node.remote.list",
      nodes: [
        recordOf(),
        recordOf({
          error: { code: "linger_off", message: "linger is off" },
          name: "lab",
          state: "install_failed",
        }),
      ],
    },
  },
  sessions: {
    ok: true,
    value: [
      entryOf({ id: "s_working", status: "working", title: "Fix the test" }),
      entryOf({ id: "s_question", status: "question" }),
      entryOf({ id: "s_idle", status: "idle" }),
    ],
  },
};

describe("healthOf", () => {
  it("turns free and available percents into shares used", () => {
    expect(healthOf(STATUS.host)).toEqual({
      disk: 0.38,
      load: 0.42,
      memory: 0.85,
      observedAt: AT,
    });
  });

  it("gives nothing, never zeros, when the Node read no host", () => {
    expect(healthOf()).toBeUndefined();
  });
});

describe("thisMachineOf", () => {
  it("reads health, room, executors with sign-in, Sessions and the updater record", () => {
    const machine = thisMachineOf(STATUS, READING);
    expect(machine).toMatchObject({
      capacity: { active: 2, maximum: 8 },
      id: "this_machine",
      isThis: true,
      state: "online",
      update: { node: "workshop", state: "recorded" },
      version: "0.1.0-canary.70",
    });
    expect(machine.executors).toEqual([
      {
        id: "claude-code",
        name: "Claude Code",
        signIn: "signed-in",
        state: "available",
      },
      {
        id: "codex-cli",
        name: "Codex CLI",
        reason: "No account can take a Session",
        signIn: "signed-out",
        state: "unavailable",
      },
    ]);
    expect(machine.sessions?.map(({ id, state }) => [id, state])).toEqual([
      ["s_working", "running"],
      ["s_question", "waiting"],
    ]);
  });

  it("leaves out what the Node did not give and marks state unknown before first read", () => {
    const machine = thisMachineOf();
    expect(machine.state).toBe("unknown");
    expect(machine.health).toBeUndefined();
    expect(machine.capacity).toBeUndefined();
    expect(machine.sessions).toBeUndefined();
    expect(machine.executors).toEqual([]);
  });
});

describe("remoteMachineOf", () => {
  it("maps a registry record without inventing health, Sessions or sign-in", () => {
    const machine = remoteMachineOf(recordOf());
    expect(machine).toMatchObject({
      id: "build-box",
      isThis: false,
      profile: "ci",
      revision: "3",
      state: "ready",
      transport: { host: "ops@build.example.test", kind: "ssh" },
    });
    expect(machine.health).toBeUndefined();
    expect(machine.sessions).toBeUndefined();
    expect(machine.executors[0]?.signIn).toBeUndefined();
    expect(machine.executors[1]).toMatchObject({
      reason: "codex is not on the PATH",
      state: "unavailable",
    });
  });

  it("keeps a failed install's error", () => {
    expect(
      remoteMachineOf(
        recordOf({
          error: { code: "x", message: "linger is off" },
          state: "install_failed",
        }),
      ),
    ).toMatchObject({
      error: "linger is off",
      state: "install-failed",
    });
  });
});

describe("machinesOf", () => {
  it("lists this machine first, then the registry", () => {
    expect(machinesOf(STATUS, READING).map(({ id }) => id)).toEqual([
      "this_machine",
      "build-box",
      "lab",
    ]);
  });

  it("lists only this machine when the Node refused the registry", () => {
    expect(
      machinesOf(STATUS, {
        ...READING,
        remote: { ok: false, text: "denied" },
      }).map(({ id }) => id),
    ).toEqual(["this_machine"]);
  });
});

describe("runningSessionsOf", () => {
  it("links each Session to its page", () => {
    expect(
      runningSessionsOf([entryOf({ id: "s1", status: "working" })])[0]?.href,
    ).toContain("s1");
  });
});

describe("waiting for a new machine", () => {
  it("sees a machine that became ready after the person started waiting", () => {
    const machines = machinesOf(STATUS, READING);
    expect([...readyNamesOf(machines)]).toEqual(["build-box"]);
    expect(arrivedOf(new Set(), machines)).toBe("build-box");
    expect(arrivedOf(new Set(["build-box"]), machines)).toBeUndefined();
  });
});

describe("pickerLoadOf", () => {
  it("gives the picker this machine's CPU load, or unknown, never 0", () => {
    expect(pickerLoadOf(STATUS)).toEqual({ load: 0.42 });
    expect(
      pickerLoadOf({ ...STATUS, host: { ...HOST, loadPerCpu: 2.5 } }),
    ).toEqual({ load: 1 });
    expect(pickerLoadOf({ profile: "default" })).toEqual({
      load: 0,
      loadUnknown: true,
    });
    expect(pickerLoadOf()).toEqual({ load: 0, loadUnknown: true });
  });
});
