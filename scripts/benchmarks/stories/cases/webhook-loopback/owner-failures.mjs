import { recordedIn, resultIn } from "../../verifier-cases.mjs";

import { failedWith, returnedIn } from "./bound-failures.mjs";
import {
  ALLOWED,
  changed,
  hitWith,
  LOOPBACK,
  outcomeIn,
  record,
  resultWith,
  world,
} from "./fixture.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").Result} Result
 */

/** The event a webhook's one delivery names, as the Node lists it. @param {string} webhook */
const eventOf = (webhook) =>
  /** @type {[{ eventId: string }]} */ (
    resultIn(recordedIn(world, `webhooks deliveries --webhook ${webhook}`))
      .items
  )[0].eventId;

/** The owner's six confirmed changes: each add and test. */
const OWNER_STEPS = ["loopback", "localhost", "allowed"].flatMap((name) => [
  `add ${name}`,
  `test ${name}`,
]);

/**
 * The inputs a third review traced through the verifier: owner answers
 * that name no command, a test that returns its webhook at another URL,
 * and a signed body of another delivery's event.
 * @type {ReadonlyArray<Failure>}
 */
const thirdFailures = [
  [
    /the add loopback answer reads .*"sameCommand":false.*, not/u,
    [],
    changed((run) => {
      OWNER_STEPS.forEach((name) => {
        const result = /** @type {Result & { receipt: Result }} */ (
          outcomeIn(run, name).result
        );
        delete result.commandId;
        delete result.receipt.commandId;
      });
    }),
  ],
  [
    /the allowed test returned the webhook at "https:\/\/public\.example\/hook", not the add's/u,
    [],
    resultWith("test allowed", (result) => {
      returnedIn(result).spec.url = "https://public.example/hook";
    }),
  ],
  [
    /the signed body names the event "evt_test_\w+", not the delivery delivery_\w+'s "evt_test_\w+"/u,
    [],
    hitWith({
      body: { ...record.hits[0]?.body, eventId: eventOf(LOOPBACK) },
    }),
  ],
];

/**
 * The inputs a last review traced through the verifier: a test that
 * carries its add's receipt and command, a receipt whose target is not a
 * webhook, and a failed row that names the allowed delivery's event.
 * @type {ReadonlyArray<Failure>}
 */
const lastFailures = [
  [
    /the allowed test's confirmation \{"command":"command_\w+","receipt":"receipt_\w+"\} is not its own, apart from the add's/u,
    [],
    changed((run) => {
      const added = /** @type {Result} */ (
        outcomeIn(run, "add allowed").result
      );
      const tested = /** @type {Result} */ (
        outcomeIn(run, "test allowed").result
      );
      tested.receipt = added.receipt;
      tested.commandId = added.commandId;
    }),
  ],
  [
    /the test allowed answer reads .*"target":"session".*, not/u,
    [],
    resultWith("test allowed", (result) => {
      /** @type {Result & { target: Result }} */ (result.receipt).target.type =
        "session";
    }),
  ],
  [
    /the failed delivery "delivery_\w+" reads .*"eventId":"evt_test_\w+".*, not its webhook's/u,
    failedWith((items) => {
      items[0] = { ...items[0], eventId: eventOf(ALLOWED) };
    }),
  ],
  [
    /the allowed test's receipt committed revision "1", not one after the add's "2"/u,
    [],
    changed((run) => {
      const added = /** @type {Result} */ (
        outcomeIn(run, "add allowed").result
      );
      const tested = /** @type {Result} */ (
        outcomeIn(run, "test allowed").result
      );
      [added.receipt, tested.receipt] = [tested.receipt, added.receipt];
      [added.commandId, tested.commandId] = [tested.commandId, added.commandId];
    }),
  ],
  [
    /the allowed add and test named the receipts "receipt_\w+" and nothing, not one each/u,
    [],
    resultWith("test allowed", (result) => {
      result.receipt = Object.fromEntries(
        Object.entries(/** @type {Result} */ (result.receipt)).filter(
          ([key]) => key !== "receiptId",
        ),
      );
    }),
  ],
  [
    /the owner's adds and tests named the commands \[.*\] and the receipts \[.*\], not six distinct of each/u,
    [],
    changed((run) => {
      const other = /** @type {Result & { receipt: Result }} */ (
        outcomeIn(run, "test localhost").result
      );
      const tested = /** @type {Result & { receipt: Result }} */ (
        outcomeIn(run, "test allowed").result
      );
      tested.commandId = other.commandId;
      tested.receipt = {
        ...tested.receipt,
        commandId: other.receipt.commandId,
        receiptId: other.receipt.receiptId,
      };
    }),
  ],
];

export { lastFailures, thirdFailures };
