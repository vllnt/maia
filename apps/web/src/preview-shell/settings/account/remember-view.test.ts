import { describe, expect, it } from "vitest";

import { rememberDays, rememberText } from "./remember-view";

import type { InvocationContext } from "..";

const context = (
  patch: Partial<InvocationContext> = {},
): InvocationContext => ({
  actorId: "actor_local_user",
  principal: { id: "client_a", kind: "client" },
  ...patch,
});

describe("rememberDays", () => {
  it("counts the days from the start to the expiry", () => {
    expect(
      rememberDays(
        context({
          expiresAt: "2027-02-23T09:34:00Z",
          issuedAt: "2026-11-25T09:34:00Z",
        }),
      ),
    ).toBe(90);
  });

  it("rounds a part of a day", () => {
    expect(
      rememberDays(
        context({
          expiresAt: "2026-11-26T21:34:00Z",
          issuedAt: "2026-11-25T09:34:00Z",
        }),
      ),
    ).toBe(2);
  });

  it("gives none without a start, an expiry or a span", () => {
    expect(rememberDays(context())).toBeUndefined();
    expect(
      rememberDays(context({ expiresAt: "2027-01-01T00:00:00Z" })),
    ).toBeUndefined();
    expect(
      rememberDays(
        context({
          expiresAt: "2026-11-25T09:34:00Z",
          issuedAt: "2026-11-25T09:34:00Z",
        }),
      ),
    ).toBeUndefined();
    expect(
      rememberDays(context({ expiresAt: "later", issuedAt: "now" })),
    ).toBeUndefined();
  });
});

describe("rememberText", () => {
  it("tells how long the sign-in stays and warns about a shared computer", () => {
    expect(rememberText(true, 90)).toBe(
      "Your sign-in stays in this browser until it expires (90 days). Turn off on a shared computer.",
    );
  });

  it("leaves the length out when the Node gave none, and says one day in the singular", () => {
    expect(rememberText(true)).toBe(
      "Your sign-in stays in this browser until it expires. Turn off on a shared computer.",
    );
    expect(rememberText(true, 1)).toContain("(1 day)");
  });

  it("tells that the sign-in ends with the tab when off", () => {
    expect(rememberText(false, 90)).toBe(
      "Your sign-in stays in this tab and ends when you close it. Turn on to stay signed in until it expires.",
    );
  });
});
