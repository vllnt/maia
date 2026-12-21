import { describe, expect, it } from "vitest";

import type { FleetHost } from "../../../preview-shell/settings/machines";

import { applyFleetUpdate, EMPTY_FLEET } from "./health";

const NOW = Date.parse("2026-08-01T12:00:00Z");
const remote: FleetHost = { id: "remote:build", name: "Build" };
const busy: FleetHost = {
  ...remote,
  health: {
    observedAt: new Date(NOW).toISOString(),
    pressure: { level: "busy", resources: ["memory"] },
  },
};
const overloaded: FleetHost = {
  ...remote,
  health: {
    observedAt: new Date(NOW).toISOString(),
    pressure: { level: "overloaded", resources: ["cpu", "disk"] },
  },
};
const warn: FleetHost = {
  ...remote,
  health: {
    diskFreeGib: 4.6,
    observedAt: new Date(NOW).toISOString(),
    pressure: { level: "warn", resources: ["disk"] },
  },
};

const read = (fleet: typeof EMPTY_FLEET, host: FleetHost, offset: number) =>
  applyFleetUpdate(fleet, {
    host:
      host.health === undefined
        ? host
        : {
            ...host,
            health: {
              ...host.health,
              observedAt: new Date(NOW + offset).toISOString(),
            },
          },
    kind: "reading",
    now: NOW + offset + 1000,
  });

describe("fleet pressure notifications", () => {
  it("records overload and recovery only once across repeated reads and outages", () => {
    const fleet = [
      busy,
      overloaded,
      overloaded,
      remote,
      overloaded,
      busy,
      busy,
    ].reduce(read, EMPTY_FLEET);
    expect(fleet.transitions).toEqual([
      { at: NOW + 5, id: remote.id, name: remote.name },
      {
        at: NOW + 1,
        id: remote.id,
        name: remote.name,
        pressure: overloaded.health?.pressure,
      },
    ]);
  });

  it("uses the Node's observation time and keeps one incident per machine as pressure escalates", () => {
    const initial = read(EMPTY_FLEET, warn, 1);
    const held = [remote, warn].reduce(
      (fleet, host, index) => read(fleet, host, index + 2),
      initial,
    );
    expect(held.transitions).toEqual(initial.transitions);
    const worse = read(held, overloaded, 4);
    expect(
      worse.transitions.map(({ at, pressure }) => [at, pressure?.level]),
    ).toEqual([
      [NOW + 4, "overloaded"],
      [NOW + 1, "warn"],
    ]);
    expect([...worse.active.values()]).toEqual([worse.transitions[0]]);
  });

  it("ignores an older or malformed observation even after an outage", () => {
    const initial = read(EMPTY_FLEET, overloaded, 10);
    const unavailable = read(initial, remote, 12);
    expect(
      applyFleetUpdate(unavailable, {
        host: {
          ...busy,
          health: {
            observedAt: new Date(NOW + 9).toISOString(),
            pressure: { level: "ok", resources: [] },
          },
        },
        kind: "reading",
        now: NOW + 1013,
      }),
    ).toBe(unavailable);
    expect(
      applyFleetUpdate(unavailable, {
        host: {
          ...busy,
          health: {
            observedAt: "unknown",
            pressure: { level: "ok", resources: [] },
          },
        },
        kind: "reading",
        now: NOW + 13,
      }),
    ).toBe(unavailable);
    const removed = applyFleetUpdate(unavailable, {
      hosts: [],
      kind: "roster",
    });
    const rejoined = applyFleetUpdate(removed, {
      hosts: [remote],
      kind: "roster",
    });
    expect(read(rejoined, busy, 1).hosts[0]?.health?.pressure).toEqual(
      busy.health?.pressure,
    );
    expect(unavailable.transitions).toEqual(initial.transitions);
  });

  it("dismisses only the current machine's disk incident and reopens on disk escalation", () => {
    const initial = read(EMPTY_FLEET, warn, 1);
    const dismissed = applyFleetUpdate(initial, {
      at: NOW + 1,
      id: remote.id,
      kind: "dismiss-disk",
    });
    const mixed = read(
      dismissed,
      {
        ...remote,
        health: {
          diskPressure: "warn",
          observedAt: new Date(NOW).toISOString(),
          pressure: { level: "overloaded", resources: ["cpu"] },
        },
      },
      2,
    );
    expect(mixed.diskIncidents.get(remote.id)).toEqual({
      at: NOW + 1,
      dismissed: true,
      level: "warn",
    });
    const other = read(mixed, { ...warn, id: "another" }, 3);
    expect(other.diskIncidents.get("another")?.dismissed).toBe(false);
    expect(read(other, overloaded, 4).diskIncidents.get(remote.id)).toEqual({
      at: NOW + 4,
      dismissed: false,
      level: "overloaded",
    });
  });

  it("clears held attention after a Node denies status access", () => {
    const initial = read(EMPTY_FLEET, warn, 1);
    const denied = applyFleetUpdate(initial, {
      denied: true,
      host: remote,
      kind: "reading",
      now: NOW + 1003,
    });
    expect(denied.active.size).toBe(0);
    expect(read(denied, overloaded, 2)).toBe(denied);
    expect(read(denied, overloaded, 4).active.size).toBe(1);
    expect(denied.diskIncidents.size).toBe(0);
    expect(denied.transitions).toEqual([]);
  });

  it("leaves a silent Node unknown while another Node publishes a reading", () => {
    const roster = applyFleetUpdate(EMPTY_FLEET, {
      hosts: [{ id: "local", name: "This machine" }, remote],
      kind: "roster",
    });
    const updated = applyFleetUpdate(roster, {
      host: overloaded,
      kind: "reading",
      now: NOW,
    });
    expect(updated.hosts).toEqual([roster.hosts[0], overloaded]);
    expect(updated.transitions).toHaveLength(1);
  });

  it("drops a removed connection without claiming recovery and resets when pairing ends", () => {
    const initial = applyFleetUpdate(EMPTY_FLEET, {
      host: overloaded,
      kind: "reading",
      now: NOW,
    });
    const removed = applyFleetUpdate(initial, { hosts: [], kind: "roster" });
    expect(removed.transitions).toEqual(initial.transitions);
    expect(removed.active.size).toBe(0);
    const unpaired = applyFleetUpdate(initial, { kind: "reset" });
    expect(unpaired).toEqual(EMPTY_FLEET);
    const host = { id: "local", name: "New Node" };
    const pairedAgain = applyFleetUpdate(unpaired, {
      host,
      kind: "reading",
      now: NOW + 2,
    });
    expect(pairedAgain.hosts).toEqual([host]);
    expect(pairedAgain.transitions).toEqual([]);
  });
});
