import {
  commandFailures,
  confirmFailures,
  eventFailures,
  sessionFailures,
} from "./confirm-failures.mjs";
import {
  A,
  B,
  DIGEST_A,
  DIGEST_B,
  FIRST,
  PIPED,
  SECOND,
  YES,
} from "./fixture.mjs";
import {
  beforeFixFailures,
  previewFailures,
  recordFailures,
} from "./preview-failures.mjs";
import { shownFailures, storedFailures } from "./shown-failures.mjs";

export { record, world } from "./fixture.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 */

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  ...beforeFixFailures,
  ...recordFailures,
  ...previewFailures("previewA", { id: A, what: `the preview of ${FIRST}` }),
  ...previewFailures("previewB", { id: B, what: `the preview of ${SECOND}` }),
  ...confirmFailures("confirmedA", { digest: DIGEST_A, id: A, what: PIPED }),
  ...confirmFailures("confirmedB", { digest: DIGEST_B, id: B, what: YES }),
  ...sessionFailures,
  ...commandFailures,
  ...eventFailures,
  ...shownFailures,
  ...storedFailures,
];
