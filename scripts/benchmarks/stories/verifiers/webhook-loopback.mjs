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
 * @typedef {Readonly<{ code?: unknown; command?: unknown; exit?: unknown; message?: unknown; piped?: Answer; result?: Answer }>} Outcome
 * @typedef {Readonly<{ name?: unknown; outcome?: Outcome }>} Step
 * @typedef {Readonly<{ body?: Answer; delivery?: unknown; method?: unknown; path?: unknown; signed?: unknown }>} Hit
 * @typedef {Readonly<{ hits?: ReadonlyArray<Hit>; list?: Readonly<{ exit?: unknown; text?: unknown }>; steps?: ReadonlyArray<Step> }>} Run
 * @typedef {Readonly<{ attempts?: unknown; errorClass?: unknown; eventId?: unknown; id?: unknown; kind?: unknown; state?: unknown; webhookId?: unknown }>} Delivery
 * @typedef {Readonly<{ id?: unknown; lastErrorClass?: unknown; spec?: Readonly<{ allowPrivate?: unknown; url?: unknown }> }>} Webhook
 * @typedef {Readonly<{ clientId?: unknown; pairingId?: unknown; role?: unknown; state?: unknown }>} Pairing
 */

/** The human `webhooks list`'s columns, in order. */
const COLUMNS = ["WEBHOOK", "STATE", "REVISION", "URL", "EVENTS", "LAST ERROR"];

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

/** The person on the Node's machine, who makes the owner's adds and preview. */
const OWNER = "actor_local_user";

/** A paired operator's add of a webhook to `url`, after `maia --json`. @param {string} url */
const operatorAdd = (url) => [
  "--node",
  "story-node",
  "webhooks",
  "add",
  "--url",
  url,
  "--secret-env",
  "MAIA_WEBHOOK_SECRET_STORY",
  "--event",
  "session.idle",
];

/** The IDs of a preview its confirmation sends. */
const PIPED = ["commandId", "inputDigest", "method", "webhookId"];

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

/** Whether an answer names a command, and its receipt that same one. @param {unknown} result */
const ownCommand = (result) => {
  const commandId = fieldAt(result, ["commandId"]);
  return (
    typeof commandId === "string" &&
    commandId !== "" &&
    fieldAt(result, ["receipt", "commandId"]) === commandId
  );
};

/**
 * A confirmed change of `kind` by the owner: its receipt succeeded for its
 * own command, and targets, as a webhook, the one its answer returns,
 * whose permission is `allowPrivate`. Resolves with that webhook's URL.
 * @param {ReadonlyMap<string, Outcome>} steps @param {string} step @param {Readonly<{ allowPrivate: boolean; kind: string; webhook: unknown }>} wanted
 */
const confirmedChange = (steps, step, { allowPrivate, kind, webhook }) => {
  const result = steps.get(step)?.result;
  const value = (/** @type {ReadonlyArray<string>} */ path) =>
    fieldAt(result, path);
  const facts = {
    actor: value(["receipt", "actorId"]),
    allowPrivate: value(["webhook", "spec", "allowPrivate"]),
    kind: value(["kind"]),
    method: value(["receipt", "method"]),
    returned: value(["webhook", "id"]),
    sameCommand: ownCommand(result),
    state: value(["receipt", "state"]),
    target: value(["receipt", "target", "type"]),
  };
  const good = {
    actor: OWNER,
    allowPrivate,
    kind,
    method: "webhooks.change.confirm",
    returned: webhook,
    sameCommand: true,
    state: "succeeded",
    target: "webhook",
  };
  expect(
    shown(facts) === shown(good),
    `the ${step} answer reads ${shown(facts)}, not ${shown(good)}`,
  );
  return value(["webhook", "spec", "url"]);
};

/** An owner step's command ID, receipt ID and the revision its receipt committed. @param {ReadonlyMap<string, Outcome>} steps @param {string} step */
const confirmationOf = (steps, step) => {
  const result = steps.get(step)?.result;
  return {
    command: fieldAt(result, ["commandId"]),
    receipt: fieldAt(result, ["receipt", "receiptId"]),
    revision: fieldAt(result, ["receipt", "aggregateRevision"]),
  };
};

