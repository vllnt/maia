import { readFileSync } from "node:fs";

import { Effect } from "effect";

/** A file's text in one synchronous step: no fiber waits between the kernel's capture and the caller. */
export const readTextNow = (path: string) =>
  Effect.try(() => readFileSync(path, "utf8"));
