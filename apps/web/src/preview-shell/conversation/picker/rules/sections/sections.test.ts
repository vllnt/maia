import { describe, expect, it } from "vitest";

import { choose } from "../choice";
import {
  FIXED_NOTE,
  NEW_ONLY_NOTE,
  NEW_SESSION_WITH,
  NEXT_TURN_NOTE,
  SANDBOX,
} from "../offer";
import {
  NEW_CHOICE,
  OFFER,
  OPTIONS,
  section,
  sectionsOf,
  values,
} from "../testing/offers-fixture";

import { pickerSections } from "./sections";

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
