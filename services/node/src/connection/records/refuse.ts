import { Effect } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

export const refuse = (message: string) =>
  Effect.fail(makeNodeRuntimeError("configuration_invalid", message));
