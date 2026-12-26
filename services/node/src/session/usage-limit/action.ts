import type { SessionUsageLimitSetParameters } from "@maiaos/protocol";
import { Option } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { StoredSession } from "../storage/projection/index.js";

import { usageLimitWakeAt } from "./storage.js";

export const assertUsageLimitAction = (
  limit: NonNullable<StoredSession["usageLimit"]>,
  action: SessionUsageLimitSetParameters["action"],
  now: string,
): void => {
  if (limit.replayable) return;
  if (action !== "snooze")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "This turn cannot be repeated automatically. Review the failed turn before sending a new message.",
    );
  if (limit.resetAt === undefined || limit.resetAt <= now)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "There is no upcoming reset to snooze until. Review the failed turn before sending a new message.",
    );
};

export const usageLimitRetryAt = (
  limit: NonNullable<StoredSession["usageLimit"]>,
  action: SessionUsageLimitSetParameters["action"],
  now: string,
) => {
  if (!limit.replayable) return Option.getOrNull(Option.none());
  return action === "resume-now" ? now : usageLimitWakeAt(limit, now, 0);
};
