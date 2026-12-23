import {
  type ConnectionUsage,
  connectionUsageSchema,
  MAX_CONNECTION_USAGE_WINDOWS,
} from "@maiaos/protocol";
import { Option, Schema } from "effect";

const SESSION_MINUTES = 5 * 60;
const WEEK_MINUTES = 7 * 24 * 60;

/** One plan window as the Agent SDK's usage answer reports it (0–100 percent). */
const windowSchema = Schema.Struct({
  resetsAt: Schema.optional(Schema.NullOr(Schema.String)),
  utilization: Schema.NullOr(Schema.Number),
}).pipe(Schema.encodeKeys({ resetsAt: "resets_at" }));
const scopedWindowSchema = Schema.Struct({
  displayName: Schema.String,
  resetsAt: Schema.optional(Schema.NullOr(Schema.String)),
  utilization: Schema.NullOr(Schema.Number),
}).pipe(
  Schema.encodeKeys({ displayName: "display_name", resetsAt: "resets_at" }),
);
const optionalWindow = Schema.optional(Schema.NullOr(windowSchema));
const rateLimitsSchema = Schema.Struct({
  fiveHour: optionalWindow,
  modelScoped: Schema.optional(Schema.NullOr(Schema.Array(scopedWindowSchema))),
  sevenDay: optionalWindow,
  sevenDayOauthApps: optionalWindow,
  sevenDayOpus: optionalWindow,
  sevenDaySonnet: optionalWindow,
}).pipe(
  Schema.encodeKeys({
    fiveHour: "five_hour",
    modelScoped: "model_scoped",
    sevenDay: "seven_day",
    sevenDayOauthApps: "seven_day_oauth_apps",
    sevenDayOpus: "seven_day_opus",
    sevenDaySonnet: "seven_day_sonnet",
  }),
);
const responseSchema = Schema.Struct({
  rateLimits: Schema.NullOr(rateLimitsSchema),
  rateLimitsAvailable: Schema.Boolean,
  subscriptionType: Schema.NullOr(Schema.String),
}).pipe(
  Schema.encodeKeys({
    rateLimits: "rate_limits",
    rateLimitsAvailable: "rate_limits_available",
    subscriptionType: "subscription_type",
  }),
);
const decodeResponse = Schema.decodeUnknownOption(responseSchema, {
  onExcessProperty: "ignore",
});

type PlanWindow = typeof windowSchema.Type;
type Window = ConnectionUsage["windows"][number];

const clampPercent = (value: number): number =>
  Math.min(100, Math.max(0, Math.round(value * 10) / 10));

const validIso = (value: null | string | undefined) =>
  typeof value === "string" && !Number.isNaN(Date.parse(value))
    ? new Date(value).toISOString()
    : undefined;

const slug = (name: string): string =>
  name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "_")
    .replaceAll(/^_+|_+$/gu, "");

const windowOf = (
  id: string,
  kind: "session" | "weekly",
  value: null | PlanWindow | undefined,
): undefined | Window => {
  if (value?.utilization === undefined || value.utilization === null) return;
  const resetsAt = validIso(value.resetsAt);
  return {
    id,
    kind,
    ...(resetsAt === undefined ? {} : { resetsAt }),
    usedPercent: clampPercent(value.utilization),
    windowMinutes: kind === "session" ? SESSION_MINUTES : WEEK_MINUTES,
  };
};

const planWindows = (
  limits: typeof rateLimitsSchema.Type,
): readonly Window[] => {
  const candidates = [
    windowOf("five_hour", "session", limits.fiveHour),
    windowOf("seven_day", "weekly", limits.sevenDay),
    windowOf("seven_day_opus", "weekly", limits.sevenDayOpus),
    windowOf("seven_day_sonnet", "weekly", limits.sevenDaySonnet),
    windowOf("seven_day_oauth_apps", "weekly", limits.sevenDayOauthApps),
    ...(limits.modelScoped ?? []).map((entry) =>
      windowOf(`seven_day_${slug(entry.displayName)}`, "weekly", entry),
    ),
  ];
  const seen = new Set<string>();
  return candidates
    .flatMap((window) => {
      if (window === undefined || seen.has(window.id)) return [];
      seen.add(window.id);
      return [window];
    })
    .slice(0, MAX_CONNECTION_USAGE_WINDOWS);
};

const unsupported = (checkedAt: string, plan: string | undefined) =>
  connectionUsageSchema.parse({
    ...(plan === undefined ? {} : { account: { plan } }),
    checkedAt,
    unavailable: {
      message: "Plan limits do not apply to this Claude account.",
      reason: "unsupported",
    },
    windows: [],
  });

/** Maps the Agent SDK's usage answer (the CLI's own `/usage`) to a snapshot. */
export const claudeUsageFromResponse = (
  value: unknown,
  checkedAt: string,
): ConnectionUsage => {
  const decoded = decodeResponse(value);
  if (Option.isNone(decoded))
    return connectionUsageSchema.parse({
      checkedAt,
      unavailable: {
        message: "Claude returned an unexpected usage answer.",
        reason: "probe_failed",
      },
      windows: [],
    });
  const response = decoded.value;
  const plan = response.subscriptionType ?? undefined;
  if (!response.rateLimitsAvailable || response.rateLimits === null)
    return unsupported(checkedAt, plan);
  return connectionUsageSchema.parse({
    ...(plan === undefined ? {} : { account: { plan } }),
    checkedAt,
    windows: planWindows(response.rateLimits),
  });
};
