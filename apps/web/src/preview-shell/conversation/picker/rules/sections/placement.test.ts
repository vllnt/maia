import { describe, expect, it } from "vitest";

import { AUTO, MACHINE_FIXED_NOTE } from "../offer";
import {
  OPTIONS,
  section,
  SPARE,
  WITH_MACHINES,
} from "../testing/offers-fixture";

import { pickerSections } from "./sections";

describe("pickerSections with machines in a new Session", () => {
  const sections = pickerSections({
    choice: { executor: "exec-one", machine: AUTO },
    options: WITH_MACHINES,
    phase: "new",
  });

  it("puts Machine first and checks Auto by default", () => {
    expect(sections.map((candidate) => candidate.id).slice(0, 2)).toEqual([
      "machine",
      "executor",
    ]);
    expect(
      section(sections, "machine")?.items.map((item) => [
        item.value,
        item.checked,
      ]),
    ).toEqual([
      [AUTO, true],
      ["studio", false],
      ["builder", false],
      ["spare", false],
    ]);
    expect(section(sections, "machine")?.items[0]?.label).toBe(
      "Auto (best available)",
    );
  });

  it("disables an offline machine and says why", () => {
    const spare = section(sections, "machine")?.items.find(
      (item) => item.value === "spare",
    );
    expect(spare?.disabled).toBe(true);
    expect(spare?.reason).toBe("Offline");
    expect(spare?.machine).toEqual(SPARE);
  });

  it("leaves the Machine section out when the data lists no machines", () => {
    const next = pickerSections({
      choice: { executor: "exec-one" },
      options: { ...OPTIONS, machines: [] },
      phase: "new",
    });
    expect(next.map((candidate) => candidate.id)).not.toContain("machine");
  });

  it("disables the executors a chosen machine lacks, with the reason", () => {
    const next = pickerSections({
      choice: { executor: "exec-two", machine: "builder" },
      options: WITH_MACHINES,
      phase: "new",
    });
    const executor = section(next, "executor");
    expect(
      executor?.items.map((item) => [item.value, item.disabled, item.reason]),
    ).toEqual([
      ["exec-one", true, "Not installed on builder-1"],
      ["exec-two", false, undefined],
      ["exec-three", true, "Not installed on builder-1"],
    ]);
  });

  it("leaves every executor on offer under Auto", () => {
    expect(
      section(sections, "executor")?.items.every((item) => !item.disabled),
    ).toBe(true);
  });
});

describe("pickerSections with machines in a started Session", () => {
  const choice = { executor: "exec-one", machine: "studio" };

  it("fixes the machine and offers the move action", () => {
    const machine = section(
      pickerSections({ choice, options: WITH_MACHINES, phase: "started" }),
      "machine",
    );
    expect(machine?.items).toHaveLength(1);
    expect(machine?.items[0]).toMatchObject({
      checked: true,
      disabled: true,
      value: "studio",
    });
    expect(machine?.note).toBe(MACHINE_FIXED_NOTE);
    expect(machine?.note).toContain("maia session move");
  });

  it("names a machine missing from the data by its id", () => {
    const machine = section(
      pickerSections({
        choice: { executor: "exec-one", machine: "gone" },
        options: WITH_MACHINES,
        phase: "started",
      }),
      "machine",
    );
    expect(machine?.items[0]?.label).toBe("gone");
    expect(machine?.items[0]?.machine).toBeUndefined();
  });

  it("hides Machine when the Session names none", () => {
    const next = pickerSections({
      choice: { executor: "exec-one" },
      options: WITH_MACHINES,
      phase: "started",
    });
    expect(next.map((candidate) => candidate.id)).not.toContain("machine");
  });

  it("keeps New Session with enabled, as a new Session picks its own machine", () => {
    const executor = section(
      pickerSections({
        choice: { executor: "exec-two", machine: "builder" },
        options: WITH_MACHINES,
        phase: "started",
      }),
      "executor",
    );
    expect(executor?.switches?.items.every((item) => !item.disabled)).toBe(
      true,
    );
  });
});