/** A decimal-string revision as a number; anything else as undefined. @param {unknown} revision */
const revisionOf = (revision) =>
  typeof revision === "string" && /^(?:0|[1-9]\d*)$/u.test(revision)
    ? BigInt(revision)
    : undefined;

/**
 * The owner's test of `name`: a confirmed test of the added webhook, by
 * its own command and receipt, not the add's, committed at a later
 * revision of that webhook than the add, which returns the webhook at the
 * add's URL. Resolves with the add's and the test's confirmations.
 * @param {ReadonlyMap<string, Outcome>} steps @param {string} name @param {Readonly<{ allowPrivate: boolean; url: unknown; webhook: unknown }>} added
 */
const checkTested = (steps, name, { allowPrivate, url, webhook }) => {
  const tested = confirmedChange(steps, `test ${name}`, {
    allowPrivate,
    kind: "test",
    webhook,
  });
  expect(
    tested === url,
    `the ${name} test returned the webhook at ${shown(tested)}, not the add's ${shown(url)}`,
  );
  const added = confirmationOf(steps, `add ${name}`);
  const own = confirmationOf(steps, `test ${name}`);
  expect(
    [added.receipt, own.receipt].every(
      (receipt) => typeof receipt === "string" && receipt !== "",
    ),
    `the ${name} add and test named the receipts ${shown(added.receipt)} and ${shown(own.receipt)}, not one each`,
  );
  expect(
    own.command !== added.command && own.receipt !== added.receipt,
    `the ${name} test's confirmation ${shown({ command: own.command, receipt: own.receipt })} is not its own, apart from the add's ${shown({ command: added.command, receipt: added.receipt })}`,
  );
  const addedAt = revisionOf(added.revision);
  const testedAt = revisionOf(own.revision);
  expect(
    addedAt !== undefined && testedAt !== undefined && testedAt > addedAt,
    `the ${name} test's receipt committed revision ${shown(own.revision)}, not one after the add's ${shown(added.revision)}`,
  );
  return [added, own];
};

/**
 * The webhook and the delivery the owner's add and test of `name` made,
 * each a confirmed change of its own kind with the scenario's permission.
 * @param {ReadonlyMap<string, Outcome>} steps @param {string} name @param {boolean} allowPrivate
 */
const madeBy = (steps, name, allowPrivate) => {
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
  const url = confirmedChange(steps, `add ${name}`, {
    allowPrivate,
    kind: "add",
    webhook,
  });
  const confirmations = checkTested(steps, name, {
    allowPrivate,
    url,
    webhook,
  });
  return { confirmations, delivery, url, webhook };
};

/**
 * Each of the owner's webhooks, deliveries and confirmations is its own:
 * three distinct webhooks and deliveries, and six distinct command IDs
 * and receipt IDs across the six adds and tests.
 * @param {ReadonlyArray<{ confirmations: ReadonlyArray<{ command: unknown; receipt: unknown }>; delivery: string; webhook: string }>} made
 */
const checkDistinct = (made) => {
  const webhooks = new Set(made.map(({ webhook }) => webhook));
  const deliveries = new Set(made.map(({ delivery }) => delivery));
  expect(
    webhooks.size === made.length && deliveries.size === made.length,
    `the owner's adds and tests named the webhooks ${shown(made.map(({ webhook }) => webhook))} and the deliveries ${shown(made.map(({ delivery }) => delivery))}, not three distinct of each`,
  );
  const confirmations = made.flatMap(({ confirmations }) => confirmations);
  const commands = confirmations.map(({ command }) => command);
  const receipts = confirmations.map(({ receipt }) => receipt);
  expect(
    new Set(commands).size === commands.length &&
      new Set(receipts).size === receipts.length,
    `the owner's adds and tests named the commands ${shown(commands)} and the receipts ${shown(receipts)}, not six distinct of each`,
  );
};

