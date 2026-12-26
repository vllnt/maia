import { Buffer } from "node:buffer";
import { once as emitted } from "node:events";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { sandboxFixture, tearDown } from "../harness/measure-node.mjs";
import { runVerifier, verifiedRuns } from "../harness/verified-story.mjs";
import { REPOSITORY_ROOT } from "../onboarding/drive.mjs";

/**
 * The sdk-decode story's runner: the `@maiaos/sdk` the CLI under test
 * depends on calls a stand-in Node API over loopback HTTP, a read
 * (`node.status`) and a mutation (`node.shutdown`) for each answer the
 * stand-in gives, and records the error each call raised. The story's
 * verifier then judges that record (`MAIA_BENCH_EXPECTED`) against the
 * CLI's own version.
 *
 * @typedef {import("../measure.mjs").Options} Options
 * @typedef {Readonly<{ body: (request: Readonly<{ messageId: string; protocolVersion: string }>) => string; contentType?: string; status: number }>} Answer what the stand-in answers, from the request it read
 * @typedef {Readonly<{ code?: unknown; ok?: true; remote?: unknown }>} Outcome a call's result, or the code of the error it raised and the Node's error code it kept
 * @typedef {Readonly<{ answer: string; call: string; outcome: Outcome }>} Call
 * @typedef {Readonly<{ calls: ReadonlyArray<Call>; sdk: Readonly<{ version: string }> }>} Run
 * @typedef {{ createNodeApiClient: (options: object) => Readonly<Record<string, ((request: object) => Promise<unknown>) | undefined>> }} SdkNode the SDK's Node entry, as the runner calls it
 */

const STORY = "sdk-decode";
const OPERATIONS = "/api/v1/operations";

/** @param {Readonly<{ messageId: string; protocolVersion: string }>} request @param {Record<string, unknown>} fields */
const response = ({ messageId, protocolVersion }, fields) =>
  JSON.stringify({
    correlationId: messageId,
    kind: "response",
    messageId: "response_sdk_decode",
    protocolVersion,
    ...fields,
  });

/** An answer the Node gives before it reads the request's identity, so it names none. @param {string} code @param {string} message */
const uncorrelated =
  (code, message) =>
  (/** @type {Readonly<{ protocolVersion: string }>} */ { protocolVersion }) =>
    JSON.stringify({
      kind: "response",
      messageId: "response_sdk_decode",
      payload: { error: { code, message, retryable: false }, ok: false },
      protocolVersion,
    });

/** The stand-in's answers by name, as the Node or a proxy before it may give them. @type {Readonly<Record<string, Answer>>} */
export const ANSWERS = {
  ["a correlated answer"]: {
    body: (request) =>
      response(request, {
        payload: {
          ok: true,
          result: { accepted: true, method: "node.shutdown" },
        },
      }),
    status: 200,
  },
  ["an uncorrelated 413 frame_too_large"]: {
    body: uncorrelated(
      "frame_too_large",
      "The Node API request exceeds its body limit.",
    ),
    status: 413,
  },
  ["an uncorrelated 426 protocol_incompatible"]: {
    body: uncorrelated(
      "protocol_incompatible",
      "This client speaks another protocol than this Node serves.",
    ),
    status: 426,
  },
  ["a plain-text server error"]: {
    body: () => "Internal Server Error",
    contentType: "text/plain",
    status: 500,
  },
  ["a result with a field the contract does not hold"]: {
    body: (request) =>
      response(request, {
        payload: {
          ok: true,
          result: {
            accepted: true,
            method: "node.shutdown",
            unexpectedFutureField: 123,
          },
        },
      }),
    status: 200,
  },
  ["malformed JSON"]: { body: () => "{", status: 200 },
};

/**
 * The calls of a run: each answer to a read and to a mutation, except the
 * correlated answer, whose result is the mutation's, so the read skips it.
 */
const PLAN = Object.keys(ANSWERS).flatMap((answer) =>
  ["node.status", "node.shutdown"]
    .filter(
      (call) => answer !== "a correlated answer" || call === "node.shutdown",
    )
    .map((call) => ({
      answer,
      call,
      method: call === "node.status" ? "status" : "shutdown",
    })),
);

/**
 * The stand-in's handler: each request gets the answer `current` names,
 * correlated with the request's message ID and protocol version when the
 * answer is.
 * @param {{ current: string }} state
 * @returns {import("node:http").RequestListener}
 */
const answering = (state) => (request, reply) => {
  const chunks = /** @type {Buffer[]} */ ([]);
  request.on("data", (/** @type {Uint8Array} */ chunk) => {
    chunks.push(Buffer.from(chunk));
  });
  request.on("end", () => {
    const sent =
      /** @type {{ messageId?: unknown; protocolVersion?: unknown }} */ (
        JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")
      );
    const answer = ANSWERS[state.current];
    if (answer === undefined) {
      reply.destroy();
      return;
    }
    const body = answer.body({
      messageId: String(sent.messageId),
      protocolVersion: String(sent.protocolVersion),
    });
    reply.shouldKeepAlive = false;
    reply.writeHead(answer.status, {
      ["content-length"]: String(Buffer.byteLength(body)),
      ["content-type"]: answer.contentType ?? "application/json",
    });
    reply.end(body);
  });
};

/**
 * The stand-in Node API on a loopback port (`answering`).
 * @param {{ current: string }} state
 * @returns {Promise<Readonly<{ close: () => Promise<void>; origin: string }>>}
 */
