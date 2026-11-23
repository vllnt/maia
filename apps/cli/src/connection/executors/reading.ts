import type { ConnectionUsage } from "@maiaos/sdk";
import * as Duration from "effect/Duration";

import { describeUsage } from "../output/index.js";

/**
 * D-141's 12 seconds to answer an ask, which is also how old a reading may be
 * and still read live. Each scope that asks holds its own copy, as the remote
 * Node reads do, so this scope imports no other.
 */
const READING_DEADLINE = Duration.seconds(12);

/**
 * What a client may say of an account's usage (H6-CLI), as N1 does for a Node:
 * `live` for a reading no older than the fleet ask deadline, `stale` for an
 * older one, and `unknown` when the adapter gave no reading, so no number
 * stands for one it never read.
 */
export type UsageState = "live" | "stale" | "unknown";

/** `now` is epoch milliseconds on this client's clock; a time no one can read is stale. */
export const usageStateOf = (
  usage: ConnectionUsage | undefined,
  now: number,
): UsageState => {
  if (usage === undefined || usage.unavailable !== undefined) return "unknown";
  return now - Date.parse(usage.checkedAt) <=
    Duration.toMillis(READING_DEADLINE)
    ? "live"
    : "stale";
};

/**
 * `5h 42% resets 2026-11-19T15:00Z`, with ` (stale, read 2026-11-19T10:00Z)`
 * after an old one. No reading is `unknown`, with the reason the adapter gave.
 */
export const describeReading = (
  usage: ConnectionUsage | undefined,
  state: UsageState,
): string => {
  if (usage === undefined) return "unknown";
  if (usage.unavailable !== undefined)
    return `unknown: ${usage.unavailable.message ?? usage.unavailable.reason}`;
  const text = describeUsage(usage);
  return state === "stale"
    ? `${text} (stale, read ${usage.checkedAt.slice(0, 16)}Z)`
    : text;
};
