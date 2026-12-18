import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { changedIn, copied, keyIn } from "../verifier-cases.mjs";

/**
 * The webhook-loopback verifier's cases. Its record and world are what the
 * runner recorded on a Node of 0.1.0-canary.463 (091f9f9a2, #646) with the
 * stand-in agent, and what that Node answered the verifier after the run.
 * `before` is the record of the same runner on 0.1.0-canary.461, before
 * #646: the loopback receiver took all three webhooks' tests and the paired
 * operator added one that allows private addresses.
 *
 * @typedef {import("../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../verifier-cases.mjs").Result} Result
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {{ name: string; outcome: Record<string, unknown> }} Step
 * @typedef {{ delivery: string; method: string; path: string; signed: boolean }} Hit
 * @typedef {{ hits: Hit[]; list: { exit: number; text: string }; steps: Step[] }} Run
 */

const recorded =
  /** @type {Readonly<{ before: { record: Run }; record: Run; world: World }>} */ (
    JSON.parse(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          "../../../fixtures/bench-stories/webhook-loopback.json",
        ),
        "utf8",
      ),
    )
  );

/** The replies the webhook-loopback verifier passes on. */
export const world = recorded.world;

/** The record the webhook-loopback verifier passes on. */
export const record = recorded.record;

/** The record with `change` applied to a copy. @param {(run: Run) => void} change */
const changed = (change) => {
  const run = copied(record);
  change(run);
  return run;
};

/** A step's outcome in a run. @param {Run} run @param {string} name */
const outcomeIn = (run, name) =>
  /** @type {Record<string, unknown>} */ (
    run.steps.find((step) => step.name === name)?.outcome
  );

/** The record with one step's outcome replaced. @param {string} name @param {Record<string, unknown>} outcome */
const answered = (name, outcome) =>
  changed((run) => {
    run.steps = run.steps.map((step) =>
      step.name === name ? { ...step, outcome } : step,
    );
  });

/** The webhook an owner's add made. @param {string} name */
const webhookOf = (name) =>
  /** @type {{ receipt: { target: { id: string } } }} */ (
    outcomeIn(record, `add ${name}`).result
  ).receipt.target.id;

/** The delivery an owner's test made. @param {string} name */
const deliveryOf = (name) =>
  /** @type {{ deliveryId: string }} */ (
    outcomeIn(record, `test ${name}`).result
  ).deliveryId;

const LOOPBACK = webhookOf("loopback");
const ALLOWED = webhookOf("allowed");
const OTHER = "delivery_00000000000000000000000000000000";

/** The deliveries the Node lists for a webhook, with `change` applied. @param {string} webhook @param {(items: [Result, ...Result[]]) => void} change */
const deliveriesWith = (webhook, change) =>
  changedIn(world, `webhooks deliveries --webhook ${webhook}`, (result) => {
    change(/** @type {[Result, ...Result[]]} */ (result.items));
  });

/** The record with part of the receiver's one request changed. @param {Partial<Hit>} part */
const hitWith = (part) =>
  changed((run) => {
    const [hit] = /** @type {[Hit]} */ (run.hits);
    run.hits = [{ ...hit, ...part }];
  });

/** The Node's webhooks, with `change` applied. @param {(items: Result[]) => void} change */
const webhooksWith = (change) =>
  changedIn(world, keyIn(world, "webhooks list", 0), (result) => {
    change(/** @type {Result[]} */ (result.items));
  });

/** The webhook `id` among `items`. @param {Result[]} items @param {string} id */
const hookIn = (items, id) =>
  /** @type {Result & { spec: Result }} */ (
    items.find((item) => item.id === id)
  );

/** The record's human list with `change` applied to its lines. @param {(lines: string[]) => string[]} change */
const listWith = (change) =>
  changed((run) => {
    run.list.text = change(run.list.text.split("\n")).join("\n");
  });

/** The changes to the runner's record that must fail the verifier. @type {ReadonlyArray<Failure>} */
const recordFailures = [
  [
    /the operator preview with --allow-private exited 0 with "no error", not 77 role_denied/u,
    [],
    recorded.before.record,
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
    /the operator confirm with --allow-private exited 0 with "no error", not 77 role_denied/u,
    [],
    answered("operator confirm with --allow-private", { exit: 0, result: {} }),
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
    /the operator's public preview named allowPrivate true, not false/u,
    [],
    changed((run) => {
      const preview = /** @type {{ change: { spec: Result } }} */ (
        outcomeIn(run, "operator preview to a public name").result
      );
      preview.change.spec.allowPrivate = true;
    }),
  ],
  [
    /the client redeemed the role "reader", not operator/u,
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
    /the human webhooks list exited 0 with the header .*, not one ending in LAST ERROR/u,
    [],
    listWith((lines) =>
      lines.map((line) =>
        line.replace(/\s+(LAST ERROR|address_refused)\s*$/u, ""),
      ),
    ),
  ],
  [
    new RegExp(
      `the human list shows .* for ${LOOPBACK}, not address_refused last`,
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
    /not delivered after one attempt/u,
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

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [...recordFailures, ...nodeFailures];
