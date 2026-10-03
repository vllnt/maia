import { describe, expect, it } from "vitest";

import { codexUsageFromResponses } from "./usage.js";

const at = "2026-09-30T12:00:00.000Z";
const chatgpt = {
  account: { email: "dev@example.com", planType: "pro", type: "chatgpt" },
  requiresOpenaiAuth: false,
};

describe("codexUsageFromResponses", () => {
  it("maps the main allowance, plan, email and reset credits", () => {
    const usage = codexUsageFromResponses(
      {
        account: chatgpt,
        rateLimits: {
          rateLimitResetCredits: {
            availableCount: 2,
            credits: [{ expiresAt: 1_800_000_000, status: "available" }],
          },
          rateLimits: {
            limitId: "codex",
            planType: "pro",
            primary: {
              resetsAt: 1_790_000_000,
              usedPercent: 37,
              windowDurationMins: 300,
            },
            secondary: {
              resetsAt: 1_790_500_000,
              usedPercent: 81,
              windowDurationMins: 10_080,
            },
          },
        },
      },
      at,
    );
    expect(usage).toEqual({
      account: { email: "dev@example.com", plan: "pro" },
      checkedAt: at,
      resetCredits: {
        availableCount: 2,
        nextExpiresAt: "2027-01-15T08:00:00.000Z",
      },
      windows: [
        {
          id: "primary",
          kind: "session",
          resetsAt: "2026-09-21T14:13:20.000Z",
          usedPercent: 37,
          windowMinutes: 300,
        },
        {
          id: "secondary",
          kind: "weekly",
          resetsAt: "2026-09-27T09:06:40.000Z",
          usedPercent: 81,
          windowMinutes: 10_080,
        },
      ],
    });
  });

  it("reports a signed-out account and ignores model-specific limits", () => {
    expect(
      codexUsageFromResponses(
        {
          account: JSON.parse('{"account":null,"requiresOpenaiAuth":true}'),
          rateLimits: {},
        },
        at,
      ),
    ).toEqual({
      checkedAt: at,
      unavailable: {
        message: "This Codex account is not signed in.",
        reason: "signed_out",
      },
      windows: [],
    });
    expect(
      codexUsageFromResponses(
        {
          account: chatgpt,
          rateLimits: {
            rateLimits: {
              limitId: "codex-spark",
              primary: { usedPercent: 150 },
            },
          },
        },
        at,
      ).windows,
    ).toEqual([]);
    expect(
      codexUsageFromResponses(
        {
          account: {
            ...chatgpt,
            account: { ...chatgpt.account, planType: "free" },
          },
          rateLimits: {
            rateLimits: { planType: "free", primary: { usedPercent: 150 } },
          },
        },
        at,
      ).windows,
    ).toEqual([
      { id: "primary", kind: "other", usedPercent: 100, windowMinutes: 43_200 },
    ]);
  });

  it("keeps a custom-provider Codex that needs no OpenAI sign-in healthy", () => {
    // The answer a Codex on a custom `model_provider` with an auth helper gives.
    expect(
      codexUsageFromResponses(
        {
          account: JSON.parse('{"account":null,"requiresOpenaiAuth":false}'),
          rateLimits: {
            rateLimits: {
              planType: "pro",
              secondary: { usedPercent: 5, windowDurationMins: 10_080 },
            },
          },
        },
        at,
      ),
    ).toEqual({
      account: { plan: "pro" },
      checkedAt: at,
      windows: [
        {
          id: "secondary",
          kind: "weekly",
          usedPercent: 5,
          windowMinutes: 10_080,
        },
      ],
    });
    expect(
      codexUsageFromResponses(
        {
          account: JSON.parse('{"account":null,"requiresOpenaiAuth":false}'),
          rateLimits: {},
        },
        at,
      ),
    ).toEqual({ account: {}, checkedAt: at, windows: [] });
  });
});
