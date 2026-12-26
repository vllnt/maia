import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { changedIn, copied, keyIn } from "../../verifier-cases.mjs";

/**
 * The webhook-loopback verifier's cases. Its record and world are what the
 * runner recorded on a Node of 0.1.0-canary.466 (dfed7b4cd, after #646)
 * with the stand-in agent, and what that Node answered the verifier after
 * the run. `before` is the record of the same runner on 0.1.0-canary.461,
 * before #646: the loopback receiver took all three webhooks' tests, and
 * the paired operator's preview and its confirmation of the owner's
 * preview both succeeded, which added its webhook.
 *
 * @typedef {import("../../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../../verifier-cases.mjs").Result} Result
 * @typedef {import("../../verifier-cases.mjs").World} World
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
          "../../../../fixtures/bench-stories/networking/webhook-loopback.json",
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

export {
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
  webhookOf,
  webhooksWith,
};
