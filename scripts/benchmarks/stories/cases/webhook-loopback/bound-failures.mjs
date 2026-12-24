import { changedIn, keyIn, recordedIn } from "../../verifier-cases.mjs";

import {
  ALLOWED,
  answered,
  changed,
  deliveriesWith,
  deliveryOf,
  hitWith,
  hookIn,
  listWith,
  LOOPBACK,
  outcomeIn,
  record,
  recorded,
  resultWith,
  webhookOf,
  webhooksWith,
  world,
} from "./fixture.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").Result} Result
 */

/** The record with the Node's reach and the client's redeem changed. @param {Readonly<{ reach?: Record<string, unknown>; redeem?: Record<string, unknown> }>} parts */
const pairedWith = ({ reach, redeem }) =>
  changed((run) => {
    const at = (/** @type {string} */ name) =>
      /** @type {{ result: Record<string, unknown> }} */ (outcomeIn(run, name));
    if (reach !== undefined) at("reach").result = reach;
    if (redeem !== undefined)
      at("redeem").result = { ...at("redeem").result, ...redeem };
  });

/** A receipt's target in a step's answer. @param {Record<string, unknown>} result */
const targetOf = (result) =>
  /** @type {{ receipt: { target: { id: string } } }} */ (result).receipt
    .target;

/**
 * The evidence that binds each step to its own target, as a reviewer
 * planted it: a reach that never listened and a redeem at another origin
 * under other names; webhooks to other addresses; an operator preview of
 * another change; a fourth row and an error on the allowed row of the
 * human list; a delivery of another webhook or of another kind; a test of
 * another webhook; and an allowed webhook with no ID.
 * @type {ReadonlyArray<Failure>}
 */
const boundFailures = [
  [
    /the reach reads .*"failed".*, not listening on a bind/u,
    [],
    pairedWith({
      reach: {
        applied: { state: "failed" },
        bind: { address: "127.0.0.2", port: 40_971 },
      },
      redeem: {
        clientId: "different-client",
        name: "other-node",
        origin: "http://127.0.0.2:59999",
        pairingId: "pairing_ffffffffffffffffffffffffffffffff",
      },
    }),
  ],
  [
    /the reach reads \{\}, not listening on a bind/u,
    [],
    pairedWith({ reach: {} }),
  ],
  [
    /the client redeemed .*"origin":"http:\/\/127\.0\.0\.2:59999".*, not/u,
    [],
    pairedWith({ redeem: { origin: "http://127.0.0.2:59999" } }),
  ],
  [
    /the owner's webhooks reach \["https:\/\/192\.0\.2\.1\/hook",.*, not the receiver's loopback address and localhost on one port/u,
    webhooksWith((items) => {
      hookIn(items, LOOPBACK).spec.url = "https://192.0.2.1/hook";
      hookIn(items, webhookOf("localhost")).spec.url =
        "http://198.51.100.1/hook";
      hookIn(items, ALLOWED).spec.url = "https://public.example/hook";
    }),
  ],
  [
    /the operator's public preview reads .*"remove".*, not an add of https:\/\/receiver\.example\/hook/u,
    [],
    resultWith("operator preview to a public name", (result) => {
      const change =
        /** @type {{ kind: string; spec: Record<string, unknown> }} */ (
          result.change
        );
      change.kind = "remove";
      change.spec.url = "http://127.0.0.1:39417/hook";
    }),
  ],
  [
    /the human list has 4 rows, not the owner's 3/u,
    [],
    listWith((lines) => [
      ...lines.filter((line) => line.trim() !== ""),
      "hook_ace58de5f43032e757b064764fbdea74  active  1         http://127.0.0.1:39417/hook   session.idle",
      "",
    ]),
  ],
  [
    new RegExp(
      `the human list shows .*"insecure_destination"\\] for ${ALLOWED}, not session\\.idle and an empty LAST ERROR cell`,
      "u",
    ),
    [],
    listWith((lines) =>
      lines.map((line) =>
        line.startsWith(ALLOWED) ? `${line}  insecure_destination` : line,
      ),
    ),
  ],
  [
    new RegExp(
      `the delivery delivery_\\w+ names the webhook "hook_0+", not ${LOOPBACK}`,
      "u",
    ),
    deliveriesWith(LOOPBACK, (items) => {
      items[0].webhookId = "hook_00000000000000000000000000000000";
    }),
  ],
  [
    /the delivery delivery_\w+ is .*"kind":"session\.idle".*, not a test delivered after one attempt/u,
    deliveriesWith(ALLOWED, (items) => {
      items[0].kind = "session.idle";
    }),
  ],
  [
    new RegExp(
      `the loopback add and test named the webhook "${LOOPBACK}", the delivery "delivery_\\w+" and the test's target "${ALLOWED}"`,
      "u",
    ),
    [],
    resultWith("test loopback", (result) => {
      targetOf(result).id = ALLOWED;
    }),
  ],
  [
    /the allowed add and test named the webhook "", /u,
    [
      ...webhooksWith((items) => {
        hookIn(items, ALLOWED).id = "";
      }),
      [
        "webhooks deliveries --webhook ",
        recordedIn(world, `webhooks deliveries --webhook ${ALLOWED}`),
      ],
    ],
    changed((run) => {
      ["add allowed", "test allowed"].forEach((name) => {
        targetOf(
          /** @type {{ result: Record<string, unknown> }} */ (
            outcomeIn(run, name)
          ).result,
        ).id = "";
      });
      run.list.text = run.list.text
        .split("\n")
        .filter((line) => !line.startsWith(ALLOWED))
        .join("\n");
    }),
  ],
  [
    /the Node lists the pairing "pairing_\w+" as nothing, not story-client's active operator pairing/u,
    changedIn(world, keyIn(world, "node pair list", 0), (result) => {
      result.pairings = [];
    }),
  ],
];

