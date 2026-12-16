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
 * The base64 of the value inside a longer encoding, at each of the three
 * byte offsets a group can start it at: the characters no byte around the
 * value changes, so a match holds with any head or tail, and with none.
 * @param {Buffer} raw @param {"base64" | "base64url"} alphabet @returns {Buffer[]}
 */
const base64Cores = (raw, alphabet) =>
  [0, 1, 2].map((offset) => {
    const text = Buffer.concat([Buffer.alloc(offset), raw]).toString(alphabet);
    const end = Math.floor((offset + raw.length) / 3) * 4;
    return Buffer.from(text.slice([0, 2, 3][offset], end));
  });

/**
 * The forms a copy of the value can take in a record or a file: raw, in
 * base64 (standard and URL-safe) at any offset of a longer encoding, in
 * hex and in UTF-16.
 * @param {string} value @returns {Buffer[]}
 */
const formsOf = (value) => {
  const raw = Buffer.from(value, "utf8");
  return [
    raw,
    ...base64Cores(raw, "base64"),
    ...base64Cores(raw, "base64url"),
    Buffer.from(raw.toString("hex")),
    Buffer.from(raw.toString("hex").toUpperCase()),
    Buffer.from(value, "utf16le"),
  ];
};

/** Whether bytes hold any form of the value. @param {Buffer} bytes @param {ReadonlyArray<Buffer>} forms */
const holdsAny = (bytes, forms) => forms.some((form) => bytes.includes(form));

/**
 * A reply the verifier read, which fails the story when it holds the value
 * in any form (`formsOf`).
 * @template T @param {string} what @param {string} value @param {T} reply @returns {T}
 */
const clean = (what, value, reply) => {
  expect(
    !holdsAny(Buffer.from(JSON.stringify(reply)), formsOf(value)),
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

/** Every regular file under a folder, skipping links, pipes and sockets. @param {string} folder @returns {string[]} */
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
    if (stat?.isDirectory() === true) return filesUnder(path);
    return stat?.isFile() === true ? [path] : [];
  });
};

/** Whether a file holds any form of the value. @param {string} path @param {ReadonlyArray<Buffer>} forms */
const fileHolds = (path, forms) => {
  try {
    return holdsAny(readFileSync(path), forms);
  } catch {
    return false;
  }
};

/** The folders the Node and its agents can write: the test's home and temporary folders, Maia's home and every XDG folder. */
const WRITABLE = [
  "HOME",
  "TMPDIR",
  "MAIA_HOME",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_RUNTIME_DIR",
  "XDG_STATE_HOME",
];

/**
 * No file the Node or its agents can write holds the value in any form:
 * every regular file under the `WRITABLE` folders, the runner's own record
 * aside.
 * @param {string} value
 */
const noValueOnDisk = (value) => {
  const folders = WRITABLE.flatMap((name) => environment(name) ?? []);
  expect(folders.length > 0, "the Node names no folder to search");
  const forms = formsOf(value);
  const own = environment("MAIA_BENCH_EXPECTED");
  const found = [...new Set(folders.flatMap(filesUnder))].filter(
    (path) => path !== own && fileHolds(path, forms),
  );
  expect(found.length === 0, `the secret's value is in ${found.join(", ")}`);
};

/** A process's file under `/proc`, empty when unreadable. @param {string} pid @param {string} name */
const procFile = (pid, name) => {
  try {
    return readFileSync(join("/proc", pid, name));
  } catch {
    return Buffer.alloc(0);
  }
};

/**
 * No process of the test (one whose environment names its home folder)
 * holds the value in any form in its environment or its command line. A
 * host without `/proc` has nothing to search.
 * @param {string} value
 */
const noValueInProcesses = (value) => {
  const home = environment("HOME");
  if (home === undefined) return;
  const marker = Buffer.from(`HOME=${home}\0`);
  const forms = formsOf(value);
  /** @type {string[]} */
  let pids = [];
  try {
    pids = readdirSync("/proc").filter((name) => /^\d+$/u.test(name));
  } catch {
    return;
  }
  const holding = pids.filter((pid) => {
    const environ = procFile(pid, "environ");
    return (
      environ.includes(marker) &&
      (holdsAny(environ, forms) || holdsAny(procFile(pid, "cmdline"), forms))
    );
  });
  expect(
    holding.length === 0,
    `process ${holding.join(", ")} holds the secret's value in its environment or command line`,
  );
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
 * transcript, file the test can write or process of the test holds the
 * value in any form.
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
  noValueInProcesses(value);
});