/**
 * The origin the reach's answer names, from the bind it reads; the Node's
 * live reach state is not read.
 * @param {ReadonlyMap<string, Outcome>} steps @returns {string}
 */
const reachOrigin = (steps) => {
  const { command, result: reach } = steps.get("reach") ?? {};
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
  const asked = [
    "node",
    "reach",
    "enable",
    `${address}:${String(port)}`,
    "--yes",
  ];
  expect(
    shown(command) === shown(asked),
    `the reach ran ${shown(command)}, not ${shown(asked)} for the bind it reads`,
  );
  return `http://${address}:${String(port)}`;
};

/**
 * The Node minted the code the client redeemed: a pending operator
 * pairing with the redeemed pairing's ID.
 * @param {ReadonlyMap<string, Outcome>} steps @param {unknown} pairingId
 */
const checkMinted = (steps, pairingId) => {
  const minted = steps.get("pair")?.result;
  const wanted = { pairingId, role: "operator", state: "pending" };
  expect(
    shown(minted) === shown(wanted),
    `the Node minted ${shown(minted)}, not ${shown(wanted)} for the code the client redeemed`,
  );
};

/**
 * The operator paired with this Node: its reach's answer reads a bind, the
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
  checkMinted(steps, pairingId);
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
  const { command, result } =
    steps.get("owner preview with --allow-private") ?? {};
  const change = fieldAt(result, ["change"]);
  expect(
    fieldAt(change, ["kind"]) === "add" &&
      fieldAt(change, ["spec", "allowPrivate"]) === true &&
      fieldAt(change, ["spec", "url"]) === literal,
    `the owner's preview for the operator reads ${shown(change)}, not an add of ${literal} that allows private addresses`,
  );
  const ids = PIPED.map((key) => fieldAt(result, [key]));
  expect(
    fieldAt(result, ["method"]) === "webhooks.change.preview" &&
      fieldAt(result, ["actorId"]) === OWNER &&
      ids.every((id) => typeof id === "string" && id !== ""),
    `the owner's preview reads ${shown(result)}, not a whole preview by ${OWNER}`,
  );
  const asked = [
    ...operatorAdd(literal).slice(2),
    "--allow-private",
    "--dry-run",
  ];
  expect(
    shown(command) === shown(asked),
    `the owner's preview ran ${shown(command)}, not ${shown(asked)}`,
  );
  return result;
};

/**
 * Each of the operator's steps ran as the runner says, against the paired
 * Node: its own preview, the confirmation of the owner's preview with that
 * preview's IDs piped in, and the public preview.
 * @param {ReadonlyMap<string, Outcome>} steps @param {string} literal @param {Answer | undefined} owner the owner's preview
 */
const checkOperatorCommands = (steps, literal, owner) => {
  const wanted = {
    "operator confirm with --allow-private": [
      "--node",
      "story-node",
      "webhooks",
      "add",
      "--confirm-stdin",
    ],
    "operator preview to a public name": [...operatorAdd(PUBLIC), "--dry-run"],
    "operator preview with --allow-private": [
      ...operatorAdd(literal),
      "--allow-private",
      "--dry-run",
    ],
  };
  Object.entries(wanted).forEach(([name, asked]) => {
    const command = steps.get(name)?.command;
    expect(
      shown(command) === shown(asked),
      `the ${name} ran ${shown(command)}, not ${shown(asked)}`,
    );
  });
  checkPiped(steps, owner);
};

/**
 * The operator's confirmation sent the owner's preview: the IDs the runner
 * piped are the preview's own.
 * @param {ReadonlyMap<string, Outcome>} steps @param {Answer | undefined} owner
 */
