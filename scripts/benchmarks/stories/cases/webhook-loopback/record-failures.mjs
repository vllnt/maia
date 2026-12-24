import { changedIn } from "../../verifier-cases.mjs";

import {
  ALLOWED,
  answered,
  beforeOperator,
  changed,
  deliveriesWith,
  deliveryOf,
  hitWith,
  hookIn,
  listWith,
  LOOPBACK,
  OPERATOR_STEPS,
  OTHER,
  outcomeIn,
  recorded,
  resultWith,
  webhooksWith,
  world,
} from "./fixture.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").Result} Result
 */

/** The changes to the runner's record that must fail the verifier. @type {ReadonlyArray<Failure>} */
const recordFailures = [
  [
    /the loopback receiver took 3 requests, not the allowed webhook's one/u,
    [],
    recorded.before.record,
  ],
  [
    /the operator preview with --allow-private exited 0 with "no error", not 77 role_denied/u,
    [],
    beforeOperator(OPERATOR_STEPS),
  ],
  [
    /the operator confirm with --allow-private exited 0 with "no error", not 77 role_denied/u,
    [],
    beforeOperator(["operator confirm with --allow-private"]),
  ],
  [
    /the run took the steps .*"operator preview with --allow-private","operator confirm with --allow-private".*, not/u,
    [],
    changed((run) => {
      run.steps = run.steps.filter(
        (step) => step.name !== "owner preview with --allow-private",
      );
    }),
  ],
  [
    /the owner's preview for the operator reads .*"allowPrivate":false.*, not an add of http:\/\/127\.0\.0\.1:\d+\/hook that allows private addresses/u,
    [],
    resultWith("owner preview with --allow-private", (result) => {
      /** @type {{ spec: Result }} */ (result.change).spec.allowPrivate = false;
    }),
  ],
  [
    /the run took the steps .*"operator confirm with --allow-private"\], not/u,
    [],
    changed((run) => {
      run.steps.pop();
    }),
  ],
  [
    /add loopback exited 1 with "internal"/u,
    [],
    answered("add loopback", { code: "internal", exit: 1, message: "failed" }),
  ],
  [
    /the operator preview with --allow-private was refused with "Not allowed\.", not the rule's words/u,
    [],
    changed((run) => {
      outcomeIn(run, "operator preview with --allow-private").message =
        "Not allowed.";
    }),
  ],
  [
    /the operator's public preview reads .*"allowPrivate":true.*, not an add of https:\/\/receiver\.example\/hook with allowPrivate false/u,
    [],
    changed((run) => {
      const preview = /** @type {{ change: { spec: Result } }} */ (
        outcomeIn(run, "operator preview to a public name").result
      );
      preview.change.spec.allowPrivate = true;
    }),
  ],
  [
    /the client redeemed .*"role":"reader".*, not .* with a pairing/u,
    [],
    changed((run) => {
      /** @type {Result} */ (outcomeIn(run, "redeem").result).role = "reader";
    }),
  ],
  [
    /the loopback receiver took 2 requests, not the allowed webhook's one/u,
    [],
    changed((run) => {
      run.hits.unshift({
        body: { ...run.hits[0]?.body, deliveryId: deliveryOf("loopback") },
        delivery: deliveryOf("loopback"),
        method: "POST",
        path: "/hook",
        signed: true,
      });
    }),
  ],
  [
    /the loopback receiver took 0 requests/u,
    [],
    changed((run) => {
      run.hits = [];
    }),
  ],
  [
    /reached the receiver unsigned or signed with another value/u,
    [],
    hitWith({ signed: false }),
  ],
  [
    /the receiver took .*"\/named".*, not a POST of delivery_/u,
    [],
    hitWith({ path: "/named" }),
  ],
  [
    /the human webhooks list exited 0 with the header .*, not the columns \["WEBHOOK",.*"LAST ERROR"\]/u,
    [],
    listWith((lines) =>
      lines.map((line) =>
        line.replace(/\s+(LAST ERROR|address_refused)\s*$/u, ""),
      ),
    ),
  ],
  [
    new RegExp(
      `the human list shows .* for ${LOOPBACK}, not session\\.idle and address_refused in its EVENTS and LAST ERROR cells`,
      "u",
    ),
    [],
    listWith((lines) =>
      lines.map((line) =>
        line.startsWith(LOOPBACK)
          ? line.replace(/address_refused\s*$/u, "")
          : line,
      ),
    ),
  ],
];

/** The changes to the Node's answers that must fail the verifier. @type {ReadonlyArray<Failure>} */
const nodeFailures = [
  [
    /the delivery delivery_\w+ is .*"delivered".*, not a test dead after one attempt as address_refused/u,
    deliveriesWith(LOOPBACK, (items) => {
      const [item] = items;
      delete item.errorClass;
      item.state = "delivered";
    }),
  ],
  [
    /the delivery delivery_\w+ is \{"attempts":2,.*not a test dead after one attempt/u,
    deliveriesWith(LOOPBACK, (items) => {
      items[0].attempts = 2;
    }),
  ],
  [
    new RegExp(
      `the Node lists the deliveries .* for ${LOOPBACK}, not delivery_\\w+ alone`,
      "u",
    ),
    deliveriesWith(LOOPBACK, (items) => {
      items.push({ ...items[0], id: OTHER });
    }),
  ],
  [
    /not a test delivered after one attempt/u,
    deliveriesWith(ALLOWED, (items) => {
      items[0].state = "dead";
      items[0].errorClass = "address_refused";
    }),
  ],
  [
    /the Node lists the failed deliveries \["delivery_\w+"\], not/u,
    changedIn(world, "webhooks deliveries --failed", (result) => {
      result.items = /** @type {Result[]} */ (result.items).slice(1);
    }),
  ],
  [
    /the Node lists the webhooks .*, not the owner's/u,
    webhooksWith((items) => {
      items.push({ ...items[0], id: "hook_00000000000000000000000000000000" });
    }),
  ],
  [
    new RegExp(
      `the webhook ${LOOPBACK} reads allowPrivate true and last error "address_refused", not false`,
      "u",
    ),
    webhooksWith((items) => {
      hookIn(items, LOOPBACK).spec.allowPrivate = true;
    }),
  ],
  [
    new RegExp(
      `the webhook ${ALLOWED} reads allowPrivate true and last error "address_refused", not true and none`,
      "u",
    ),
    webhooksWith((items) => {
      hookIn(items, ALLOWED).lastErrorClass = "address_refused";
    }),
  ],
];

export { nodeFailures, recordFailures };
