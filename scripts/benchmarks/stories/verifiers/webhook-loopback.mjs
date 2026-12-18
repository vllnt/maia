import { readFileSync } from "node:fs";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): each
 * command it ran, with its exit code and its error's code and message, or
 * its answer; the human `webhooks list`; and each request its loopback
 * receiver took. The verifier checks the record against webhooks.mdx
 * ("Where a webhook may send"), then asks the Node for its webhooks and
 * their deliveries.
 * @typedef {Readonly<Record<string, unknown>>} Answer
 * @typedef {Readonly<{ code?: unknown; exit?: unknown; message?: unknown; result?: Answer }>} Outcome
 * @typedef {Readonly<{ name?: unknown; outcome?: Outcome }>} Step
 * @typedef {Readonly<{ delivery?: unknown; method?: unknown; path?: unknown; signed?: unknown }>} Hit
 * @typedef {Readonly<{ hits?: ReadonlyArray<Hit>; list?: Readonly<{ exit?: unknown; text?: unknown }>; steps?: ReadonlyArray<Step> }>} Run
 * @typedef {Readonly<{ attempts?: unknown; errorClass?: unknown; id?: unknown; kind?: unknown; state?: unknown; webhookId?: unknown }>} Delivery
 * @typedef {Readonly<{ id?: unknown; lastErrorClass?: unknown; spec?: Readonly<{ allowPrivate?: unknown; url?: unknown }> }>} Webhook
 */

/** The steps the runner plans, in its order. */
const PLANNED = [
  "add loopback",
  "test loopback",
  "add localhost",
  "test localhost",
  "add allowed",
  "test allowed",
  "reach",
  "pair",
  "redeem",
  "operator preview with --allow-private",
  "operator confirm with --allow-private",
  "operator preview to a public name",
];

/** The operator's steps the docs promise a refusal for. */
const REFUSED = new Set([
  "operator preview with --allow-private",
  "operator confirm with --allow-private",
]);

/** The words the Node gives when it refuses a paired client's add. */
const OPERATOR_REFUSAL =
  "A paired client adds a webhook that reaches public addresses only. Add one that may reach the Node's loopback or private network on the Node's machine.";

/** The run's record. @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined) unsupported("the runner recorded no webhook steps");
  const run = /** @type {Run} */ (JSON.parse(readFileSync(path, "utf8")));
  return run;
};

/** A value as JSON text, for a reason. @param {unknown} value */
const shown = (value) => JSON.stringify(value) ?? "nothing";

/** A field of an answer, by path. @param {unknown} value @param {ReadonlyArray<string>} path */
const fieldAt = (value, path) =>
  path.reduce(
    (/** @type {unknown} */ at, key) =>
      at !== null && typeof at === "object"
        ? /** @type {Record<string, unknown>} */ (at)[key]
        : undefined,
    value,
  );

/**
 * Each planned step, once and in order; each that must succeed exited 0.
 * @param {Run} run @returns {ReadonlyMap<string, Outcome>}
 */
const stepsOf = (run) => {
  const names = (run.steps ?? []).map(({ name }) => name);
  expect(
    shown(names) === shown(PLANNED),
    `the run took the steps ${shown(names)}, not ${shown(PLANNED)}`,
  );
  const steps = new Map(
    (run.steps ?? []).map(({ name, outcome }) => [String(name), outcome ?? {}]),
  );
  steps.forEach((outcome, name) => {
    if (!REFUSED.has(name))
      expect(
        outcome.exit === 0,
        `${name} exited ${shown(outcome.exit)} with ${shown(outcome.code ?? "no error")}`,
      );
  });
  return steps;
};

/**
 * The webhook and the delivery the owner's add and test of `name` made.
 * @param {ReadonlyMap<string, Outcome>} steps @param {string} name
 */
