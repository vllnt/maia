import { Effect } from "effect";

import { CurrentNodeSettings, defaultNodeSettings } from "../settings/index.js";

/** Automatic resumes one Session gets in a rolling hour; 0 turns them off. */
export const defaultAutoResumeLimit = defaultNodeSettings.autoResumeLimit;

/** Read at each start, before any cut turn changes. */
export const readAutoResumeLimit = Effect.map(
  CurrentNodeSettings,
  ({ autoResumeLimit }) => autoResumeLimit,
);
