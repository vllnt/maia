import { describe, expect, it } from "vitest";

import type { Machine, PickerOptions } from "../..";

import { startsOf } from "./fan-out";
import { fieldStepOf, pickerColumnOf } from "./field-keys";
import {
  AUTO,
  chipLabelOf,
  choiceOf,
  choose,
  effortLabel,
  filterSections,
  firstPick,
  FIXED_NOTE,
  MACHINE_FIXED_NOTE,
  metaOf,
  MODEL_SHAPE,
  NEW_ONLY_NOTE,
  NEW_SESSION_WITH,
  NEXT_TURN_NOTE,
  phaseOf,
  type PickerOffer,
  pickerSections,
  SANDBOX,
  sandboxExitOf,
  sessionCreateFieldsOf,
  startProblemOf,
  summaryOf,
  switchOf,
} from "./rules";

const OPTIONS: PickerOptions = {
  executors: [
    {
      efforts: ["low", "medium", "high", "xhigh", "max"],
      glyph: "alpha",
      id: "exec-one",
      label: "Executor One",
      models: ["Model L", "Model M"],
    },
    {
      efforts: ["low", "medium", "high", "ultra"],
      glyph: "beta",
      id: "exec-two",
      label: "Executor Two",
      models: [],
    },
    {
      efforts: [],
      glyph: "gamma",
      id: "exec-three",
      label: "Executor Three",
      models: [],
    },
  ],
};

const STUDIO: Machine = {
  executors: ["exec-one", "exec-two", "exec-three"],
  id: "studio",
  load: 0.25,
  name: "studio-mac",
  online: true,
};

const BUILDER: Machine = {
  executors: ["exec-two"],
  id: "builder",
  load: 0.8,
  name: "builder-1",
  online: true,
};

const SPARE: Machine = {
  executors: ["exec-one"],
  id: "spare",
  load: 0,
  name: "spare-box",
  online: false,
};

const WITH_MACHINES: PickerOptions = {
  ...OPTIONS,
  machines: [STUDIO, BUILDER, SPARE],
};

type SectionId = "effort" | "executor" | "machine" | "model";

const section = (sections: ReturnType<typeof pickerSections>, id: SectionId) =>
  sections.find((candidate) => candidate.id === id);

const values = (sections: ReturnType<typeof pickerSections>, id: SectionId) =>
  section(sections, id)?.items.map((item) => item.value);

describe("phaseOf", () => {
  it("reads a new Session's draft as new and every conversation the Node holds as started, messages or none", () => {
    expect(phaseOf("new")).toBe("new");
    expect(phaseOf("session")).toBe("started");
    expect(phaseOf("project")).toBe("started");
    expect(phaseOf("agent")).toBe("started");
  });
});

describe("effortLabel", () => {
  it("writes sentence case and spells out xhigh", () => {
    expect(effortLabel("medium")).toBe("Medium");
    expect(effortLabel("xhigh")).toBe("Extra high");
    expect(effortLabel("ultra")).toBe("Ultra");
  });
});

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

