import { literally, REFUSED } from "./fixture.mjs";
import {
  before600,
  before610,
  hungFailures,
  outputFailures,
  readFailures,
  refusalFailures,
  withoutRecheck,
  wordsFailures,
} from "./run-failures.mjs";

export { record, world } from "./fixture.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 */

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  [
    literally(
      "the plan approved a Codex that reports codex-cli 0.0.1 (exit 0)",
    ),
    [],
    before600,
  ],
  [
    literally(
      "the plan approved a Codex that reports codex-cli 0.153.0+<24 digits> (exit 0)",
    ),
    [],
    before610,
  ],
  [
    literally(
      "the plan approved a Codex whose --version rewrites its own file (exit 0), not refused with resource_not_found",
    ),
    [],
    withoutRecheck,
  ],
  ...REFUSED.flatMap(refusalFailures),
  ...REFUSED.flatMap(outputFailures),
  ...REFUSED.flatMap(wordsFailures),
  ...hungFailures,
  ...readFailures,
];
