import { describe, expect, it } from "vitest";

import type { PickerOffer } from "../offer";
import { NEW_CHOICE, OFFER } from "../testing/offers-fixture";

import { sessionCreateFieldsOf } from "./session-create";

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
