import { describe, expect, it } from "vitest";

import { AUTO } from "../offer";
import { OPTIONS, WITH_MACHINES } from "../testing/offers-fixture";

import { choose } from "./choose";

describe("choose", () => {
  const start = { effort: "xhigh", executor: "exec-one", model: "Model L" };

  it("sets the model or the effort alone", () => {
    expect(choose(start, OPTIONS, { kind: "model", value: "Model M" })).toEqual(
      {
        ...start,
        model: "Model M",
      },
    );
    expect(choose(start, OPTIONS, { kind: "effort", value: "low" })).toEqual({
      ...start,
      effort: "low",
    });
  });

  it("moves to an executor, taking its first model and a level it defines", () => {
    expect(
      choose(start, OPTIONS, { kind: "executor", value: "exec-one" }),
    ).toEqual(start);
    const next = choose(
      { effort: "max", executor: "exec-one", model: "Model L" },
      OPTIONS,
      { kind: "executor", value: "exec-two" },
    );
    expect(next).toEqual({ effort: "medium", executor: "exec-two" });
  });

  it("keeps the effort when the new executor defines it", () => {
    const next = choose(
      { effort: "high", executor: "exec-one", model: "Model L" },
      OPTIONS,
      { kind: "executor", value: "exec-two" },
    );
    expect(next.effort).toBe("high");
  });

  it("drops the effort when the new executor defines none", () => {
    const next = choose(start, OPTIONS, {
      kind: "executor",
      value: "exec-three",
    });
    expect(next).toEqual({ executor: "exec-three" });
  });

  it("keeps the machine when the executor changes", () => {
    const next = choose(
      { executor: "exec-one", machine: "studio" },
      WITH_MACHINES,
      { kind: "executor", value: "exec-two" },
    );
    expect(next.machine).toBe("studio");
  });

  it("keeps the executor on a machine that has it", () => {
    const next = choose(start, WITH_MACHINES, {
      kind: "machine",
      value: "studio",
    });
    expect(next).toEqual({ ...start, machine: "studio" });
  });

  it("moves to the first executor a machine has when it lacks the current one", () => {
    const next = choose(start, WITH_MACHINES, {
      kind: "machine",
      value: "builder",
    });
    expect(next).toEqual({
      effort: "medium",
      executor: "exec-two",
      machine: "builder",
    });
  });

  it("returns to Auto without touching the executor", () => {
    const next = choose({ ...start, machine: "builder" }, WITH_MACHINES, {
      kind: "machine",
      value: AUTO,
    });
    expect(next).toEqual({ ...start, machine: AUTO });
  });
});
