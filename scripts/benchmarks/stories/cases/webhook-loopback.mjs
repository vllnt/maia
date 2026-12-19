import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  changedIn,
  copied,
  keyIn,
  recordedIn,
  resultIn,
} from "../verifier-cases.mjs";

/**
 * The webhook-loopback verifier's cases. Its record and world are what the
 * runner recorded on a Node of 0.1.0-canary.466 (dfed7b4cd, after #646)
 * with the stand-in agent, and what that Node answered the verifier after
 * the run. `before` is the record of the same runner on 0.1.0-canary.461,
 * before #646: the loopback receiver took all three webhooks' tests, and
 * the paired operator's preview and its confirmation of the owner's
 * preview both succeeded, which added its webhook.
 *
 * @typedef {import("../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../verifier-cases.mjs").Result} Result
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {{ name: string; outcome: Record<string, unknown> }} Step
 * @typedef {{ body: Record<string, unknown>; delivery: string; method: string; path: string; signed: boolean }} Hit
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

/** The paired operator's own steps that #646 changed. */
const OPERATOR_STEPS = [
  "operator preview with --allow-private",
  "operator confirm with --allow-private",
];

/** The record with the named steps as the same runner recorded them before #646. @param {ReadonlyArray<string>} names */
const beforeOperator = (names) =>
  changed((run) => {
    run.steps = run.steps.map((step) =>
      names.includes(step.name)
        ? { ...step, outcome: outcomeIn(recorded.before.record, step.name) }
        : step,
    );
  });

/** The record with a step's answer changed in place. @param {string} name @param {(result: Record<string, unknown>) => void} change */
const resultWith = (name, change) =>
  changed((run) => {
    change(
      /** @type {{ result: Record<string, unknown> }} */ (outcomeIn(run, name))
        .result,
    );
  });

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

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  ...recordFailures,
  ...nodeFailures,
  ...boundFailures,
  ...reviewFailures,
  ...thirdFailures,
  ...lastFailures,
];
