import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { readyNode, runProgram, tearDown } from "../harness/measure-node.mjs";
import { freePort, lastJson, REACH_ADDRESS } from "../harness/reach-probe.mjs";
import { runVerifier, verifiedRuns } from "../harness/verified-story.mjs";
import { at } from "../onboarding/drive.mjs";

/**
 * The webhook-loopback story's runner, on two default Nodes with the
 * stand-in agent, as webhooks.mdx ("Where a webhook may send") describes.
 * On the story's Node, the person on its machine adds three webhooks to
 * one receiver the runner serves on the Node's loopback, and sends each a
 * test event (`maia webhooks test`):
 *
 * - one at the loopback address without `--allow-private`;
 * - one at a name that resolves to loopback (`localhost`), without it;
 * - one at the loopback address with `--allow-private`.
 *
 * The Node then listens on a private address (`maia node reach enable`)
 * and mints an operator code; the second Node's CLI redeems it and, as
 * that paired operator, previews a webhook that allows private addresses,
 * confirms the owner's own preview of that webhook (`--confirm-stdin`,
 * which sends the confirmation alone), and previews one to a public name.
 * The runner records each story command's arguments and exit code, and its
 * error's code and message or its answer without a preview's proof; the
 * mint's pairing ID, role and state, never its code; the IDs of the
 * preview it pipes to the confirmation; the human `webhooks list`'s exit
 * and text; and
 * each request the receiver took: its path, its delivery ID, whether its
 * signature verifies with the story's signing value, and the signed body's
 * delivery ID, event ID and kind. It does not record its delivery polls.
 * The story's verifier judges that record (`MAIA_BENCH_EXPECTED`) and asks
 * the Node for its webhooks and deliveries.
 *
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {import("../harness/measure-node.mjs").Ready} Ready
 * @typedef {Readonly<{ ms: number; settings: ReadonlyArray<string> }>} Sample one run's time and the settings its Nodes needed
 * @typedef {import("../harness/measure-node.mjs").Product} Product
 * @typedef {Readonly<Record<string, unknown>>} Answer the Node's answer to a command
 * @typedef {Readonly<{ code?: unknown; command: ReadonlyArray<string>; exit: number | null; message?: unknown; piped?: Answer; result?: Answer }>} Outcome a command's arguments after `maia --json`, and what it printed: its exit code, and its error's code and message or its answer
 * @typedef {Readonly<{ name: string; outcome: Outcome }>} Step
 * @typedef {Readonly<{ body: Answer; delivery: string; method: string; path: string; signed: boolean }>} Hit a request the receiver took
 */

const STORY = "webhook-loopback";

/** The variable that names the story's signing value, as the rule asks. */
const SECRET_ENV = "MAIA_WEBHOOK_SECRET_STORY";

/** A plainly made-up signing value, 32 bytes or more; never a real secret. */
const SIGNING = "fake-webhook-signing-value-for-tests-only-0000";

/** The event every webhook of the story subscribes to. */
const EVENT = "session.idle";

/** The public receiver the operator previews; nothing is ever sent to it. */
const PUBLIC = "https://receiver.example/hook";

/** Delivery states that end a delivery. */
const ENDED = new Set(["dead", "delivered"]);

/** The named fields of an answer alone. @param {unknown} value @param {ReadonlyArray<string>} keys @returns {Answer} */
const picked = (value, keys) =>
  Object.fromEntries(keys.map((key) => [key, at(value, [key])]));

/** An answer without a preview's proof, which never reaches the record. @param {Answer | undefined} answer @returns {Answer} */
const withoutProof = (answer) => {
  const { proof: _proof, ...rest } = answer ?? {};
  return rest;
};

/**
 * `maia [--json] <arguments>` on the fixture, with `input` on its standard
 * input: its exit code, and its error's code and message or its answer.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} arguments_ @param {string} [input]
 * @returns {Promise<Outcome>}
 */
