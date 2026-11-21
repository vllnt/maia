import { Config, Effect } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

/** Automatic resumes one Session gets in a rolling hour; 0 turns them off. */
export const defaultAutoResumeLimit = 3;
const MAXIMUM_AUTO_RESUME_LIMIT = 100;
const AUTO_RESUME_LIMIT_VARIABLE = "MAIA_NODE_AUTO_RESUME_LIMIT";

const invalid = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `${AUTO_RESUME_LIMIT_VARIABLE} must be an integer from 0 to ${String(MAXIMUM_AUTO_RESUME_LIMIT)}.`,
  );

/** Read at each start, before any cut turn changes. */
export const readAutoResumeLimit = Config.Int(AUTO_RESUME_LIMIT_VARIABLE).pipe(
  Config.withDefault(defaultAutoResumeLimit),
  Effect.flatMap((value) =>
    value >= 0 && value <= MAXIMUM_AUTO_RESUME_LIMIT
      ? Effect.succeed(value)
      : Effect.fail(invalid()),
  ),
  Effect.mapError(invalid),
);
