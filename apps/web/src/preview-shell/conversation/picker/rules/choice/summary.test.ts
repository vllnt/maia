import { describe, expect, it } from "vitest";

import type { PickerOptions } from "../../../..";
import { AUTO, type PickerOffer } from "../offer";
import { OPTIONS, STUDIO, WITH_MACHINES } from "../testing/offers-fixture";

import { choiceOf, metaOf, startProblemOf, summaryOf } from "./summary";

describe("choiceOf and summaryOf", () => {
  it("falls back to the first executor when the picker names none", () => {
    expect(choiceOf({ effort: "medium", model: "Model L" }, OPTIONS)).toEqual({
      effort: "medium",
      executor: "exec-one",
      model: "Model L",
    });
  });

  it("drops an empty model or effort", () => {
    expect(
      choiceOf({ effort: "", executor: "exec-three", model: "" }, OPTIONS),
    ).toEqual({ executor: "exec-three" });
  });

  it("labels the executor and keeps the model as given", () => {
    const summary = summaryOf(
      { effort: "xhigh", executor: "exec-two", model: "Model M" },
      OPTIONS,
    );
    expect(summary).toEqual({
      effort: "Extra high",
      executor: "Executor Two",
      executorId: "exec-two",
      model: "Model M",
    });
    expect(metaOf(summary)).toBe("Executor Two · Model M · Extra high");
  });

  it("shows the raw id for an unknown executor", () => {
    const summary = summaryOf({ executor: "unlisted" }, OPTIONS);
    expect(summary).toEqual({ executor: "unlisted", executorId: "unlisted" });
    expect(metaOf(summary)).toBe("unlisted");
  });

  it("names the CLI's own model when the Session names none and the executor takes any", () => {
    const anyModel: PickerOptions = {
      ...OPTIONS,
      executors: OPTIONS.executors.map((executor) =>
        executor.id === "exec-one" ? { ...executor, anyModel: true } : executor,
      ),
    };
    expect(summaryOf({ executor: "exec-one" }, anyModel).model).toBe(
      "Default model",
    );
    expect(
      summaryOf({ executor: "exec-one", model: "Model L" }, anyModel).model,
    ).toBe("Model L");
    expect(summaryOf({ executor: "exec-two" }, anyModel).model).toBeUndefined();
  });

  it("works without options", () => {
    expect(summaryOf({ executor: "exec-one", model: "Model L" })).toEqual({
      executor: "exec-one",
      executorId: "exec-one",
      model: "Model L",
    });
  });

  it("keeps the machine out of the summary when the data offers none", () => {
    expect(
      summaryOf({ executor: "exec-one", machine: "studio" }, OPTIONS).machine,
    ).toBeUndefined();
  });

  it("leads the meta line with the machine's name, or Auto", () => {
    const named = summaryOf(
      { executor: "exec-one", machine: "studio", model: "Model L" },
      WITH_MACHINES,
    );
    expect(named.machine).toBe("studio-mac");
    expect(metaOf(named)).toBe("studio-mac · Executor One · Model L");
    expect(summaryOf({ executor: "exec-one" }, WITH_MACHINES).machine).toBe(
      "Auto",
    );
    expect(
      summaryOf({ executor: "exec-one", machine: AUTO }, WITH_MACHINES).machine,
    ).toBe("Auto");
  });

  it("leaves the machine out of the meta line when the header chip shows it", () => {
    const named = summaryOf(
      { executor: "exec-one", machine: "studio", model: "Model L" },
      WITH_MACHINES,
    );
    expect(metaOf(named, { machine: false })).toBe("Executor One · Model L");
  });

  it("marks a Session that runs on the host with its vendor mode", () => {
    const offer: PickerOffer = {
      ...WITH_MACHINES,
      executors: OPTIONS.executors.map((executor) => ({
        ...executor,
        permissions: ["acceptEdits"],
      })),
      worktrees: true,
    };
    expect(
      summaryOf({ executor: "exec-one", permission: "acceptEdits" }, offer)
        .hostMode,
    ).toBe("Accept edits");
    expect(
      summaryOf(
        {
          checkout: "worktree",
          executor: "exec-one",
          permission: "acceptEdits",
        },
        offer,
      ).hostMode,
    ).toBeUndefined();
    expect(summaryOf({ executor: "exec-one" }, offer).hostMode).toBeUndefined();
  });

  it("starts a started Session on its own machine", () => {
    expect(
      choiceOf({ effort: "", executor: "exec-one", model: "" }, WITH_MACHINES, {
        ...STUDIO,
      }),
    ).toEqual({ executor: "exec-one", machine: "studio" });
  });
});

describe("the default executor of a new Session", () => {
  const signedOut: PickerOffer = {
    ...OPTIONS,
    executors: OPTIONS.executors.map((executor) =>
      executor.id === "exec-one"
        ? { ...executor, unavailable: "Signed out" }
        : executor,
    ),
  };

  it("starts on the first executor a Session can start on, not a signed-out one listed first", () => {
    expect(choiceOf({ effort: "", model: "" }, signedOut).executor).toBe(
      "exec-two",
    );
    expect(
      startProblemOf(choiceOf({ effort: "", model: "" }, signedOut), signedOut),
    ).toBeUndefined();
  });

  it("names why the send waits when no executor can start, and when the Node offers none", () => {
    const none: PickerOffer = {
      executors: signedOut.executors.map((executor) => ({
        ...executor,
        unavailable: "Signed out",
      })),
    };
    const choice = choiceOf({ effort: "", model: "" }, none);
    expect(choice.executor).toBe("exec-one");
    expect(startProblemOf(choice, none)).toBe("Executor One: Signed out");
    expect(
      startProblemOf(choiceOf({ effort: "", model: "" }, { executors: [] }), {
        executors: [],
      }),
    ).toBe("No executor is set up on this Node");
  });

  it("names a machine that lacks the chosen executor", () => {
    expect(
      startProblemOf(
        { executor: "exec-one", machine: "builder" },
        WITH_MACHINES,
      ),
    ).toBe("Executor One: Not installed on builder-1");
  });
});
