import {
  controlFailures,
  defectFailures,
  gatewayFailure,
  valueFailures,
  weakerFailures,
  weakerWordsFailure,
} from "./control-failures.mjs";
import { METHODS } from "./fixture.mjs";
import {
  embeddedFailures,
  formatFailures,
  liveIdFailures,
} from "./format-failures.mjs";
import {
  defectReceiptFailures,
  heldFailures,
  RECEIPTS_KEY,
  replyChanged,
} from "./held-failures.mjs";
import {
  distinctFailures,
  evidenceFailures,
  ownershipFailures,
  servedOwnerFailures,
  targetFailures,
  unansweredFailures,
} from "./ownership-failures.mjs";
import {
  openingReceiptFailures,
  receiptFailures,
  receiptIdFailures,
  shapeFailures,
} from "./receipt-failures.mjs";
import {
  invocationFailures,
  openingFailures,
  probeFailures,
  probeSetFailures,
  recordFailures,
} from "./record-failures.mjs";
import {
  servedFailures,
  sessionFailures,
  socketFailures,
} from "./served-failures.mjs";

export { environment, record, world } from "./fixture.mjs";
export { passes } from "./ownership-failures.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 */

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  ...recordFailures,
  ...openingFailures,
  ...invocationFailures,
  ...probeSetFailures,
  ...METHODS.flatMap(probeFailures),
  ...METHODS.flatMap(controlFailures),
  ...weakerFailures,
  weakerWordsFailure,
  ...defectFailures,
  gatewayFailure,
  ...valueFailures,
  ...heldFailures,
  ...sessionFailures,
  ...socketFailures,
  ...receiptFailures,
  ...defectReceiptFailures,
  ...receiptIdFailures,
  ...shapeFailures,
  ...openingReceiptFailures,
  ...targetFailures,
  ...formatFailures,
  ...liveIdFailures,
  ...embeddedFailures,
  ...distinctFailures,
  ...evidenceFailures,
  ...ownershipFailures,
  ...servedOwnerFailures,
  ...servedFailures,
  [
    /the Node holds more receipts than the verifier reads/u,
    replyChanged(RECEIPTS_KEY, (result) => {
      result.nextCursor = "receipt_next";
    }),
  ],
  ...unansweredFailures,
];