const outcomeOf = async (fixture, arguments_, input) => {
  const { code, stderr, stdout } = await runProgram(
    fixture,
    ["maia", "--json", ...arguments_],
    input === undefined ? {} : { input },
  );
  const body =
    /** @type {Record<string, unknown> | undefined} */ (
      lastJson(stdout.trim() === "" ? stderr : stdout)
    ) ?? {};
  const error = /** @type {Record<string, unknown> | undefined} */ (body.error);
  const command = [...arguments_];
  if (error !== undefined)
    return { code: error.code, command, exit: code, message: error.message };
  const answer = /** @type {{ result?: Answer } | undefined} */ (body.result);
  return { command, exit: code, result: withoutProof(answer?.result) };
};

/** The signed body's delivery ID, event ID and kind, or nothing. @param {string} text @returns {Answer} */
const bodyOf = (text) => {
  try {
    const body = /** @type {unknown} */ (JSON.parse(text));
    return {
      deliveryId: at(body, ["deliveryId"]),
      eventId: at(body, ["event", "id"]),
      kind: at(body, ["event", "kind"]),
    };
  } catch {
    return {};
  }
};

/**
 * A request the receiver took, with its signature checked over the bytes
 * it received and the signed body's own IDs.
 * @param {import("node:http").IncomingMessage} request @param {string} body @returns {Hit}
 */
const hitOf = (request, body) => {
  const stamp = String(request.headers["maia-timestamp"] ?? "");
  const sent = Buffer.from(String(request.headers["maia-signature"] ?? ""));
  const signature = createHmac("sha256", SIGNING)
    .update(`${stamp}.${body}`)
    .digest("hex");
  const wanted = Buffer.from(`v1=${signature}`);
  return {
    body: bodyOf(body),
    delivery: String(request.headers["maia-delivery-id"] ?? ""),
    method: String(request.method),
    path: String(request.url),
    signed: sent.length === wanted.length && timingSafeEqual(sent, wanted),
  };
};

/**
 * A loopback receiver that answers 204 and keeps each request it took.
 * @returns {Promise<Readonly<{ close: () => void; hits: Hit[]; port: number }>>}
 */
const receiver = async () => {
  /** @type {Hit[]} */
  const hits = [];
  const server = createServer((request, response) => {
    /** @type {Buffer[]} */
    const chunks = [];
    request.on("data", (/** @type {Buffer} */ chunk) => chunks.push(chunk));
    request.on("end", () => {
      hits.push(hitOf(request, Buffer.concat(chunks).toString("utf8")));
      response.writeHead(204).end();
    });
  });
  const port = await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const bound = server.address();
      resolve(typeof bound === "object" && bound !== null ? bound.port : 0);
    });
  });
  return { close: () => server.close(), hits, port: Number(port) };
};

/**
 * Waits until every delivery of a webhook ended, checking once a second
 * for up to `seconds`.
 * @param {Guarded} fixture @param {string} webhook @param {number} [seconds]
 * @returns {Promise<void>}
 */
const settled = async (fixture, webhook, seconds = 30) => {
  const listed = await outcomeOf(fixture, [
    "webhooks",
    "deliveries",
    "--webhook",
    webhook,
  ]);
  const items = /** @type {ReadonlyArray<Answer>} */ (
    at(listed.result, ["items"]) ?? []
  );
  const ended =
    items.length > 0 && items.every((item) => ENDED.has(String(item.state)));
  if (ended || seconds <= 1) return;
  await sleep(1000);
  await settled(fixture, webhook, seconds - 1);
};

/**
 * Adds a webhook to `url` as the person on the Node's machine, then sends
 * it a test event and waits for the delivery to end. Records both steps.
 * @param {Guarded} fixture @param {Step[]} steps
 * @param {Readonly<{ name: string; private_: boolean; url: string }>} hook
 */
