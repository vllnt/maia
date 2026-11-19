import type { LocalNodeStatusResult } from "@maiaos/sdk";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";

/** D-141's 12 seconds to answer an ask, which is also how old a reading may be and still read live. */
export const READING_DEADLINE = Duration.seconds(12);

/**
 * The Sessions that hold a runtime slot or wait for one, which the Node
 * counts against its active limit (at most 64), so one page of 100 holds them all.
 */
export const ACTIVE_SESSIONS_QUERY = {
  limit: 100,
  states: ["recovering", "running", "starting", "waiting-approval"],
} as const;

/**
 * What one Node said about itself when asked (D-228, N1). `live` marks a
 * reading no older than the fleet ask deadline, `stale` an older one (a Node
 * that repeats an old reading), and `unknown` no reading at all: the Node
 * did not answer, so nothing about the Node counts as healthy.
 */
export type NodeReading =
  | {
      readonly activeSessions?: number;
      readonly diskFreePercent?: number;
      readonly lifecycle: string;
      readonly loadPerCpu?: number;
      readonly memoryAvailablePercent?: number;
      /** When the Node read its host, or, for a Node that sends no host reading, when its answer arrived. */
      readonly observedAt: string;
      readonly state: "live" | "stale";
      readonly version?: string;
    }
  | { readonly reason: string; readonly state: "unknown" };

export const unknownReading = (reason: string): NodeReading => ({
  reason,
  state: "unknown",
});

/**
 * The reading a Node's `node.status` gives at `now` (epoch milliseconds, the
 * clock of this client). The Node's own host sample time dates it; a reading
 * that is older than the ask deadline, or whose time no one can read, is stale.
 */
export const readingOf = ({
  activeSessions,
  now,
  status,
}: {
  readonly activeSessions?: number;
  readonly now: number;
  readonly status: LocalNodeStatusResult;
}): NodeReading => {
  const { host, lifecycle, version } = status;
  const observedAt =
    host?.observedAt ?? DateTime.formatIso(DateTime.makeUnsafe(now));
  const age = now - Date.parse(observedAt);
  return {
    ...(activeSessions === undefined ? {} : { activeSessions }),
    ...(host === undefined
      ? {}
      : {
          diskFreePercent: host.diskFreePercent,
          loadPerCpu: host.loadPerCpu,
          memoryAvailablePercent: host.memoryAvailablePercent,
        }),
    lifecycle,
    observedAt,
    state: age <= Duration.toMillis(READING_DEADLINE) ? "live" : "stale",
    ...(version === undefined ? {} : { version }),
  };
};