/** A step's answer in the record. @param {string} name */
const resultOf = (name) =>
  /** @type {Record<string, unknown>} */ (outcomeIn(record, name).result);

/** The reach's bind port as recorded. */
const BOUND = /** @type {{ bind: { port: number } }} */ (resultOf("reach")).bind
  .port;

/** The webhook an add or test answer returns. @param {Record<string, unknown>} result */
const returnedIn = (result) =>
  /** @type {{ id: string; spec: Record<string, unknown> }} */ (result.webhook);

/** The deliveries the Node lists as failed, with `change` applied. @param {(items: Result[]) => void} change */
const failedWith = (change) =>
  changedIn(world, "webhooks deliveries --failed", (result) => {
    change(/** @type {Result[]} */ (result.items));
  });

/**
 * The inputs a second review traced through the verifier: a second
 * preview or an incomplete owner preview standing in for the
 * confirmation; a reach answer at another port and another pairing; an
 * add answer that is another command's, permission or webhook; a failed
 * receipt; a listed copy of a webhook; a failed row of another delivery;
 * the loopback test's delivery ID reused by the allowed test; a signed
 * body of another delivery; and human-list
 * cells that end as the rule's without holding it.
 * @type {ReadonlyArray<Failure>}
 */
const reviewFailures = [
  [
    /the owner's preview reads \{"change":.*\}, not a whole preview by actor_local_user/u,
    [],
    changed((run) => {
      const step = outcomeIn(run, "owner preview with --allow-private");
      step.result = {
        change: /** @type {Result} */ (step.result).change,
      };
    }),
  ],
  [
    /the operator confirm with --allow-private ran \[.*"--dry-run"\], not \[.*"--confirm-stdin"\]/u,
    [],
    answered("operator confirm with --allow-private", {
      ...outcomeIn(record, "operator preview with --allow-private"),
    }),
  ],
  [
    /the operator's confirmation sent .*"command_0+".*, not the owner's preview/u,
    [],
    changed((run) => {
      const step = outcomeIn(run, "operator confirm with --allow-private");
      step.piped = {
        .../** @type {Result} */ (step.piped),
        commandId: "command_00000000000000000000000000000000",
      };
    }),
  ],
  [
    new RegExp(
      `the reach ran \\[.*"127\\.0\\.0\\.2:${String(BOUND)}".*\\], not .*"127\\.0\\.0\\.2:40553".* for the bind it reads`,
      "u",
    ),
    [],
    pairedWith({
      reach: {
        ...resultOf("reach"),
        bind: { address: "127.0.0.2", port: 40_553 },
      },
      redeem: { origin: "http://127.0.0.2:40553" },
    }),
  ],
  [
    /the Node minted \{"pairingId":"pairing_other","role":"reader"\}, not .* for the code the client redeemed/u,
    [],
    resultWith("pair", (result) => {
      delete result.state;
      result.pairingId = "pairing_other";
      result.role = "reader";
    }),
  ],
  [
    /the add allowed answer reads .*"kind":"test".*, not/u,
    [],
    answered("add allowed", outcomeIn(record, "test allowed")),
  ],
  [
    /the add allowed answer reads .*"allowPrivate":false.*, not/u,
    [],
    changed((run) => {
      ["add allowed", "test allowed"].forEach((name) => {
        const result = /** @type {Record<string, unknown>} */ (
          outcomeIn(run, name).result
        );
        returnedIn(result).spec.allowPrivate = false;
      });
    }),
  ],
  [
    /the add loopback answer reads .*"state":"failed".*, not/u,
    [],
    resultWith("add loopback", (result) => {
      /** @type {Result} */ (result.receipt).state = "failed";
    }),
  ],
  [
    /the add allowed answer reads .*"returned":"hook_\w+".*, not .*"returned":"hook_/u,
    [],
    resultWith("add allowed", (result) => {
      result.webhook = returnedIn(
        /** @type {Record<string, unknown>} */ (
          outcomeIn(recorded.before.record, "add allowed").result
        ),
      );
    }),
  ],
  [
    /the Node lists the webhooks \["hook_\w+","hook_\w+","hook_\w+","hook_\w+"\], not the owner's/u,
    webhooksWith((items) => {
      const [first] = /** @type {[Result & { spec: Result }]} */ (items);
      items.unshift({
        ...first,
        spec: { ...first.spec, url: "https://public.example/hook" },
      });
    }),
  ],
  [
    /the failed delivery "delivery_\w+" reads .*"state":"delivered".*, not its webhook's/u,
    failedWith((items) => {
      items[0] = { ...items[0], state: "delivered", webhookId: ALLOWED };
    }),
  ],
  [
    /the owner's adds and tests named the webhooks .* and the deliveries .*, not three distinct of each/u,
    [
      ...deliveriesWith(ALLOWED, (items) => {
        items[0].id = deliveryOf("loopback");
      }),
    ],
    changed((run) => {
      const tested = /** @type {Result} */ (
        outcomeIn(run, "test allowed").result
      );
      tested.deliveryId = deliveryOf("loopback");
      run.hits = run.hits.map((hit) => ({
        ...hit,
        body: { ...hit.body, deliveryId: deliveryOf("loopback") },
        delivery: deliveryOf("loopback"),
      }));
    }),
  ],
  [
    /the signed body reads .*"deliveryId":"delivery_\w+".*, not a test event of the delivery/u,
    [],
    hitWith({
      body: { ...record.hits[0]?.body, deliveryId: deliveryOf("loopback") },
    }),
  ],
  [
    new RegExp(
      `the human list shows .*"session\\.idle","session\\.idle"\\] for ${ALLOWED}, not session\\.idle and an empty LAST ERROR cell`,
      "u",
    ),
    [],
    listWith((lines) =>
      lines.map((line) =>
        line.startsWith(ALLOWED) ? `${line}  session.idle` : line,
      ),
    ),
  ],
  [
    new RegExp(
      `the human list shows .*"other-address_refused"\\] for ${LOOPBACK}, not`,
      "u",
    ),
    [],
    listWith((lines) =>
      lines.map((line) =>
        line.startsWith(LOOPBACK)
          ? line.replace(/address_refused\s*$/u, "other-address_refused")
          : line,
      ),
    ),
  ],
];

export { boundFailures, failedWith, returnedIn, reviewFailures };
