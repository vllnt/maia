import type { NodeSettings } from "@maiaos/agent/config";
import { Effect } from "effect";

import { CurrentNodeSettings, defaultNodeSettings } from "../settings/index.js";

export type HeadroomConfig = {
  readonly enabled: boolean;
  readonly maximumLoadPerCpu: number;
  /** A size floor in whole GiB; 0 leaves the percentage alone. The lower of the two disk floors applies. */
  readonly minimumDiskFreeGib: number;
  readonly minimumDiskFreePercent: number;
  /** Below this the Node refuses new work. */
  readonly minimumMemoryAvailablePercent: number;
  /** Below this the Node reports a warning and keeps admitting; at or under the refuse threshold the warning never shows. */
  readonly warnMemoryAvailablePercent: number;
};

const headroomOf = (settings: NodeSettings): HeadroomConfig => ({
  enabled: settings.headroomEnabled,
  maximumLoadPerCpu: settings.maxLoadPerCpu,
  minimumDiskFreeGib: settings.minDiskFreeGib,
  minimumDiskFreePercent: settings.minDiskFreePercent,
  minimumMemoryAvailablePercent: settings.minMemoryAvailablePercent,
  warnMemoryAvailablePercent: settings.warnMemoryAvailablePercent,
});

export const defaultHeadroomConfig = headroomOf(defaultNodeSettings);

/** The headroom limits of `[node]`, as the Node resolved them at start. */
export const readHeadroomConfig = Effect.map(CurrentNodeSettings, headroomOf);
