import { refusalFailures } from "./answer-failures.mjs";
import { REFUSALS } from "./fixture.mjs";
import {
  bearerFailures,
  createdFailures,
  listedFailures,
  modelsFailures,
  referencedFailures,
  replayedFailures,
  shownFailures,
} from "./request-failures.mjs";
import {
  finalFailures,
  recordFailures,
  stateFailures,
} from "./state-failures.mjs";

export { record, world } from "./fixture.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 */

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  ...REFUSALS.flatMap(refusalFailures),
  ...createdFailures,
  ...replayedFailures,
  ...referencedFailures,
  ...listedFailures,
  ...shownFailures,
  ...modelsFailures,
  ...bearerFailures,
  ...stateFailures,
  ...finalFailures,
  ...recordFailures,
];