const checkPiped = (steps, owner) => {
  const piped = steps.get("operator confirm with --allow-private")?.piped;
  const sent = Object.fromEntries(
    PIPED.map((key) => [key, fieldAt(owner, [key])]),
  );
  expect(
    shown(piped) === shown(sent),
    `the operator's confirmation sent ${shown(piped)}, not the owner's preview ${shown(sent)}`,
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
  const owner = checkOwnerPreview(steps, literal);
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
  checkOperatorCommands(steps, literal, owner);
};

/**
 * The receiver took one request: the allowed webhook's delivery, a POST
 * to its path, signed with the story's value. Nothing reached it for a
 * refused webhook. Resolves with the event the signed body names.
 * @param {Run} run @param {string} allowed @returns {unknown}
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
  const eventId = fieldAt(hit.body, ["eventId"]);
  expect(
    fieldAt(hit.body, ["deliveryId"]) === allowed &&
      fieldAt(hit.body, ["kind"]) === "webhook.test" &&
      typeof eventId === "string" &&
      eventId !== "",
    `the signed body reads ${shown(hit.body)}, not a test event of the delivery ${allowed}`,
  );
  return eventId;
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
 * one attempt with no error, for the event the signed body names.
 * @param {ReadonlyArray<{ delivery: string; webhook: string }>} refused @param {{ delivery: string; webhook: string }} allowed @param {unknown} signedEvent
 */
const checkDeliveries = (refused, allowed, signedEvent) => {
  const own = checkRefused(refused);
  const { attempts, errorClass, eventId, kind, state } = onlyDelivery(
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
  expect(
    eventId === signedEvent,
    `the signed body names the event ${shown(signedEvent)}, not the delivery ${allowed.delivery}'s ${shown(eventId)}`,
  );
  checkFailed(refused, own);
};

/**
 * The Node's failed deliveries: the refused ones alone, each row as its
 * webhook's own list shows it.
 * @param {ReadonlyArray<{ delivery: string; webhook: string }>} refused @param {ReadonlyMap<string, Delivery>} own
 */
const checkFailed = (refused, own) => {
  const { items } = /** @type {{ items?: ReadonlyArray<Delivery> }} */ (
    read("webhooks", "deliveries", "--failed")
  );
  const failed = (items ?? []).map(({ id }) => String(id)).sort();
  const wanted = refused.map(({ delivery }) => delivery).sort();
  expect(
    shown(failed) === shown(wanted),
    `the Node lists the failed deliveries ${shown(failed)}, not ${shown(wanted)}`,
  );
  (items ?? []).forEach((item) => {
    const row = rowFacts(item);
    const its = rowFacts(own.get(String(item.id)));
    expect(
      shown(row) === shown(its),
      `the failed delivery ${shown(item.id)} reads ${shown(row)}, not its webhook's ${shown(its)}`,
    );
  });
};

/** The fields a delivery's rows must agree on. @param {Delivery | undefined} item */
const rowFacts = (item) => ({
  attempts: item?.attempts,
  errorClass: item?.errorClass,
  eventId: item?.eventId,
  kind: item?.kind,
  state: item?.state,
  webhookId: item?.webhookId,
});

/**
 * Each refused delivery: a test, dead after one attempt as
 * `address_refused`.
 * Resolves with each refused delivery as its webhook's list shows it.
 * @param {ReadonlyArray<{ delivery: string; webhook: string }>} refused
 * @returns {ReadonlyMap<string, Delivery>}
 */
const checkRefused = (refused) => {
  /** @type {Map<string, Delivery>} */
  const own = new Map();
  refused.forEach(({ delivery, webhook }) => {
    const item = onlyDelivery(webhook, delivery);
    own.set(delivery, item);
    const { attempts, errorClass, kind, state } = item;
    expect(
      kind === "webhook.test" &&
        state === "dead" &&
        attempts === 1 &&
        errorClass === "address_refused",
      `the delivery ${delivery} is ${shown({ attempts, errorClass, kind, state })}, not a test dead after one attempt as address_refused`,
    );
  });
  return own;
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
 * @param {Readonly<{ allowed: string; localhost: string; loopback: string }>} ids @param {ReadonlyMap<string, unknown>} added each webhook's URL as its add returned it
 * @returns {string}
 */
const checkWebhooks = (ids, added) => {
  const { allowed, localhost, loopback } = ids;
  const refused = [loopback, localhost];
  const { items } = /** @type {{ items?: ReadonlyArray<Webhook> }} */ (
    read("webhooks", "list")
  );
  const listed = (items ?? []).map((hook) => hook.id);
  const wanted = [...refused, allowed].sort();
  expect(
    shown([...listed].sort()) === shown(wanted),
    `the Node lists the webhooks ${shown(listed)}, not the owner's ${shown(wanted)}`,
  );
  const hooks = new Map((items ?? []).map((hook) => [String(hook.id), hook]));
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
  const literal = checkUrls(hooks, ids);
  checkAdded(hooks, ids, added);
  return literal;
};

/**
 * Each webhook the Node lists is at the URL its add returned.
 * @param {ReadonlyMap<string, Webhook>} hooks @param {Readonly<Record<string, string>>} ids @param {ReadonlyMap<string, unknown>} added
 */
const checkAdded = (hooks, ids, added) => {
  Object.entries(ids).forEach(([name, id]) => {
    const url = hooks.get(id)?.spec?.url;
    expect(
      url === added.get(id),
      `the Node lists the ${name} webhook at ${shown(url)}, not the ${shown(added.get(id))} its add returned`,
    );
  });
};

/**
 * The human list's rows, each as its cells under the header's columns.
 * @param {Run} run @returns {ReadonlyArray<ReadonlyArray<string>>}
 */
const humanRows = (run) => {
  const [header = "", ...rest] = String(run.list?.text ?? "").split("\n");
  const columns = header.trim().split(/\s{2,}/u);
  expect(
    run.list?.exit === 0 && shown(columns) === shown(COLUMNS),
    `the human webhooks list exited ${shown(run.list?.exit)} with the header ${shown(header)}, not the columns ${shown(COLUMNS)}`,
  );
  const starts = COLUMNS.map((name) => header.indexOf(name));
  const cellsOf = (/** @type {string} */ line) =>
    starts.map((start, index) =>
      line.slice(start, starts[index + 1] ?? line.length).trim(),
    );
  return rest.filter((line) => line.trim() !== "").map(cellsOf);
};

/**
 * The human list has the owner's three rows alone: each refused webhook's
 * `address_refused` in its LAST ERROR column, and the allowed one's LAST
 * ERROR cell empty, so its row ends with its events.
 * @param {Run} run @param {ReadonlyArray<string>} refused @param {string} allowed
 */
const checkHumanList = (run, refused, allowed) => {
  const rows = humanRows(run);
  expect(
    rows.length === 3,
    `the human list has ${String(rows.length)} rows, not the owner's 3`,
  );
  const rowOf = (/** @type {string} */ id) =>
    rows.find(([webhook]) => webhook === id) ?? [];
  refused.forEach((id) => {
    const cells = rowOf(id);
    expect(
      cells[4] === "session.idle" && cells[5] === "address_refused",
      `the human list shows ${shown(cells)} for ${id}, not session.idle and address_refused in its EVENTS and LAST ERROR cells`,
    );
  });
  const cells = rowOf(allowed);
  expect(
    cells[4] === "session.idle" && cells[5] === "",
    `the human list shows ${shown(cells)} for ${allowed}, not session.idle and an empty LAST ERROR cell`,
  );
};

verify(import.meta.url, () => {
  const run = recorded();
  const steps = stepsOf(run);
  const loopback = madeBy(steps, "loopback", false);
  const localhost = madeBy(steps, "localhost", false);
  const allowed = madeBy(steps, "allowed", true);
  const refused = [loopback, localhost];
  checkDistinct([loopback, localhost, allowed]);
  const signedEvent = checkReceiver(run, allowed.delivery);
  checkDeliveries(refused, allowed, signedEvent);
  const literal = checkWebhooks(
    {
      allowed: allowed.webhook,
      localhost: localhost.webhook,
      loopback: loopback.webhook,
    },
    new Map(
      [loopback, localhost, allowed].map(({ url, webhook }) => [webhook, url]),
    ),
  );
  checkOperator(steps, literal);
  checkHumanList(
    run,
    refused.map(({ webhook }) => webhook),
    allowed.webhook,
  );
});