describe("pickerSections in a new Session", () => {
  const sections = pickerSections({
    choice: { effort: "medium", executor: "exec-one", model: "Model L" },
    options: OPTIONS,
    phase: "new",
  });

  it("lists Executor, Model, Effort and Tools in that order", () => {
    expect(sections.map((candidate) => candidate.id)).toEqual([
      "executor",
      "model",
      "effort",
      "tools",
    ]);
  });

  it("lets every executor be picked and checks the current one", () => {
    const executor = section(sections, "executor");
    expect(executor?.items.map((item) => [item.value, item.checked])).toEqual([
      ["exec-one", true],
      ["exec-two", false],
      ["exec-three", false],
    ]);
    expect(executor?.items.every((item) => !item.disabled)).toBe(true);
    expect(executor?.note).toBeUndefined();
    expect(executor?.switches).toBeUndefined();
  });

  it("offers the effort levels of the chosen executor", () => {
    expect(values(sections, "effort")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(
      section(sections, "effort")?.items.find((item) => item.checked)?.label,
    ).toBe("Medium");
  });

  it.each(["model", "effort"] as const)(
    "enables the %s items without a note",
    (id) => {
      expect(section(sections, id)?.items.every((item) => !item.disabled)).toBe(
        true,
      );
      expect(section(sections, id)?.note).toBeUndefined();
    },
  );

  it("hides the Model section when the executor lists no models", () => {
    const next = pickerSections({
      choice: { effort: "high", executor: "exec-two" },
      options: OPTIONS,
      phase: "new",
    });
    expect(next.map((candidate) => candidate.id)).toEqual([
      "executor",
      "effort",
      "tools",
    ]);
  });

  it("hides the Effort section when the executor defines no levels", () => {
    const next = pickerSections({
      choice: { executor: "exec-three" },
      options: OPTIONS,
      phase: "new",
    });
    expect(next.map((candidate) => candidate.id)).toEqual([
      "executor",
      "tools",
    ]);
  });

  it("keeps a current model outside the list visible and checked", () => {
    const next = pickerSections({
      choice: { executor: "exec-one", model: "Model Z" },
      options: OPTIONS,
      phase: "new",
    });
    expect(values(next, "model")).toEqual(["Model Z", "Model L", "Model M"]);
    expect(section(next, "model")?.items[0]?.checked).toBe(true);
  });
});

describe("pickerSections in a started Session", () => {
  const choice = { effort: "high", executor: "exec-one", model: "Model L" };

  it("fixes the executor and offers New Session with the others", () => {
    const executor = section(
      pickerSections({ choice, options: OPTIONS, phase: "started" }),
      "executor",
    );
    expect(executor?.items).toEqual([
      {
        checked: true,
        disabled: true,
        executorId: "exec-one",
        label: "Executor One",
        value: "exec-one",
      },
    ]);
    expect(executor?.note).toBe(FIXED_NOTE);
    expect(executor?.switches?.label).toBe(NEW_SESSION_WITH);
    expect(executor?.switches?.items.map((item) => item.value)).toEqual([
      "exec-two",
      "exec-three",
    ]);
    expect(executor?.switches?.items.every((item) => !item.disabled)).toBe(
      true,
    );
  });

  it("keeps the effort read-only with the reason when the data marks it unchangeable", () => {
    const sections = pickerSections({
      choice,
      options: OPTIONS,
      phase: "started",
    });
    const effort = section(sections, "effort");
    expect(effort?.items.every((item) => item.disabled)).toBe(true);
    expect(effort?.note).toBe(NEW_ONLY_NOTE);
    expect(effort?.switches).toBeUndefined();
  });

  it("fixes the model and offers the others as a switch", () => {
    const model = section(
      pickerSections({ choice, options: OPTIONS, phase: "started" }),
      "model",
    );
    expect(
      model?.items.map(({ checked, disabled, value }) => [
        value,
        checked,
        disabled,
      ]),
    ).toEqual([["Model L", true, true]]);
    expect(model?.note).toBe(FIXED_NOTE);
    expect(model?.switches?.label).toBe(NEW_SESSION_WITH);
    expect(
      model?.switches?.items.some(({ value }) => value === "Model L"),
    ).toBe(false);
    expect(model?.switches?.items.every(({ disabled }) => !disabled)).toBe(
      true,
    );
    expect(switchOf("model", "Model S")).toEqual({ model: "Model S" });
    expect(switchOf("executor", "exec-two")).toEqual({ executor: "exec-two" });
  });

  it("enables only what the data marks changeable", () => {
    const sections = pickerSections({
      changeable: { effort: true },
      choice,
      options: OPTIONS,
      phase: "started",
    });
    expect(
      section(sections, "effort")?.items.every((item) => !item.disabled),
    ).toBe(true);
    expect(section(sections, "effort")?.note).toBe(NEXT_TURN_NOTE);
    expect(
      section(sections, "model")?.items.every((item) => item.disabled),
    ).toBe(true);
    expect(section(sections, "model")?.note).toBe(FIXED_NOTE);
  });

  it("changes a running Session's model in place from its next turn, with no Default to pick", () => {
    const model = section(
      pickerSections({
        changeable: { effort: true, model: true },
        choice: { ...choice, executor: "exec-any", model: "model-a" },
        options: {
          executors: [
            {
              anyModel: true,
              efforts: ["low", "high"],
              glyph: "alpha",
              id: "exec-any",
              label: "Exec Any",
              models: ["model-a", "model-b"],
            },
          ],
        },
        phase: "started",
      }),
      "model",
    );
    expect(model?.note).toBe(NEXT_TURN_NOTE);
    expect(model?.switches).toBeUndefined();
    expect(
      model?.items.map(({ checked, disabled, value }) => [
        value,
        checked,
        disabled,
      ]),
    ).toEqual([
      ["model-a", true, false],
      ["model-b", false, false],
    ]);
  });

  it("names an executor missing from the options by its id", () => {
    const executor = section(
      pickerSections({
        choice: { executor: "unlisted" },
        options: OPTIONS,
        phase: "started",
      }),
      "executor",
    );
    expect(executor?.items[0]?.label).toBe("unlisted");
    expect(executor?.items[0]?.executorId).toBe("unlisted");
  });
});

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

const OFFER: PickerOffer = {
  executors: [
    {
      connectionId: "conn-one",
      efforts: ["low", "medium", "high"],
      glyph: "alpha",
      id: "exec-one",
      label: "Executor One",
      models: ["model-a", "model-b", "other-c"],
      permissions: ["default", "plan"],
    },
    {
      efforts: ["low", "medium"],
      glyph: "beta",
      id: "exec-two",
      label: "Executor Two",
      models: [],
      unavailable: "Signed out",
    },
    {
      connectionId: "conn-gateway",
      connectionOnly: true,
      efforts: [],
      glyph: "gamma",
      id: "gateway",
      label: "AI gateway",
      models: ["gw-model"],
    },
  ],
  machines: [
    { ...STUDIO, executors: ["exec-one"], loadUnknown: true },
    {
      ...BUILDER,
      loadUnknown: true,
      reason: "The Node cannot start a Session on another machine yet",
    },
  ],
  worktrees: true,
};

const NEW_CHOICE = { effort: "medium", executor: "exec-one", model: "model-a" };

const sectionsOf = (choice: Parameters<typeof choose>[0]) =>
  pickerSections({ choice, options: OFFER, phase: "new" });

const permissionOf = (choice: Parameters<typeof choose>[0]) =>
  sectionsOf(choice).find(({ id }) => id === "permission");

describe("leaving the Maia sandbox", () => {
  const pick = { kind: "permission" as const, value: "plan" };
  const press = {
    altKey: true,
    code: "KeyP",
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
  };

  it("marks each host mode as leaving the sandbox, and says what it means", () => {
    expect(
      permissionOf(NEW_CHOICE)?.items.find(({ value }) => value === "plan"),
    ).toMatchObject({
      leavesSandbox: true,
      reason: "Leaves the sandbox: runs as you on this machine",
    });
  });

  it("asks before a pick leaves the sandbox, and not once the Session is outside it or going back", () => {
    expect(sandboxExitOf(pick, sectionsOf(NEW_CHOICE))?.label).toBe(
      "Plan only",
    );
    const outside = { ...NEW_CHOICE, permission: "default" };
    expect(sandboxExitOf(pick, sectionsOf(outside))).toBeUndefined();
    expect(
      sandboxExitOf(
        { kind: "permission", value: SANDBOX },
        sectionsOf(outside),
      ),
    ).toBeUndefined();
    expect(
      sandboxExitOf({ kind: "effort", value: "high" }, sectionsOf(NEW_CHOICE)),
    ).toBeUndefined();
  });

  it("never leaves the sandbox from the Alt P chord, which only steps back into it", () => {
    expect(fieldStepOf(press, sectionsOf(NEW_CHOICE))).toBeUndefined();
    expect(
      fieldStepOf(press, sectionsOf({ ...NEW_CHOICE, permission: "default" })),
    ).toEqual({ kind: "permission", value: SANDBOX });
  });

  it("marks the summary while a new Session runs on the host, never in a worktree", () => {
    expect(
      summaryOf({ ...NEW_CHOICE, permission: "default" }, OFFER).hostMode,
    ).toBe("Ask for each tool");
    expect(summaryOf(NEW_CHOICE, OFFER).hostMode).toBeUndefined();
    expect(
      summaryOf(
        { ...NEW_CHOICE, checkout: "worktree", permission: "default" },
        OFFER,
      ).hostMode,
    ).toBeUndefined();
  });

  it("shows a started Session's host authority as the Node gives it, read-only", () => {
    const host = choiceOf(
      {
        containment: "none",
        effort: "",
        executor: "exec-one",
        model: "",
        permission: "plan",
      },
      OFFER,
    );
    expect(summaryOf(host, OFFER)).toMatchObject({
      hostMode: "Plan only",
    });
    const vendorDefault = choiceOf(
      { containment: "none", effort: "", executor: "exec-one", model: "" },
      OFFER,
    );
    expect(summaryOf(vendorDefault, OFFER).hostMode).toBe("Vendor default");
    expect(
      pickerSections({ choice: host, options: OFFER, phase: "started" }).some(
        ({ id }) => id === "permission",
      ),
    ).toBe(false);
    // A permission without the Node's containment is no host Session.
    expect(
      choiceOf(
        { effort: "", executor: "exec-one", model: "", permission: "plan" },
        OFFER,
      ).permission,
    ).toBeUndefined();
  });
});

describe("the Node's offer", () => {
  it("lists an executor no Session can start on, disabled with the Node's reason", () => {
    const executor = sectionsOf(NEW_CHOICE).find(({ id }) => id === "executor");
    expect(
      executor?.items.find(({ value }) => value === "exec-two"),
    ).toMatchObject({ disabled: true, reason: "Signed out" });
  });

  it("shows a startable executor's status under it, in its tone, and the reason in the status tone when it cannot start", () => {
    const statuses = {
      ["exec-one"]: { label: "Update available", tone: "needs-you" },
      ["exec-two"]: { label: "Signed out", tone: "broken" },
    } as const;
    const executor = pickerSections({
      choice: NEW_CHOICE,
      options: {
        ...OFFER,
        executors: OFFER.executors.map((offer) =>
          offer.id in statuses
            ? { ...offer, status: statuses[offer.id as keyof typeof statuses] }
            : offer,
        ),
      },
      phase: "new",
    }).find(({ id }) => id === "executor");
    expect(
      executor?.items.map(({ disabled, reason, tone, value }) => [
        value,
        disabled,
        reason,
        tone,
      ]),
    ).toEqual([
      ["exec-one", false, "Update available", "needs-you"],
      ["exec-two", true, "Signed out", "broken"],
      ["gateway", false, undefined, undefined],
    ]);
  });

  it("disables an online machine the Node cannot place a Session on, with why", () => {
    const machine = sectionsOf(NEW_CHOICE).find(({ id }) => id === "machine");
    expect(
      machine?.items.find(({ value }) => value === "builder"),
    ).toMatchObject({
      disabled: true,
      reason: "The Node cannot start a Session on another machine yet",
    });
  });

  it("offers the sandbox first, then the executor's vendor modes, for a new Session only", () => {
    const permission = sectionsOf(NEW_CHOICE).find(
      ({ id }) => id === "permission",
    );
    expect(
      permission?.items.map(({ checked, value }) => [value, checked]),
    ).toEqual([
      [SANDBOX, true],
      ["default", false],
      ["plan", false],
    ]);
    expect(
      pickerSections({
        choice: NEW_CHOICE,
        options: OFFER,
        phase: "started",
      }).some(({ id }) => id === "permission" || id === "checkout"),
    ).toBe(false);
  });

  it("offers this checkout or a new worktree, which keeps to the Maia sandbox", () => {
    const checkout = sectionsOf(NEW_CHOICE).find(({ id }) => id === "checkout");
    expect(
      checkout?.items.map(({ checked, value }) => [value, checked]),
    ).toEqual([
      ["local", true],
      ["worktree", false],
    ]);
    expect(
      choose(NEW_CHOICE, OFFER, { kind: "checkout", value: "worktree" }),
    ).toMatchObject({
      checkout: "worktree",
    });
    expect(checkout?.label).toBe("Run in");
    const planned = { ...NEW_CHOICE, permission: "plan" };
    const moved = choose(planned, OFFER, {
      kind: "checkout",
      value: "worktree",
    });
    expect(moved.permission).toBeUndefined();
    const permission = sectionsOf(moved).find(({ id }) => id === "permission");
    expect(
      permission?.items.map(({ disabled, value }) => [value, disabled]),
    ).toEqual([
      ["sandbox", false],
      ["default", true],
      ["plan", true],
    ]);
  });

  it("keeps the typed base and branch, and an empty field clears its value", () => {
    const typed = choose(
      choose(NEW_CHOICE, OFFER, { kind: "baseRef", value: "main" }),
      OFFER,
      { kind: "branch", value: "maia/fix-login" },
    );
    expect(typed).toMatchObject({ baseRef: "main", branch: "maia/fix-login" });
    expect(
      choose(typed, OFFER, { kind: "baseRef", value: "" }).baseRef,
    ).toBeUndefined();
    expect(
      choose(typed, OFFER, { kind: "executor", value: "exec-one" }),
    ).toMatchObject({ baseRef: "main", branch: "maia/fix-login" });
  });

  it("drops a permission mode the next executor does not define, and the sandbox clears it", () => {
    const planned = choose(NEW_CHOICE, OFFER, {
      kind: "permission",
      value: "plan",
    });
    expect(planned.permission).toBe("plan");
    expect(
      choose(planned, OFFER, { kind: "permission", value: SANDBOX }).permission,
    ).toBeUndefined();
    expect(
      choose(planned, OFFER, { kind: "executor", value: "gateway" }).permission,
    ).toBeUndefined();
  });
});

describe("filterSections", () => {
  it("keeps the items whose label or value match, and drops empty sections", () => {
    const shown = filterSections(sectionsOf(NEW_CHOICE), "MODEL-");
    expect(shown.map(({ id }) => id)).toEqual(["model"]);
    expect(shown[0]?.items.map(({ value }) => value)).toEqual([
      "model-a",
      "model-b",
    ]);
  });

  it("keeps everything for an empty filter, and Enter picks the first enabled match", () => {
    const sections = sectionsOf(NEW_CHOICE);
    expect(filterSections(sections, "  ")).toBe(sections);
    expect(firstPick(filterSections(sections, "executor"))).toEqual({
      kind: "executor",
      value: "exec-one",
    });
    expect(firstPick(filterSections(sections, "nothing"))).toBeUndefined();
  });
});

describe("sessionCreateFieldsOf", () => {
  it("sends the executor, its Connection, model and effort", () => {
    expect(sessionCreateFieldsOf(NEW_CHOICE, OFFER)).toEqual({
      connectionId: "conn-one",
      effort: "medium",
      executor: "exec-one",
      model: "model-a",
    });
  });

  it("asks for host authority with a permission mode in this checkout", () => {
    expect(
      sessionCreateFieldsOf({ ...NEW_CHOICE, permission: "plan" }, OFFER),
    ).toMatchObject({ hostAuthority: true, permission: "plan" });
  });

  it("drops an effort or permission mode the protocol does not name", () => {
    const odd: PickerOffer = {
      executors: [
        {
          connectionId: "conn-one",
          efforts: ["medium", "turbo"],
          glyph: "alpha",
          id: "exec-one",
          label: "Executor One",
          models: [],
          permissions: ["plan", "anything"],
        },
      ],
    };
    const fields = sessionCreateFieldsOf(
      { effort: "turbo", executor: "exec-one", permission: "anything" },
      odd,
    );
    expect(fields.effort).toBeUndefined();
    expect(fields.permission).toBeUndefined();
    expect(fields.hostAuthority).toBeUndefined();
  });

  it("sends a worktree from HEAD or the typed base, never with host authority", () => {
    const fields = sessionCreateFieldsOf(
      { ...NEW_CHOICE, checkout: "worktree", permission: "plan" },
      OFFER,
    );
    expect(fields.worktree).toEqual({ baseRef: "HEAD" });
    expect(fields.hostAuthority).toBeUndefined();
    expect(fields.permission).toBeUndefined();
    expect(
      sessionCreateFieldsOf(
        {
          ...NEW_CHOICE,
          baseRef: "main",
          branch: "maia/fix-login",
          checkout: "worktree",
        },
        OFFER,
      ).worktree,
    ).toEqual({ baseRef: "main", branch: "maia/fix-login" });
  });

  it("names only the Connection of a gateway, and never a model without a Connection", () => {
    expect(
      sessionCreateFieldsOf({ executor: "gateway", model: "gw-model" }, OFFER),
    ).toEqual({ connectionId: "conn-gateway", model: "gw-model" });
    expect(
      sessionCreateFieldsOf({ executor: "exec-two", model: "x" }, OFFER),
    ).toEqual({ executor: "exec-two" });
  });
});

describe("fan-out", () => {
  const fanned = choose(NEW_CHOICE, OFFER, {
    kind: "fanOut",
    value: "gateway",
  });

  it("offers the other executors of a new Session where worktrees are offered", () => {
    const section = sectionsOf(NEW_CHOICE).find(({ id }) => id === "fanOut");
    expect(section?.items.map(({ value }) => value)).toEqual([
      "exec-two",
      "gateway",
    ]);
    expect(section?.items[0]).toMatchObject({ disabled: true });
    expect(
      pickerSections({
        choice: NEW_CHOICE,
        options: { ...OFFER, worktrees: false },
        phase: "new",
      }).some(({ id }) => id === "fanOut"),
    ).toBe(false);
  });

  it("puts every Session in a worktree, and leaves it with the executor or this checkout", () => {
    expect(
      choose({ ...NEW_CHOICE, permission: "plan" }, OFFER, {
        kind: "fanOut",
        value: "gateway",
      }),
    ).toMatchObject({ checkout: "worktree", fanOut: ["gateway"] });
    expect(fanned.permission).toBeUndefined();
    expect(
      choose(fanned, OFFER, { kind: "fanOut", value: "gateway" }).fanOut,
    ).toBeUndefined();
    expect(
      choose(fanned, OFFER, { kind: "executor", value: "gateway" }).fanOut,
    ).toBeUndefined();
    expect(
      choose(fanned, OFFER, { kind: "checkout", value: "local" }).fanOut,
    ).toBeUndefined();
  });

  it("starts one Session per executor, each with what that executor offers", () => {
    expect(
      startsOf(
        { ...fanned, branch: "maia/fix", fanOut: ["gateway", "exec-two"] },
        OFFER,
      ),
    ).toEqual([
      {
        connectionId: "conn-one",
        effort: "medium",
        executor: "exec-one",
        model: "model-a",
        worktree: { baseRef: "HEAD", branch: "maia/fix" },
      },
      {
        connectionId: "conn-gateway",
        model: "gw-model",
        worktree: { baseRef: "HEAD", branch: "maia/fix-gateway" },
      },
    ]);
    expect(startsOf(NEW_CHOICE, OFFER)).toHaveLength(1);
  });
});

const chord = (code: string, shiftKey = false) => ({
  altKey: true,
  code,
  ctrlKey: false,
  metaKey: false,
  shiftKey,
});

describe("field keys", () => {
  it("steps a field to its next item, wrapping, and back with Shift", () => {
    const sections = sectionsOf(NEW_CHOICE);
    expect(fieldStepOf(chord("KeyW"), sections)).toEqual({
      kind: "checkout",
      value: "worktree",
    });
    expect(fieldStepOf(chord("KeyW", true), sections)).toEqual({
      kind: "checkout",
      value: "worktree",
    });
    expect(
      fieldStepOf(
        chord("KeyW"),
        sectionsOf({ ...NEW_CHOICE, checkout: "worktree" }),
      ),
    ).toEqual({ kind: "checkout", value: "local" });
  });

  it("opens the picker at the model or effort column with Alt M or Alt E, which step nothing", () => {
    const sections = sectionsOf(NEW_CHOICE);
    expect(pickerColumnOf(chord("KeyM"))).toBe("model");
    expect(pickerColumnOf(chord("KeyE", true))).toBe("effort");
    expect(pickerColumnOf(chord("KeyX"))).toBeUndefined();
    expect(pickerColumnOf({ ...chord("KeyM"), metaKey: true })).toBeUndefined();
    expect(pickerColumnOf({ ...chord("KeyE"), altKey: false })).toBeUndefined();
    expect(fieldStepOf(chord("KeyM"), sections)).toBeUndefined();
    expect(fieldStepOf(chord("KeyE"), sections)).toBeUndefined();
  });

  it("skips what cannot be picked and ignores other chords", () => {
    expect(fieldStepOf(chord("KeyX"), sectionsOf(NEW_CHOICE))).toEqual({
      kind: "executor",
      value: "gateway",
    });
    expect(
      fieldStepOf({ ...chord("KeyE"), altKey: false }, sectionsOf(NEW_CHOICE)),
    ).toBeUndefined();
    expect(
      fieldStepOf({ ...chord("KeyE"), metaKey: true }, sectionsOf(NEW_CHOICE)),
    ).toBeUndefined();
    expect(fieldStepOf(chord("KeyQ"), sectionsOf(NEW_CHOICE))).toBeUndefined();
  });
});

/** The Model section of a started Claude Code Session on `model`, or on its Default. */
const startedModel = (options: PickerOffer, model?: string) =>
  section(
    pickerSections({
      choice: {
        executor: "claude-code",
        ...(model === undefined ? {} : { model }),
      },
      options,
      phase: "started",
    }),
    "model",
  );

describe("a vendor executor's models (a CLI default and any model id)", () => {
  const VENDOR: PickerOffer = {
    executors: [
      {
        anyModel: true,
        connectionId: "connection_claude",
        efforts: ["low", "medium", "high"],
        glyph: "alpha",
        id: "claude-code",
        label: "Claude Code",
        models: ["opus", "sonnet", "haiku"],
      },
      {
        anyModel: true,
        connectionId: "connection_codex",
        efforts: ["low", "medium"],
        glyph: "beta",
        id: "codex-cli",
        label: "Codex CLI",
        models: [],
      },
    ],
  };
  const modelOf = (choice: Parameters<typeof pickerSections>[0]["choice"]) =>
    section(pickerSections({ choice, options: VENDOR, phase: "new" }), "model");

  it("starts the Model section with Default, checked while the Session names no model", () => {
    expect(
      modelOf({ executor: "claude-code" })?.items.map(
        ({ checked, label, value }) => [label, value, checked],
      ),
    ).toEqual([
      ["Default", "", true],
      ["opus", "opus", false],
      ["sonnet", "sonnet", false],
      ["haiku", "haiku", false],
    ]);
  });

  it("shows Default for an executor that lists no models, so a typed model has a home", () => {
    expect(
      modelOf({ executor: "codex-cli" })?.items.map(({ label }) => label),
    ).toEqual(["Default"]);
    expect(
      modelOf({ executor: "codex-cli", model: "gpt-typed" })?.items.map(
        ({ checked, value }) => [value, checked],
      ),
    ).toEqual([
      ["gpt-typed", true],
      ["", false],
    ]);
  });

  it("offers Other model on a new Session, holding a typed model the list lacks, and none on a started one", () => {
    expect(modelOf({ executor: "claude-code" })?.other).toEqual({ value: "" });
    expect(
      modelOf({ executor: "claude-code", model: "sonnet" })?.other,
    ).toEqual({ value: "" });
    expect(
      modelOf({ executor: "claude-code", model: "claude-typed-1" })?.other,
    ).toEqual({ value: "claude-typed-1" });
    expect(startedModel(VENDOR)?.other).toBeUndefined();
    expect(
      section(
        pickerSections({
          choice: { executor: "exec-one", model: "Model L" },
          options: OPTIONS,
          phase: "new",
        }),
        "model",
      )?.other,
    ).toBeUndefined();
  });

  it("holds the start while a typed model has the wrong shape, and says why", () => {
    const typed = { executor: "claude-code", model: "two words" };
    expect(modelOf(typed)?.other?.problem).toBe(MODEL_SHAPE);
    expect(startProblemOf(typed, VENDOR)).toBe(`Model: ${MODEL_SHAPE}`);
    expect(
      startProblemOf({ executor: "claude-code", model: "opus" }, VENDOR),
    ).toBeUndefined();
  });

  it("moves to a vendor executor on its Default, and Default drops the model", () => {
    const moved = choose({ executor: "claude-code", model: "opus" }, VENDOR, {
      kind: "executor",
      value: "codex-cli",
    });
    expect(moved.model).toBeUndefined();
    expect(
      choose({ executor: "claude-code", model: "opus" }, VENDOR, {
        kind: "model",
        value: "",
      }),
    ).toEqual({ executor: "claude-code" });
  });

  it("sends a picked or typed model with the executor and its account, and none for Default", () => {
    expect(
      sessionCreateFieldsOf(
        { executor: "claude-code", model: "sonnet" },
        VENDOR,
      ),
    ).toEqual({
      connectionId: "connection_claude",
      executor: "claude-code",
      model: "sonnet",
    });
    expect(sessionCreateFieldsOf({ executor: "claude-code" }, VENDOR)).toEqual({
      connectionId: "connection_claude",
      executor: "claude-code",
    });
  });

  it("offers New Session with each listed model on a started Session, never Default and never the one it runs", () => {
    const onDefault = startedModel(VENDOR);
    expect(
      onDefault?.items.map(({ checked, disabled, label }) => [
        label,
        checked,
        disabled,
      ]),
    ).toEqual([["Default", true, true]]);
    expect(onDefault?.switches?.items.map(({ value }) => value)).toEqual([
      "opus",
      "sonnet",
      "haiku",
    ]);
    expect(
      startedModel(VENDOR, "opus")?.switches?.items.map(({ value }) => value),
    ).toEqual(["sonnet", "haiku"]);
  });
});

describe("the Node's model names and efforts", () => {
  const CODEX: PickerOffer = {
    executors: [
      {
        anyModel: true,
        connectionId: "conn-codex",
        efforts: ["low", "medium", "high", "xhigh"],
        glyph: "beta",
        id: "codex",
        label: "Codex",
        modelFacts: new Map([
          [
            "gpt-large",
            {
              defaultEffort: "high",
              efforts: ["medium", "high", "xhigh"],
              name: "GPT Large 5.5",
            },
          ],
          ["gpt-none", { efforts: [], name: "GPT None" }],
          ["gpt-small", { efforts: ["low", "medium"], name: "GPT Small" }],
        ]),
        models: ["gpt-large", "gpt-small", "gpt-plain"],
      },
    ],
  };
  const sectionsFor = (choice: Parameters<typeof choose>[0]) =>
    pickerSections({ choice, options: CODEX, phase: "new" });
  const items = (
    choice: Parameters<typeof choose>[0],
    id: "effort" | "model",
  ) =>
    section(sectionsFor(choice), id)?.items.map(({ label, reason }) =>
      reason === undefined ? label : `${label} (${reason})`,
    );

  it("names each model as the Node does, and its id where the Node gives no name", () => {
    expect(items({ executor: "codex" }, "model")).toEqual([
      "Default",
      "GPT Large 5.5",
      "GPT Small",
      "gpt-plain",
    ]);
  });

  it("offers the efforts the model takes, its default marked, else every level the harness defines", () => {
    expect(
      items({ executor: "codex", model: "gpt-none" }, "effort"),
    ).toBeUndefined();
    expect(items({ executor: "codex", model: "gpt-large" }, "effort")).toEqual([
      "Medium",
      "High (Default)",
      "Extra high",
    ]);
    expect(items({ executor: "codex", model: "gpt-small" }, "effort")).toEqual([
      "Low",
      "Medium",
    ]);
    expect(items({ executor: "codex", model: "gpt-plain" }, "effort")).toEqual([
      "Low",
      "Medium",
      "High",
      "Extra high",
    ]);
    expect(
      section(
        sectionsFor({ executor: "codex", model: "gpt-large" }),
        "effort",
      )?.items.find(({ checked }) => checked)?.value,
    ).toBe("high");
  });

  it("reads the chip as the model's name and the effort, or the default level when none is chosen", () => {
    const chip = (choice: Parameters<typeof choose>[0]) =>
      chipLabelOf(summaryOf(choice, CODEX));
    expect(
      chip({ effort: "xhigh", executor: "codex", model: "gpt-large" }),
    ).toBe("GPT Large 5.5 · Extra high");
    expect(chip({ executor: "codex", model: "gpt-large" })).toBe(
      "GPT Large 5.5 · High",
    );
    expect(chip({ executor: "codex", model: "gpt-plain" })).toBe(
      "gpt-plain · Default effort",
    );
    expect(chip({ executor: "codex" })).toBe("Default model · Default effort");
    expect(chipLabelOf(summaryOf({ executor: "exec-three" }, OPTIONS))).toBe(
      "Executor Three",
    );
  });

  it("drops an effort the new model does not take, and sends only what the model takes", () => {
    const large = { effort: "xhigh", executor: "codex", model: "gpt-large" };
    const small = choose(large, CODEX, { kind: "model", value: "gpt-small" });
    expect(small).toEqual({ executor: "codex", model: "gpt-small" });
    expect(
      choose({ ...large, effort: "medium" }, CODEX, {
        kind: "model",
        value: "gpt-small",
      }).effort,
    ).toBe("medium");
    expect(
      sessionCreateFieldsOf(
        { effort: "low", executor: "codex", model: "gpt-large" },
        CODEX,
      ).effort,
    ).toBeUndefined();
  });
});

describe("the tool set a new Session starts with", () => {
  const CODEX = "codex-cli";
  const vendorOffer: PickerOffer = {
    executors: [
      ...OFFER.executors,
      {
        efforts: [],
        glyph: "beta",
        id: CODEX,
        label: "Codex",
        models: [],
        permissions: ["default", "plan"],
      },
    ],
    mcpServers: ["echo", "docs"],
  };
  const sections = (choice: Parameters<typeof choose>[0]) =>
    pickerSections({ choice, options: vendorOffer, phase: "new" });
  const pick = (
    choice: Parameters<typeof choose>[0],
    kind: "mcp" | "tools",
    value: string,
  ) => choose(choice, vendorOffer, { kind, value });

  it("offers every tool group but core, and MCP servers for a vendor CLI alone", () => {
    const tools = sections(NEW_CHOICE).find(({ id }) => id === "tools");
    expect(tools?.items.map(({ value }) => value)).not.toContain("core");
    expect(tools?.items.map(({ value }) => value)).toContain("board");
    expect(sections(NEW_CHOICE).some(({ id }) => id === "mcp")).toBe(false);
    const vendor = { executor: CODEX };
    expect(
      sections(vendor)
        .find(({ id }) => id === "mcp")
        ?.items.map(({ value }) => value),
    ).toEqual(["echo", "docs"]);
    expect(
      pickerSections({
        choice: vendor,
        options: { executors: vendorOffer.executors },
        phase: "new",
      }).some(({ id }) => id === "mcp"),
    ).toBe(false);
  });

  it("shows neither set on a started Session", () => {
    expect(
      pickerSections({
        choice: { executor: CODEX },
        options: vendorOffer,
        phase: "started",
      }).filter(({ id }) => id === "mcp" || id === "tools"),
    ).toEqual([]);
  });

  it("offers an explicit reset when the started Session inherits its model and effort", () => {
    const started = pickerSections({
      changeable: { effort: true },
      choice: { executor: CODEX },
      options: vendorOffer,
      phase: "started",
    });
    expect(section(started, "effort")?.items).toMatchObject([
      { label: "Use model default", value: "model-default" },
    ]);
  });

  it("drops selected MCP servers on leaving the sandbox and disables their picks under host authority", () => {
    const host = choose(
      { executor: CODEX, mcpServers: ["echo"] },
      vendorOffer,
      { kind: "permission", value: "plan" },
    );
    expect(host).toEqual({ executor: CODEX, permission: "plan" });
    const mcp = sections(host).find(({ id }) => id === "mcp");
    expect(mcp?.note).toBe("MCP servers need the Maia sandbox");
    expect(mcp?.items.every(({ disabled }) => disabled)).toBe(true);
    expect(
      sessionCreateFieldsOf({ ...host, mcpServers: ["echo"] }, vendorOffer),
    ).toEqual({ executor: CODEX, hostAuthority: true, permission: "plan" });
    expect(
      sessionCreateFieldsOf(
        { ...host, checkout: "worktree", mcpServers: ["echo"] },
        vendorOffer,
      ).mcpServers,
    ).toEqual(["echo"]);
  });

  it("toggles each value, and an empty set leaves the choice", () => {
    const one = pick({ executor: CODEX }, "tools", "board");
    const two = pick(pick(one, "tools", "mailbox"), "mcp", "echo");
    expect(two).toEqual({
      executor: CODEX,
      mcpServers: ["echo"],
      tools: ["board", "mailbox"],
    });
    expect(
      sections(two)
        .find(({ id }) => id === "tools")
        ?.items.filter(({ checked }) => checked)
        .map(({ value }) => value),
    ).toEqual(["board", "mailbox"]);
    expect(pick(one, "tools", "board")).toEqual({ executor: CODEX });
  });

  it("sends the set to session.create, and MCP servers only to a vendor CLI the Node still lists them for", () => {
    expect(
      sessionCreateFieldsOf(
        { executor: CODEX, mcpServers: ["echo", "gone"], tools: ["board"] },
        vendorOffer,
      ),
    ).toEqual({ executor: CODEX, mcpServers: ["echo"], tools: ["board"] });
    expect(
      sessionCreateFieldsOf(
        { ...NEW_CHOICE, mcpServers: ["echo"], tools: ["board"] },
        vendorOffer,
      ),
    ).toEqual({
      ...sessionCreateFieldsOf(NEW_CHOICE, OFFER),
      tools: ["board"],
    });
  });
});
