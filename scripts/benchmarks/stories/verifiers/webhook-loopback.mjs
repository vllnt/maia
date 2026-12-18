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
 * @typedef {Readonly<{ clientId?: unknown; pairingId?: unknown; role?: unknown; state?: unknown }>} Pairing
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
  "owner preview with --allow-private",
  "operator confirm with --allow-private",
  "operator preview to a public name",
];

/** The operator's steps the docs promise a refusal for. */
const REFUSED = new Set([
  "operator preview with --allow-private",
  "operator confirm with --allow-private",
]);

/** The public receiver the operator previews. */
const PUBLIC = "https://receiver.example/hook";

/** The allowed webhook's URL: the receiver's loopback address and its port. */
const LITERAL = /^http:\/\/127\.0\.0\.1:(\d+)\/hook$/u;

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
  const tested = steps.get(`test ${name}`)?.result;
  const delivery = fieldAt(tested, ["deliveryId"]);
  const target = fieldAt(tested, ["receipt", "target", "id"]);
  expect(
    typeof webhook === "string" &&
      webhook !== "" &&
      typeof delivery === "string" &&
      delivery !== "" &&
      target === webhook,
    `the ${name} add and test named the webhook ${shown(webhook)}, the delivery ${shown(delivery)} and the test's target ${shown(target)}`,
  );
  return { delivery, webhook };
};

/**
 * The origin the Node's reach listens on, from its bind.
 * @param {ReadonlyMap<string, Outcome>} steps @returns {string}
 */
const reachOrigin = (steps) => {
  const reach = steps.get("reach")?.result;
  const address = fieldAt(reach, ["bind", "address"]);
  const port = fieldAt(reach, ["bind", "port"]);
  expect(
    fieldAt(reach, ["applied", "state"]) === "listening" &&
      typeof address === "string" &&
      address !== "" &&
      Number.isInteger(port) &&
      Number(port) > 0,
    `the reach reads ${shown(reach)}, not listening on a bind`,
  );
  return `http://${address}:${String(port)}`;
};

/**
 * The operator paired with this Node: its reach listens on a bind, the
 * client redeemed an operator code at that bind's origin under the
 * story's names, and the Node lists that pairing as an active operator's.
 * @param {ReadonlyMap<string, Outcome>} steps
 */
const checkPairing = (steps) => {
  const redeemed = steps.get("redeem")?.result;
  const wanted = {
    clientId: "story-client",
    name: "story-node",
    origin: reachOrigin(steps),
    role: "operator",
  };
  const { pairingId } = redeemed ?? {};
  expect(
    Object.entries(wanted).every(
      ([key, value]) => fieldAt(redeemed, [key]) === value,
    ) &&
      typeof pairingId === "string" &&
      pairingId !== "",
    `the client redeemed ${shown(redeemed)}, not ${shown(wanted)} with a pairing`,
  );
  const { pairings } = /** @type {{ pairings?: ReadonlyArray<Pairing> }} */ (
    read("node", "pair", "list")
  );
  const pairing = (pairings ?? []).find((item) => item.pairingId === pairingId);
  expect(
    pairing?.clientId === "story-client" &&
      pairing.role === "operator" &&
      pairing.state === "active",
    `the Node lists the pairing ${shown(pairingId)} as ${shown(pairing)}, not story-client's active operator pairing`,
  );
};

/**
 * The owner's preview the operator confirms: an add of the allowed
 * webhook's URL that allows private addresses.
 * @param {ReadonlyMap<string, Outcome>} steps @param {string} literal
 */
const checkOwnerPreview = (steps, literal) => {
  const change = fieldAt(
    steps.get("owner preview with --allow-private")?.result,
    ["change"],
  );
  expect(
    fieldAt(change, ["kind"]) === "add" &&
      fieldAt(change, ["spec", "allowPrivate"]) === true &&
      fieldAt(change, ["spec", "url"]) === literal,
    `the owner's preview for the operator reads ${shown(change)}, not an add of ${literal} that allows private addresses`,
  );
};

/**
 * The paired operator: the Node refuses its add that allows private
 * addresses with `role_denied`, in the rule's words, at its own preview
 * and at its confirmation of the owner's preview of that add, and takes
 * its preview to a public name.
 * @param {ReadonlyMap<string, Outcome>} steps @param {string} literal the allowed webhook's URL
 */
