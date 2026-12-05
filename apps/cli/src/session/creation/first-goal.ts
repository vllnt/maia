import type { SessionCreateParameters } from "@maiaos/sdk";

import {
  CliArgumentError,
  type ParsedOptions,
} from "../../command-line/input/index.js";
import type { DodLine } from "../../goal/index.js";

/**
 * `--goal <text>`, with the `--dod` lines and the `--check` of each: the
 * Session's first goal, set with the Session.
 */
export const readFirstGoal = (
  { options }: ParsedOptions,
  dod: readonly DodLine[],
): { readonly goal?: SessionCreateParameters["goal"] } => {
  const text = options.get("--goal");
  if (text !== undefined)
    return { goal: { ...(dod.length === 0 ? {} : { dod }), text } };
  if (dod.length > 0)
    throw new CliArgumentError("Options '--dod' and '--check' need '--goal'.");
  return {};
};
