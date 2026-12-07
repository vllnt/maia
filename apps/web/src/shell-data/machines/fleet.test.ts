import { describe, expect, it } from "vitest";

import type { FleetHost } from "../../preview-shell/settings/machines";

import { applyFleetUpdate, EMPTY_FLEET } from "./fleet";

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
    ].reduce(
      (previous, host, index) =>
        applyFleetUpdate(previous, {
          host,
          kind: "reading",
          now: NOW + index,
        }),
      EMPTY_FLEET,
    );
    expect(fleet.transitions).toEqual([
      { at: NOW + 5, id: remote.id, name: remote.name },
      {
        at: NOW + 1,
        id: remote.id,
        name: remote.name,
        overload: overloaded.health?.pressure,
      },
    ]);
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
    expect(removed.overloaded.size).toBe(0);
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