const madeBy = (steps, name) => {
  const webhook = fieldAt(steps.get(`add ${name}`)?.result, [
    "receipt",
    "target",
    "id",
  ]);
  const delivery = fieldAt(steps.get(`test ${name}`)?.result, ["deliveryId"]);
  expect(
    typeof webhook === "string" && typeof delivery === "string",
    `the ${name} add and test named the webhook ${shown(webhook)} and the delivery ${shown(delivery)}`,
  );
  return { delivery, webhook };
};

/**
 * The paired operator: the Node refuses its add that allows private
 * addresses with `role_denied`, in the rule's words, at the preview and at
 * the confirmation, and takes its preview to a public name.
 * @param {ReadonlyMap<string, Outcome>} steps
 */
const checkOperator = (steps) => {
  expect(
    fieldAt(steps.get("redeem")?.result, ["role"]) === "operator",
    `the client redeemed the role ${shown(fieldAt(steps.get("redeem")?.result, ["role"]))}, not operator`,
  );
  REFUSED.forEach((name) => {
    const { code, exit, message } = steps.get(name) ?? {};
    expect(
      exit === 77 && code === "role_denied",
      `the ${name} exited ${shown(exit)} with ${shown(code ?? "no error")}, not 77 role_denied`,
    );
    expect(
      message === OPERATOR_REFUSAL,
      `the ${name} was refused with ${shown(message)}, not the rule's words`,
    );
  });
  const preview = steps.get("operator preview to a public name")?.result;
  expect(
    fieldAt(preview, ["change", "spec", "allowPrivate"]) === false,
    `the operator's public preview named allowPrivate ${shown(fieldAt(preview, ["change", "spec", "allowPrivate"]))}, not false`,
  );
};

/**
 * The receiver took one request: the allowed webhook's delivery, a POST
 * to its path, signed with the story's value. Nothing reached it for a
 * refused webhook.
 * @param {Run} run @param {string} allowed
 */
const checkReceiver = (run, allowed) => {
  const hits = run.hits ?? [];
  expect(
    hits.length === 1,
    `the loopback receiver took ${String(hits.length)} requests, not the allowed webhook's one`,
  );
  const [hit] = hits;
  expect(
    hit?.delivery === allowed && hit.method === "POST" && hit.path === "/hook",
    `the receiver took ${shown(hit)}, not a POST of ${allowed} to /hook`,
  );
  expect(
    hit.signed === true,
    `the delivery ${allowed} reached the receiver unsigned or signed with another value`,
  );
};

/**
 * One delivery of a webhook, as the Node lists it.
 * @param {string} webhook @param {string} delivery @returns {Delivery}
 */
const onlyDelivery = (webhook, delivery) => {
  const { items } = /** @type {{ items?: ReadonlyArray<Delivery> }} */ (
    read("webhooks", "deliveries", "--webhook", webhook)
  );
  expect(
    shown((items ?? []).map(({ id }) => id)) === shown([delivery]),
    `the Node lists the deliveries ${shown((items ?? []).map(({ id }) => id))} for ${webhook}, not ${delivery} alone`,
  );
  return /** @type {Delivery} */ ((items ?? [])[0]);
};

/**
 * The Node's deliveries: each refused one dead after one attempt as
 * `address_refused`, and listed as failed; the allowed one delivered after
 * one attempt with no error.
 * @param {ReadonlyArray<{ delivery: string; webhook: string }>} refused @param {{ delivery: string; webhook: string }} allowed
 */
const checkDeliveries = (refused, allowed) => {
  checkRefused(refused);
  const { attempts, errorClass, state } = onlyDelivery(
    allowed.webhook,
    allowed.delivery,
  );
  expect(
    state === "delivered" && attempts === 1 && errorClass === undefined,
    `the delivery ${allowed.delivery} is ${shown({ attempts, errorClass, state })}, not delivered after one attempt`,
  );
  const { items } = /** @type {{ items?: ReadonlyArray<Delivery> }} */ (
    read("webhooks", "deliveries", "--failed")
  );
  const failed = (items ?? []).map(({ id }) => String(id)).sort();
  const wanted = refused.map(({ delivery }) => delivery).sort();
  expect(
    shown(failed) === shown(wanted),
    `the Node lists the failed deliveries ${shown(failed)}, not ${shown(wanted)}`,
  );
};

