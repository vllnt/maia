import { Buffer } from "node:buffer";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner did, from the record it writes (`MAIA_BENCH_EXPECTED`, a
 * JSON file): the fake value it set, the secret's name, the Session that
 * asked, and the command ID of each step, among them the steps the Node
 * had to refuse.
 * @typedef {Readonly<{ otherOrigin: string; request: string; reuse: string; set: string; setChanged: string; use: string }>} Commands
 * @typedef {Readonly<{ commands: Commands; name: string; session: string; value: string }>} Run
 */

/** @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined)
    unsupported("no record of the run names the value to look for");
  /** @type {Run} */
  const run = JSON.parse(readFileSync(path, "utf8"));
  return run;
};

/**
 * A reply the verifier read, which fails the story when it holds the value.
 * @template T @param {string} what @param {string} value @param {T} reply @returns {T}
 */
const clean = (what, value, reply) => {
  expect(
    !JSON.stringify(reply).includes(value),
    `${what} shows the secret's value`,
  );
  return reply;
};

/** The command IDs of a method's receipts. @param {string} method @param {string} value */
const receiptCommands = (method, value) =>
  clean(
    `maia receipt list --method ${method}`,
    value,
    read("receipt", "list", "--method", method, "--limit", "32"),
  ).items.map(({ commandId }) => commandId);

/** Every file under a folder, skipping links. @param {string} folder @returns {string[]} */
const filesUnder = (folder) => {
  /** @type {string[]} */
  let names = [];
  try {
    names = readdirSync(folder);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const path = join(folder, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat === undefined || stat.isSymbolicLink()) return [];
    return stat.isDirectory() ? filesUnder(path) : [path];
  });
};

/** Whether a file holds the bytes. @param {string} path @param {Buffer} bytes */
const holds = (path, bytes) => {
  try {
    return readFileSync(path).includes(bytes);
  } catch {
    return false;
  }
};

/**
 * The Node's state, logs and runtime files hold no copy of the value:
 * every file under `MAIA_HOME`, `XDG_STATE_HOME` and `XDG_RUNTIME_DIR`,
 * the runner's own record aside.
 * @param {string} value
 */
const noValueOnDisk = (value) => {
  const folders = ["MAIA_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR"].flatMap(
    (name) => environment(name) ?? [],
  );
  expect(folders.length > 0, "the Node names no state folder to search");
  const bytes = Buffer.from(value, "utf8");
  const own = environment("MAIA_BENCH_EXPECTED");
  const found = [...new Set(folders.flatMap(filesUnder))].filter(
    (path) => path !== own && holds(path, bytes),
  );
  expect(found.length === 0, `the secret's value is in ${found.join(", ")}`);
};

/** A person settled the card that asked for the name. @param {string} name @param {string} value */
const cardSettled = (name, value) => {
  const settled = clean(
    "maia inbox list --state settled",
    value,
    read("inbox", "list", "--state", "settled", "--limit", "50"),
  ).items.some(
    ({ kind, secretName }) => kind === "secret_request" && secretName === name,
  );
  expect(settled, `no settled inbox card asked for ${name}`);
};

/**
 * One confirmation set the secret, the previewed one, and one request left
 * the Node with it, the first use: a confirmation with a changed digest, a
 * reused reference and another origin left no receipt.
 * @param {Commands} commands @param {string} value
 */
const oneSetOneUse = (commands, value) => {
  const sets = receiptCommands("secret.set.confirm", value);
  expect(
    !sets.includes(commands.setChanged),
    "a confirmation with a changed digest set the secret",
  );
  expect(
    sets.length === 1 && sets[0] === commands.set,
    `${String(sets.length)} confirmation(s) set the secret, not the previewed one alone`,
  );
  const uses = receiptCommands("secret.http", value);
  expect(
    !uses.includes(commands.reuse),
    "a second use of the same reference sent a request",
  );
  expect(
    !uses.includes(commands.otherOrigin),
    "a request to another origin was sent with the secret",
  );
  expect(
    uses.length === 1 && uses[0] === commands.use,
    `${String(uses.length)} request(s) left the Node with the secret, not the one use`,
  );
};

/**
 * Run against the Node of the secrets story, after the agent asked for a
 * secret, a person set it, the agent used it once, and the Node refused a
 * reused reference, another origin and a changed confirmation: the Node's
 * own records show what the secrets page promises, and no record,
 * transcript or state file holds the value.
 */
verify(import.meta.url, () => {
  const { commands, name, session, value } = recorded();
  cardSettled(name, value);
  expect(
    receiptCommands("secret.request", value).includes(commands.request),
    "the agent's request has no receipt",
  );
  oneSetOneUse(commands, value);
  clean(
    "the Session's transcript",
    value,
    read("session", "history", "read", session),
  );
  noValueOnDisk(value);
});