const addAndTest = async (fixture, steps, { name, private_, url }) => {
  const added = await outcomeOf(fixture, [
    "webhooks",
    "add",
    "--url",
    url,
    "--secret-env",
    SECRET_ENV,
    "--event",
    EVENT,
    ...(private_ ? ["--allow-private"] : []),
    "--yes",
  ]);
  steps.push({ name: `add ${name}`, outcome: added });
  const webhook = String(at(added.result, ["receipt", "target", "id"]));
  const tested = await outcomeOf(fixture, [
    "webhooks",
    "test",
    webhook,
    "--expected-revision",
    "1",
    "--yes",
  ]);
  steps.push({ name: `test ${name}`, outcome: tested });
  await settled(fixture, webhook);
};

/**
 * The Node mints an operator code. Records the mint's pairing ID, role and
 * state alone, and resolves with the code for the client to redeem.
 * @param {Guarded} node @param {Step[]} steps @returns {Promise<string>}
 */
const mintOperator = async (node, steps) => {
  const pair = ["node", "pair", "--role", "operator", "--yes"];
  const { result, ...mint } = await outcomeOf(node, pair);
  const minted = picked(result, ["pairingId", "role", "state"]);
  steps.push({ name: "pair", outcome: { ...mint, result: minted } });
  return `${String(at(result, ["code"]))}\n`;
};

/**
 * The Node listens on a private address and mints an operator code; the
 * client's CLI redeems it under the name `story-node`.
 * @param {Guarded} node @param {Guarded} client @param {Step[]} steps
 */
const pairOperator = async (node, client, steps) => {
  const origin = `${REACH_ADDRESS}:${String(await freePort(REACH_ADDRESS))}`;
  const reach = ["node", "reach", "enable", origin, "--yes"];
  steps.push({ name: "reach", outcome: await outcomeOf(node, reach) });
  const code = await mintOperator(node, steps);
  const redeem = [
    "node",
    "pair",
    "redeem",
    `http://${origin}`,
    "--client",
    "story-client",
    "--name",
    "story-node",
    "--code-stdin",
  ];
  steps.push({
    name: "redeem",
    outcome: await outcomeOf(client, redeem, code),
  });
};

/** The paired operator's `webhooks add` of a webhook to `url`. @param {string} url */
const operatorAdd = (url) => [
  "--node",
  "story-node",
  "webhooks",
  "add",
  "--url",
  url,
  "--secret-env",
  SECRET_ENV,
  "--event",
  EVENT,
];

/**
 * The owner's own preview of the operator's webhook to `url`, which allows
 * private addresses: its printed JSON, to pipe to a confirmation, and its
 * outcome without the preview's proof.
 * @param {Guarded} node @param {string} url
 * @returns {Promise<Readonly<{ outcome: Outcome; printed: string }>>}
 */
const ownerPreview = async (node, url) => {
  const command = [
    ...operatorAdd(url).slice(2),
    "--allow-private",
    "--dry-run",
  ];
  const { code, stderr, stdout } = await runProgram(node, [
    "maia",
    "--json",
    ...command,
  ]);
  const body =
    /** @type {{ error?: Answer; result?: { result?: Answer } } | undefined} */ (
      lastJson(stdout.trim() === "" ? stderr : stdout)
    );
  const error = body?.error;
  return {
    outcome:
      error === undefined
        ? { command, exit: code, result: withoutProof(body?.result?.result) }
        : { code: error.code, command, exit: code, message: error.message },
    printed: stdout,
  };
};

/** The IDs of the preview a confirmation sends, which the runner records. */
const PIPED = ["commandId", "inputDigest", "method", "webhookId"];

/**
 * The paired operator's adds, in turn: a preview of one that allows
 * private addresses; a confirmation of the owner's preview of that same
 * webhook, piped to `--confirm-stdin`, so the Node's confirmation itself
 * must refuse it; and a preview of one to a public name.
 * @param {Readonly<{ client: Guarded; node: Guarded }>} fixtures @param {Step[]} steps @param {string} url
 */
