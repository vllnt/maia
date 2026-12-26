import { Buffer } from "node:buffer";
import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";

import { runProgram } from "../harness/measure-node.mjs";
import { at, StoryFailure } from "../onboarding/drive.mjs";

/**
 * What the node-reach story sends to a Node's listeners: requests with
 * chosen headers, and the status and error code each gets.
 *
 * @typedef {Readonly<{ body?: string; headers?: Readonly<Record<string, string>>; method?: string; path?: string }>} Sent one request: its body, the headers beyond the content type and Host, its method and its path
 * @typedef {Readonly<{ code?: unknown; status: number }>} Answer the HTTP status of one request, and the error code its body names, if any
 * @typedef {Pick<import("../harness/measure-node.mjs").Guarded, "root">} Rooted a fixture, by its root folder
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {Readonly<{ argv: ReadonlyArray<string>; code: number | null; error?: unknown; result?: unknown }>} Ran a `maia --json node reach` call: its arguments after `node reach`, its exit code, the error code it printed and its result
 */

/** The confirmed listener's address: a loopback-range private address, so the story runs on one host. */
export const REACH_ADDRESS = "127.0.0.2";
/** The protocol version of an operation request (`packages/protocol/src/envelope/policy.ts`). */
const PROTOCOL = "maia.protocol/v1alpha1";

/** A free port on `address`. @param {string} address @returns {Promise<number>} */
export const freePort = (address) =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, address, () => {
      const bound = server.address();
      server.close(() => {
        resolve(typeof bound === "object" && bound !== null ? bound.port : 0);
      });
    });
  });

/** The path of the one file named `name` under the fixture's root. @param {Rooted} fixture @param {string} name */
export const pathUnder = (fixture, name) => {
  const found = readdirSync(fixture.root, {
    recursive: true,
    withFileTypes: true,
  }).find((entry) => entry.isFile() && entry.name === name);
  if (found === undefined)
    throw new StoryFailure(`the Node wrote no ${name} under its root`);
  return join(found.parentPath, found.name);
};

/** The text of the one file named `name` under the fixture's root, trimmed. @param {Rooted} fixture @param {string} name */
export const fileUnder = async (fixture, name) => {
  const text = await readFile(pathUnder(fixture, name), "utf8");
  return text.trim();
};

/** The Node's loopback API, `127.0.0.1:<port>`, from the port file it keeps. @param {Rooted} fixture */
export const loopbackApi = async (fixture) =>
  `127.0.0.1:${await fileUnder(fixture, "loopback-port")}`;

/** The error code a Node's answer names (`payload.error.code`), if any. @param {string} text */
const errorCodeOf = (text) => {
  try {
    return at(JSON.parse(text), ["payload", "error", "code"]);
  } catch {
    return;
  }
};

/**
 * Reads a response to its end, then gives `resolve` its status and the
 * error code its body names.
 * @param {import("node:http").IncomingMessage} response @param {(answer: Answer) => void} resolve
 */
const answered = (response, resolve) => {
  /** @type {Buffer[]} */
  const chunks = [];
  response.on("data", (/** @type {Buffer} */ chunk) => chunks.push(chunk));
  response.once("end", () => {
    const code = errorCodeOf(Buffer.concat(chunks).toString("utf8"));
    resolve({
      ...(code === undefined ? {} : { code }),
      status: response.statusCode ?? 0,
    });
  });
};

/**
 * The HTTP status of one request to `origin`, and the error code its
 * body names.
 * @param {string} origin `<address>:<port>`
 * @param {Sent} sent
 * @returns {Promise<Answer>}
 */
export const answerOf = (
  origin,
  { body, headers = {}, method = "POST", path = "/api/v1/operations" },
) =>
  new Promise((resolve, reject) => {
    const [host = "", port = ""] = origin.split(":");
    const sent = request(
      {
        headers: {
          ["content-type"]: "application/json",
          host: origin,
          ...headers,
        },
        host,
        method,
        path,
        port: Number(port),
      },
      (response) => {
        answered(response, resolve);
      },
    );
    sent.once("error", reject);
    sent.end(body);
  });

/**
 * An operation request for `method`, with no parameters unless
 * `parameters` names them. @param {string} method @param {Readonly<Record<string, unknown>>} [parameters]
 */
export const operation = (method, parameters = {}) =>
  JSON.stringify({
    kind: "request",
    messageId: `node-reach-${method.replaceAll(".", "-")}`,
    payload: { method, parameters },
    protocolVersion: PROTOCOL,
  });

/** The JSON object on the last line of `text` that holds one, if any. @param {string} text @returns {unknown} */
export const lastJson = (text) => {
  const line = text
    .trim()
    .split("\n")
    .findLast((each) => each.trim().startsWith("{"));
  try {
    return line === undefined ? undefined : JSON.parse(line);
  } catch {
    return;
  }
};

/**
 * One `maia --json node reach` call, with `input` on its standard input
 * when given: what it did (`ran`), and what it printed, which a dry-run's
 * confirmation reads.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} argv @param {string} [input]
 * @returns {Promise<{ printed: string; ran: Ran }>}
 */
export const reachRun = async (fixture, argv, input) => {
  const run = await runProgram(
    fixture,
    ["maia", "--json", "node", "reach", ...argv],
    input === undefined ? {} : { input },
  );
  const error = at(lastJson(run.stderr), ["error", "code"]);
  const result = at(lastJson(run.stdout), ["result", "result"]);
  return {
    printed: run.stdout,
    ran: {
      argv,
      code: run.code,
      ...(error === undefined ? {} : { error }),
      ...(result === undefined ? {} : { result }),
    },
  };
};

/** What one `maia --json node reach` call did (`reachRun`). @param {Guarded} fixture @param {ReadonlyArray<string>} argv @param {string} [input] */
export const reachCall = async (fixture, argv, input) => {
  const { ran } = await reachRun(fixture, argv, input);
  return ran;
};
