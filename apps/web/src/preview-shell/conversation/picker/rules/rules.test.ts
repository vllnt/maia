import { describe, expect, it } from "vitest";

import { choiceOf, summaryOf } from "./choice";
import { fieldStepOf } from "./field-keys";
import { SANDBOX } from "./offer";
import { pickerSections, sandboxExitOf } from "./sections";
import {
  NEW_CHOICE,
  OFFER,
  permissionOf,
  sectionsOf,
} from "./testing/offers-fixture";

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
