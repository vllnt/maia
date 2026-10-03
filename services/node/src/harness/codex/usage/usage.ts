import { type ConnectionUsage, connectionUsageSchema } from "@maiaos/protocol";
import { Schema } from "effect";

const SESSION_MINUTES = 5 * 60;
const WEEK_MINUTES = 7 * 24 * 60;
const MONTH_MINUTES = 30 * 24 * 60;

const windowSchema = Schema.Struct({
  resetsAt: Schema.optional(Schema.NullOr(Schema.Number)),
  usedPercent: Schema.Number,
  windowDurationMins: Schema.optional(Schema.NullOr(Schema.Number)),
});
const rateLimitsSchema = Schema.Struct({
  rateLimitResetCredits: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        availableCount: Schema.Number,
        credits: Schema.optional(
          Schema.NullOr(
            Schema.Array(
              Schema.Struct({
                expiresAt: Schema.optional(Schema.NullOr(Schema.Number)),
              }),
            ),
          ),
        ),
      }),
    ),
  ),
  rateLimits: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        limitId: Schema.optional(Schema.NullOr(Schema.String)),
        planType: Schema.optional(Schema.NullOr(Schema.String)),
        primary: Schema.optional(Schema.NullOr(windowSchema)),
        secondary: Schema.optional(Schema.NullOr(windowSchema)),
      }),
    ),
  ),
});
const accountSchema = Schema.Struct({
  account: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        email: Schema.optional(Schema.NullOr(Schema.String)),
        planType: Schema.optional(Schema.NullOr(Schema.String)),
        type: Schema.String,
      }),
    ),
  ),
  requiresOpenaiAuth: Schema.Boolean,
});
const decodeRateLimits = Schema.decodeUnknownSync(rateLimitsSchema, {
  onExcessProperty: "ignore",
});
const decodeAccount = Schema.decodeUnknownSync(accountSchema, {
  onExcessProperty: "ignore",
});

const isoFromSeconds = (value: null | number | undefined) =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? new Date(value * 1000).toISOString()
    : undefined;

const clampPercent = (value: number): number =>
  Math.min(100, Math.max(0, Math.round(value * 10) / 10));

type Window = typeof windowSchema.Type;

const windowKind = (minutes: number): "other" | "session" | "weekly" => {
  if (minutes >= MONTH_MINUTES) return "other";
  return minutes >= WEEK_MINUTES ? "weekly" : "session";
};

const usageWindow = (
  id: string,
  window: Window,
  fallbackMinutes: number,
): ConnectionUsage["windows"][number] => {
  const minutes = window.windowDurationMins ?? fallbackMinutes;
  const resetsAt = isoFromSeconds(window.resetsAt);
  return {
    id,
    kind: windowKind(minutes),
    ...(resetsAt === undefined ? {} : { resetsAt }),
    usedPercent: clampPercent(window.usedPercent),
    windowMinutes: Math.max(1, Math.round(minutes)),
  };
};

const unavailableAccount = (checkedAt: string): ConnectionUsage =>
  connectionUsageSchema.parse({
    checkedAt,
    unavailable: {
      message: "This Codex account is not signed in.",
      reason: "signed_out",
    },
    windows: [],
  });

type Snapshot = NonNullable<(typeof rateLimitsSchema.Type)["rateLimits"]>;

/** The main allowance carries no `limitId`, or `codex`; others are model-specific. */
const mainWindows = (snapshot: Snapshot | undefined) => {
  if (
    snapshot === undefined ||
    (snapshot.limitId !== undefined &&
      snapshot.limitId !== null &&
      snapshot.limitId !== "codex")
  )
    return [];
  const monthly = snapshot.planType === "free" || snapshot.planType === "go";
  return [
    ...(snapshot.primary
      ? [
          usageWindow(
            "primary",
            snapshot.primary,
            monthly ? MONTH_MINUTES : SESSION_MINUTES,
          ),
        ]
      : []),
    ...(snapshot.secondary
      ? [usageWindow("secondary", snapshot.secondary, WEEK_MINUTES)]
      : []),
  ];
};

const resetCredits = (
  credits: (typeof rateLimitsSchema.Type)["rateLimitResetCredits"],
) => {
  if (credits === undefined || credits === null) return {};
  const nextExpiresAt = isoFromSeconds(credits.credits?.[0]?.expiresAt);
  return {
    resetCredits: {
      availableCount: Math.max(0, Math.round(credits.availableCount)),
      ...(nextExpiresAt === undefined ? {} : { nextExpiresAt }),
    },
  };
};

/**
 * Maps `account/read` and `account/rateLimits/read` answers to a snapshot.
 * A missing account means signed out when Codex requires OpenAI sign-in; a
 * Codex on a custom `model_provider` reports no account and needs none.
 */
export const codexUsageFromResponses = (
  input: {
    readonly account: unknown;
    readonly rateLimits: unknown;
  },
  checkedAt: string,
): ConnectionUsage => {
  const answer = decodeAccount(input.account);
  const account = answer.account ?? undefined;
  if (account === undefined && answer.requiresOpenaiAuth)
    return unavailableAccount(checkedAt);
  const limits = decodeRateLimits(input.rateLimits);
  const snapshot = limits.rateLimits ?? undefined;
  const plan = snapshot?.planType ?? account?.planType ?? undefined;
  const email = account?.email ?? undefined;
  return connectionUsageSchema.parse({
    account: {
      ...(email === undefined ? {} : { email }),
      ...(plan === undefined ? {} : { plan }),
    },
    checkedAt,
    ...resetCredits(limits.rateLimitResetCredits),
    windows: mainWindows(snapshot),
  });
};