const checkOperator = (steps, literal) => {
  checkPairing(steps);
  checkOwnerPreview(steps, literal);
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
  const change = fieldAt(
    steps.get("operator preview to a public name")?.result,
    ["change"],
  );
  expect(
    fieldAt(change, ["kind"]) === "add" &&
      fieldAt(change, ["spec", "url"]) === PUBLIC &&
      fieldAt(change, ["spec", "allowPrivate"]) === false,
    `the operator's public preview reads ${shown(change)}, not an add of ${PUBLIC} with allowPrivate false`,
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
  const [item] = items ?? [];
  expect(
    item?.webhookId === webhook,
    `the delivery ${delivery} names the webhook ${shown(item?.webhookId)}, not ${webhook}`,
  );
  return /** @type {Delivery} */ (item);
};

/**
 * The Node's deliveries: each refused one dead after one attempt as
 * `address_refused`, and listed as failed; the allowed one delivered after
 * one attempt with no error.
 * @param {ReadonlyArray<{ delivery: string; webhook: string }>} refused @param {{ delivery: string; webhook: string }} allowed
 */
const checkDeliveries = (refused, allowed) => {
  checkRefused(refused);
  const { attempts, errorClass, kind, state } = onlyDelivery(
    allowed.webhook,
    allowed.delivery,
  );
  expect(
    kind === "webhook.test" &&
      state === "delivered" &&
      attempts === 1 &&
      errorClass === undefined,
    `the delivery ${allowed.delivery} is ${shown({ attempts, errorClass, kind, state })}, not a test delivered after one attempt`,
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
 * The owner's webhooks' URLs, as the Node lists them: the allowed one and
 * the refused loopback one at the receiver's loopback address, the refused
 * name one at `localhost` on the same port. Resolves with the allowed URL.
 * @param {ReadonlyMap<string, Webhook>} hooks @param {Readonly<{ allowed: string; localhost: string; loopback: string }>} ids
 * @returns {string}
 */
const checkUrls = (hooks, { allowed, localhost, loopback }) => {
  const urls = [loopback, localhost, allowed].map(
    (id) => hooks.get(id)?.spec?.url,
  );
  const port = LITERAL.exec(String(urls[2]))?.[1];
  const literal = `http://127.0.0.1:${String(port)}/hook`;
  const wanted = [literal, `http://localhost:${String(port)}/named`, literal];
  expect(
    port !== undefined && shown(urls) === shown(wanted),
    `the owner's webhooks reach ${shown(urls)}, not the receiver's loopback address and localhost on one port`,
  );
  return literal;
};

/**
 * The Node's webhooks: the owner's three alone (the operator's refused add
 * wrote nothing), the allowed one alone allowing private addresses, each
 * refused one naming `address_refused` as its last error. Resolves with
 * the allowed webhook's URL (`checkUrls`).
 * @param {Readonly<{ allowed: string; localhost: string; loopback: string }>} ids
 * @returns {string}
 */
const checkWebhooks = (ids) => {
  const { allowed, localhost, loopback } = ids;
  const refused = [loopback, localhost];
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
  return checkUrls(hooks, ids);
};

/**
 * The human list has the owner's three rows alone: each refused webhook's
 * `address_refused` in its LAST ERROR column, and the allowed one's LAST
 * ERROR cell empty, so its row ends with its events.
 * @param {Run} run @param {ReadonlyArray<string>} refused @param {string} allowed
 */
const checkHumanList = (run, refused, allowed) => {
  const [header = "", ...rest] = String(run.list?.text ?? "").split("\n");
  expect(
    run.list?.exit === 0 && /\bLAST ERROR\s*$/u.test(header),
    `the human webhooks list exited ${shown(run.list?.exit)} with the header ${shown(header)}, not one ending in LAST ERROR`,
  );
  const rows = rest.filter((line) => line.trim() !== "");
  expect(
    rows.length === 3,
    `the human list has ${String(rows.length)} rows, not the owner's 3`,
  );
  const rowOf = (/** @type {string} */ id) =>
    rows.find((line) => line.startsWith(`${id} `)) ?? "";
  refused.forEach((id) => {
    expect(
      /\baddress_refused\s*$/u.test(rowOf(id)),
      `the human list shows ${shown(rowOf(id))} for ${id}, not address_refused last`,
    );
  });
  expect(
    /\bsession\.idle\s*$/u.test(rowOf(allowed)),
    `the human list shows ${shown(rowOf(allowed))} for ${allowed}, not a row whose LAST ERROR is empty`,
  );
};

verify(import.meta.url, () => {
  const run = recorded();
  const steps = stepsOf(run);
  const loopback = madeBy(steps, "loopback");
  const localhost = madeBy(steps, "localhost");
  const allowed = madeBy(steps, "allowed");
  const refused = [loopback, localhost];
  checkReceiver(run, allowed.delivery);
  checkDeliveries(refused, allowed);
  const literal = checkWebhooks({
    allowed: allowed.webhook,
    localhost: localhost.webhook,
    loopback: loopback.webhook,
  });
  checkOperator(steps, literal);
  checkHumanList(
    run,
    refused.map(({ webhook }) => webhook),
    allowed.webhook,
  );
});
