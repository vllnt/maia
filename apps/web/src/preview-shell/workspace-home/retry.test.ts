import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";
import { describe, expect, it } from "vitest";

import { RETRY_METHOD, retryPlanOf } from "./retry";

describe("a failed row's Retry", () => {
  it("finds no paired operation that runs a failed turn again; wire it into Retry when one appears", () => {
    const paired = MAIA_FEATURE_OPERATIONS.filter(
      ({ method, projections }) =>
        projections.paired && RETRY_METHOD.test(method),
    ).map(({ method }) => method);
    expect(paired).toEqual([]);
  });

  it("knows session.resume restarts a runtime and is not a retry", () => {
    expect(RETRY_METHOD.test("session.resume")).toBe(false);
    expect(RETRY_METHOD.test("turn.retry")).toBe(true);
    expect(RETRY_METHOD.test("turn.resubmit")).toBe(true);
  });

  it("opens the Session with a retry message naming the error, never a sent turn", () => {
    expect(
      retryPlanOf({
        failure: "Rate limit reached",
        line: "Rate limit reached",
      }),
    ).toEqual({
      draft: "Try the last step again. It stopped on: Rate limit reached",
      kind: "open-prefilled",
    });
    expect(retryPlanOf({ line: "" })).toEqual({
      draft: "Try the last step again.",
      kind: "open-prefilled",
    });
  });

  it("drafts nothing for a Session the Node stopped recovering: its resume carries it on", () => {
    expect(retryPlanOf({ line: "Recovery stopped" })).toEqual({
      kind: "open-prefilled",
    });
  });
});
