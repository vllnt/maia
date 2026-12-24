import { boundFailures, reviewFailures } from "./bound-failures.mjs";
import { lastFailures, thirdFailures } from "./owner-failures.mjs";
import { nodeFailures, recordFailures } from "./record-failures.mjs";

export { record, world } from "./fixture.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 */

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  ...recordFailures,
  ...nodeFailures,
  ...boundFailures,
  ...reviewFailures,
  ...thirdFailures,
  ...lastFailures,
];