/**
 * Each refused delivery: a test, dead after one attempt as
 * `address_refused`.
 * @param {ReadonlyArray<{ delivery: string; webhook: string }>} refused
 */
const checkRefused = (refused) => {
  refused.forEach(({ delivery, webhook }) => {
    const { attempts, errorClass, kind, state } = onlyDelivery(
      webhook,
      delivery,
    );
    expect(
      kind === "webhook.test" &&
        state === "dead" &&
        attempts === 1 &&
        errorClass === "address_refused",
      `the delivery ${delivery} is ${shown({ attempts, errorClass, kind, state })}, not a test dead after one attempt as address_refused`,
    );
  });
};

/**
 * The Node's webhooks: the owner's three alone (the operator's refused add
 * wrote nothing), the allowed one alone allowing private addresses, each
 * refused one naming `address_refused` as its last error.
 * @param {ReadonlyArray<string>} refused @param {string} allowed
 */
const checkWebhooks = (refused, allowed) => {
  const { items } = /** @type {{ items?: ReadonlyArray<Webhook> }} */ (
    read("webhooks", "list")
  );
  const hooks = new Map((items ?? []).map((hook) => [String(hook.id), hook]));
  const wanted = [...refused, allowed].sort();
  expect(
    shown([...hooks.keys()].sort()) === shown(wanted),
    `the Node lists the webhooks ${shown([...hooks.keys()].sort())}, not the owner's ${shown(wanted)}`,
  );
  refused.forEach((id) => {
    const hook = hooks.get(id);
    expect(
      hook?.spec?.allowPrivate === false &&
        hook.lastErrorClass === "address_refused",
      `the webhook ${id} reads allowPrivate ${shown(hook?.spec?.allowPrivate)} and last error ${shown(hook?.lastErrorClass)}, not false and address_refused`,
    );
  });
  const open = hooks.get(allowed);
  expect(
    open?.spec?.allowPrivate === true && open.lastErrorClass === undefined,
    `the webhook ${allowed} reads allowPrivate ${shown(open?.spec?.allowPrivate)} and last error ${shown(open?.lastErrorClass)}, not true and none`,
  );
};

/**
 * The human list shows each refused webhook's `address_refused` in its
 * LAST ERROR column, and an empty cell for the allowed one.
 * @param {Run} run @param {ReadonlyArray<string>} refused @param {string} allowed
 */
const checkHumanList = (run, refused, allowed) => {
  const lines = String(run.list?.text ?? "").split("\n");
  expect(
    run.list?.exit === 0 && /\bLAST ERROR\s*$/u.test(lines[0] ?? ""),
    `the human webhooks list exited ${shown(run.list?.exit)} with the header ${shown(lines[0])}, not one ending in LAST ERROR`,
  );
  const rowOf = (/** @type {string} */ id) =>
    lines.find((line) => line.startsWith(id)) ?? "";
  refused.forEach((id) => {
    expect(
      /\baddress_refused\s*$/u.test(rowOf(id)),
      `the human list shows ${shown(rowOf(id))} for ${id}, not address_refused last`,
    );
  });
  expect(
    rowOf(allowed) !== "" && !rowOf(allowed).includes("address_refused"),
    `the human list shows ${shown(rowOf(allowed))} for ${allowed}, not a row with no error`,
  );
};

verify(import.meta.url, () => {
  const run = recorded();
  const steps = stepsOf(run);
  const refused = [madeBy(steps, "loopback"), madeBy(steps, "localhost")];
  const allowed = madeBy(steps, "allowed");
  checkOperator(steps);
  checkReceiver(run, allowed.delivery);
  checkDeliveries(refused, allowed);
  const hooks = refused.map(({ webhook }) => webhook);
  checkWebhooks(hooks, allowed.webhook);
  checkHumanList(run, hooks, allowed.webhook);
});