const standIn = async (state) => {
  const server = createServer(answering(state));
  server.listen({ host: "127.0.0.1", port: 0 });
  await emitted(server, "listening");
  const address = server.address();
  const port =
    typeof address === "object" && address !== null ? address.port : 0;
  return {
    close: async () => {
      server.closeAllConnections();
      server.close();
      await emitted(server, "close");
    },
    origin: `http://127.0.0.1:${String(port)}`,
  };
};

/** A package manifest's name, if `folder` holds one. @param {string} folder */
const nameIn = (folder) => {
  const manifest = join(folder, "package.json");
  if (!existsSync(manifest)) return;
  const { name } = /** @type {{ name?: unknown }} */ (
    JSON.parse(readFileSync(manifest, "utf8"))
  );
  return name;
};

/**
 * The folder of the package named `name` that holds `path`.
 * @param {string} path @param {string} name @returns {string}
 */
const packageOf = (path, name) => {
  const folder = dirname(path);
  if (nameIn(folder) === name) return folder;
  if (folder === path) throw new Error(`no ${name} package holds the path`);
  return packageOf(folder, name);
};

/**
 * The CLI package a run drives: the installed `maia`'s, whose launcher pnpm
 * writes with the path of the program it runs under `node_modules`, or
 * this checkout's.
 * @param {Options["product"]} [product]
 */
export const cliPackage = (product) => {
  if (product === undefined) return join(REPOSITORY_ROOT, "apps", "cli");
  const launcher = readFileSync(product.cli, "utf8");
  const target = /"\$basedir\/([^"]*\/node_modules\/[^"]+)"/u.exec(
    launcher,
  )?.[1];
  if (target === undefined)
    throw new Error(`the ${product.cli} launcher names no program`);
  return packageOf(
    realpathSync(resolve(dirname(product.cli), target)),
    "@maiaos/cli",
  );
};

/**
 * The `@maiaos/sdk` the CLI package depends on: its Node entry, loaded and
 * as a URL, and its version.
 * @param {string} cli the CLI package's folder
 */
export const sdkOf = async (cli) => {
  const entry = createRequire(join(cli, "package.json")).resolve(
    "@maiaos/sdk/node",
  );
  const manifest = join(packageOf(entry, "@maiaos/sdk"), "package.json");
  const { version } = /** @type {{ version: string }} */ (
    JSON.parse(readFileSync(manifest, "utf8"))
  );
  const node = /** @type {SdkNode} */ (await import(pathToFileURL(entry).href));
  return { entry: pathToFileURL(entry).href, node, version };
};

/** What a call did: its result, or the code of the error it raised and the Node's error code it kept. @param {Promise<unknown>} call @returns {Promise<Outcome>} */
const outcomeOf = (call) =>
  call.then(
    () => ({ ok: /** @type {const} */ (true) }),
    (/** @type {unknown} */ error) => {
      const failed =
        /** @type {{ code?: unknown; remoteError?: { code?: unknown } }} */ (
          error
        );
      return { code: failed.code, remote: failed.remoteError?.code };
    },
  );

/**
 * Each planned call in turn, the stand-in giving its answer.
 * @param {ReturnType<SdkNode["createNodeApiClient"]>} client @param {{ current: string }} state
 * @returns {Promise<ReadonlyArray<Call>>}
 */
const callEach = (client, state) =>
  PLAN.reduce(
    async (
      /** @type {Promise<Call[]>} */ previous,
      { answer, call, method },
      index,
    ) => {
      const done = await previous;
      state.current = answer;
      const request = client[method];
      const outcome = await outcomeOf(
        request === undefined
          ? Promise.reject(new Error(`the client has no ${method}`))
          : request({ messageId: `request_sdk_decode_${String(index)}` }),
      );
      return [...done, { answer, call, outcome }];
    },
    Promise.resolve([]),
  );

/**
 * Each answer of the stand-in to a read and to a mutation, in turn, through
 * the SDK's Node API client.
 * @param {SdkNode} node @returns {Promise<ReadonlyArray<Call>>}
 */
export const calls = async (node) => {
  const state = { current: "" };
  const server = await standIn(state);
  try {
    const client = node.createNodeApiClient({
      credential: Buffer.alloc(32, 17).toString("base64url"),
      endpoint: {
        observationPath: "/api/v1/observations",
        operationPath: OPERATIONS,
        origin: server.origin,
        transport: "http-websocket",
      },
    });
    return await callEach(client, state);
  } finally {
    await server.close();
  }
};

/**
 * One run: the calls through the CLI's SDK on a fresh fixture, then the
 * verifier over their record.
 * @param {Options["product"]} product
 */
const once = async (product) => {
  const fixture = await sandboxFixture(product);
  try {
    const began = Date.now();
    const sdk = await sdkOf(cliPackage(product));
    /** @type {Run} */
    const run = { calls: await calls(sdk.node), sdk: { version: sdk.version } };
    const record = join(fixture.root, `${STORY}-run.json`);
    await writeFile(record, JSON.stringify(run));
    await runVerifier(fixture, STORY, { ["MAIA_BENCH_EXPECTED"]: record });
    return { ms: Date.now() - began, settings: [] };
  } finally {
    await tearDown(fixture);
  }
};

/** The sdk-decode story's measure: each run its calls and its verifier. */
export const sdkDecode = verifiedRuns(
  {
    note: "the CLI's own @maiaos/sdk against a stand-in Node API's answers",
    series: STORY,
    story: STORY,
  },
  once,
);