const operatorSteps = async ({ client, node }, steps, url) => {
  const own = [...operatorAdd(url), "--allow-private", "--dry-run"];
  const preview = await outcomeOf(client, own);
  steps.push({
    name: "operator preview with --allow-private",
    outcome: preview,
  });
  const owner = await ownerPreview(node, url);
  steps.push({
    name: "owner preview with --allow-private",
    outcome: owner.outcome,
  });
  const confirmed = await outcomeOf(
    client,
    ["--node", "story-node", "webhooks", "add", "--confirm-stdin"],
    owner.printed,
  );
  steps.push({
    name: "operator confirm with --allow-private",
    outcome: {
      ...confirmed,
      piped: picked(at(lastJson(owner.printed), ["result", "result"]), PIPED),
    },
  });
  steps.push({
    name: "operator preview to a public name",
    outcome: await outcomeOf(client, [...operatorAdd(PUBLIC), "--dry-run"]),
  });
};

/**
 * The owner's three webhooks to the receiver on `port`, each tested in
 * turn: the loopback address and the `localhost` name without
 * `--allow-private`, then the loopback address with it.
 * @param {Guarded} fixture @param {Step[]} steps @param {number} port
 */
const ownerSteps = async (fixture, steps, port) => {
  const literal = `http://127.0.0.1:${String(port)}/hook`;
  await addAndTest(fixture, steps, {
    name: "loopback",
    private_: false,
    url: literal,
  });
  await addAndTest(fixture, steps, {
    name: "localhost",
    private_: false,
    url: `http://localhost:${String(port)}/named`,
  });
  await addAndTest(fixture, steps, {
    name: "allowed",
    private_: true,
    url: literal,
  });
  return literal;
};

/**
 * One run: the owner's three webhooks and their tests, the operator's
 * pairing and adds, the human list, and the receiver's requests.
 * @param {Ready} node @param {Ready} client
 * @returns {Promise<Readonly<Record<string, string>>>}
 */
const act = async (node, client) => {
  const served = await receiver();
  /** @type {Step[]} */
  const steps = [];
  try {
    const literal = await ownerSteps(node.fixture, steps, served.port);
    await pairOperator(node.fixture, client.fixture, steps);
    await operatorSteps(
      { client: client.fixture, node: node.fixture },
      steps,
      literal,
    );
    const listed = await runProgram(node.fixture, ["maia", "webhooks", "list"]);
    const path = join(node.fixture.root, `${STORY}-run.json`);
    await writeFile(
      path,
      JSON.stringify({
        hits: served.hits,
        list: { exit: listed.code, text: listed.stdout },
        steps,
      }),
      { mode: 0o600 },
    );
    return { ["MAIA_BENCH_EXPECTED"]: path };
  } finally {
    served.close();
  }
};

/**
 * One webhook-loopback run on two fresh roots: the story's Node, which has
 * the signing value, and the client that pairs with it. Resolves with the
 * time from when both Nodes are ready, before the receiver starts, to the
 * verifier's pass, and
 * both Nodes' settings.
 * @param {Product | undefined} product @returns {Promise<Sample>}
 */
const once = async (product) => {
  /** @type {Ready[]} */
  const ready = [];
  try {
    ready.push(
      await readyNode({
        prepare: (fixture) => {
          fixture.environment[SECRET_ENV] = SIGNING;
          return Promise.resolve();
        },
        product,
      }),
    );
    ready.push(await readyNode({ product }));
    const [node, client] = /** @type {[Ready, Ready]} */ (ready);
    const began = Date.now();
    await runVerifier(node.fixture, STORY, await act(node, client));
    return {
      ms: Date.now() - began,
      settings: [...new Set([...node.settings, ...client.settings])],
    };
  } finally {
    await Promise.all(
      ready.map(({ fixture, node }) => tearDown(fixture, node)),
    );
  }
};

/**
 * The webhook-loopback KPI: each run on two fresh roots (`once`); the
 * verifier reads the run's record (`MAIA_BENCH_EXPECTED`).
 */
export const webhookLoopback = verifiedRuns(
  {
    note: "the person on the Node's machine adds webhooks to a loopback receiver without and with --allow-private and tests each; a paired operator previews one that allows private addresses and confirms the owner's preview of it; the verifier checks each step, the receiver's requests and the Node's webhooks and deliveries",
    series: STORY,
    story: STORY,
  },
  once,
);
