import { Buffer } from "node:buffer";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { wholeHistory } from "../history-pages.mjs";

import { environment, expect, listing, read, unsupported } from "./verify.mjs";

/**
 * What the runner did, from the record it writes (`MAIA_BENCH_SECRETS_RUN`,
 * a JSON file that holds no value): the echo origin, or an empty string; the header
 * of the secret that has one; the requests its loopback origins received;
 * the Session that asked; each set's name and command IDs; and each tool
 * step's command ID, secret, and code or status and masked body. The
 * plainly fake values come from their own file
 * (`MAIA_BENCH_SECRET_VALUES`, keyed by secret name), never from the record, so a recording,
 * which copies `MAIA_BENCH_EXPECTED` alone, keeps neither.
 * @typedef {Readonly<{ body?: unknown; code?: unknown; commandId?: unknown; name?: unknown; secret?: unknown; status?: unknown }>} Step
 * @typedef {Readonly<{ name: string; request: string; set: string }>} Set
 * @typedef {Readonly<{ echo?: unknown; header?: unknown; hits?: Readonly<{ bound?: unknown; landing?: unknown; other?: unknown; untrusted?: unknown }>; received?: Readonly<{ authorization?: unknown; header?: unknown }>; session?: unknown; sets?: ReadonlyArray<Set>; steps?: ReadonlyArray<Step> }>} Run
 * @typedef {Readonly<{ code: string } | { body: RegExp; status: number }>} Expected
 */

/** What each step every default Node takes must answer, in the runner's order. */
const REFUSALS = /** @type {ReadonlyArray<readonly [string, Expected]>} */ ([
  ["the loopback use", { code: "transport_failed" }],
  ["the second use", { code: "secret_reference_invalid" }],
  ["an http URL", { code: "secret_origin_refused" }],
  ["another origin", { code: "secret_origin_refused" }],
  ["the own header", { code: "configuration_invalid" }],
]);

/**
 * What each step of the secrets-echo story must answer: the echo shows the
 * secret's header with the value masked; the use at the untrusted origin,
 * the negative control, fails before it leaves, as the run's authority
 * trusts the echo's certificate alone; and the Node refuses the redirect.
 * @param {string} header @returns {ReadonlyArray<readonly [string, Expected]>}
 */
const echoed = (header) => [
  [
    "the echoed use",
    { body: /"authorization"\s*:\s*"Bearer \[secret\]"/iu, status: 200 },
  ],
  [
    "the echoed header",
    {
      body: new RegExp(`"${header}"\\s*:\\s*"\\[secret\\]"`, "iu"),
      status: 200,
    },
  ],
  ["the untrusted origin", { code: "transport_failed" }],
  ["the redirect", { code: "secret_origin_refused" }],
];

/** The last step: a second Session's reference. */
const SIBLING = /** @type {const} */ ([
  "the second Session's reference",
  { code: "secret_session_refused" },
]);

/** The steps whose request left the Node, each with its `secret.http` receipt. */
const LEFT = new Set([
  "the echoed header",
  "the echoed use",
  "the loopback use",
  "the redirect",
  "the untrusted origin",
]);

/** A value as JSON text, for a reason. @param {unknown} value */
const shown = (value) => JSON.stringify(value) ?? "nothing";

/** A file the runner names, parsed. @param {string} name @param {string} what */
const recordFile = (name, what) => {
  const path = environment(name);
  if (path === undefined) unsupported(`no ${what} names what to look for`);
  return {
    path,
    value: /** @type {unknown} */ (JSON.parse(readFileSync(path, "utf8"))),
  };
};

/** Each file lies in the test's home, which the run's end removes. @param {ReadonlyArray<string>} paths */
const insideHome = (paths) => {
  const home = environment("HOME") ?? "";
  paths.forEach((path) => {
    const inside = relative(home, path);
    expect(
      home !== "" && inside !== "" && !inside.startsWith(".."),
      `${path} lies outside the test's home, so it outlives the run`,
    );
  });
};

/**
 * The run's record and its values: each value plainly fake, and both files
 * in the test's home, which the run's end removes, so no copy reaches the
 * job's output or a recording.
 * @returns {{ byName: Readonly<Record<string, unknown>>; run: Run; values: ReadonlyArray<string> }}
 */
const recorded = () => {
  expect(
    environment("MAIA_BENCH_EXPECTED") === undefined,
    "the run names a record as MAIA_BENCH_EXPECTED, which a recording copies",
  );
  const run = recordFile("MAIA_BENCH_SECRETS_RUN", "record of the run");
  const values = recordFile("MAIA_BENCH_SECRET_VALUES", "file of values");
  insideHome([run.path, values.path]);
  const byName = /** @type {Readonly<Record<string, unknown>>} */ (
    values.value ?? {}
  );
  const all = Object.values(byName);
  expect(
    all.length > 0 &&
      all.every(
        (value) =>
          typeof value === "string" && /^fake-[a-z]+-[\da-f]{18}$/u.test(value),
      ),
    "the values are missing, or one is not plainly fake",
  );
  return {
    byName,
    run: /** @type {Run} */ (run.value),
    values: /** @type {string[]} */ (all),
  };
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
export const formsOf = (value) => {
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

/** Whether bytes hold any form of any value. @param {Buffer} bytes @param {ReadonlyArray<Buffer>} forms */
const holdsAny = (bytes, forms) => forms.some((form) => bytes.includes(form));

/**
 * A reply the verifier read, which fails the story when it holds a value
 * in any form (`formsOf`); the reason never names the value.
 * @template T @param {string} what @param {ReadonlyArray<Buffer>} forms @param {T} reply @returns {T}
 */
const clean = (what, forms, reply) => {
  expect(
    !holdsAny(Buffer.from(JSON.stringify(reply)), forms),
    `${what} shows a secret's value`,
  );
  return reply;
};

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

/** Whether a file holds any form of a value. @param {string} path @param {ReadonlyArray<Buffer>} forms */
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
 * No file the Node or its agents can write holds a value in any form:
 * every regular file under the `WRITABLE` folders, the run's record among
 * them, and the file of values alone aside.
 * @param {ReadonlyArray<Buffer>} forms
 */
const noValueOnDisk = (forms) => {
  const folders = WRITABLE.flatMap((name) => environment(name) ?? []);
  expect(folders.length > 0, "the Node names no folder to search");
  const own = environment("MAIA_BENCH_SECRET_VALUES");
  const found = [...new Set(folders.flatMap(filesUnder))].filter(
    (path) => path !== own && fileHolds(path, forms),
  );
  expect(found.length === 0, `a secret's value is in ${found.join(", ")}`);
};

/** The processes' folder: `/proc`, or the stand-in `MAIA_BENCH_PROC` names. */
const procRoot = () => environment("MAIA_BENCH_PROC") ?? "/proc";

/** A process's file under `procRoot`, empty when unreadable. @param {string} pid @param {string} name */
const procFile = (pid, name) => {
  try {
    return readFileSync(join(procRoot(), pid, name));
  } catch {
    return Buffer.alloc(0);
  }
};

/**
 * No process of the test (one whose environment names its home folder)
 * holds a value in any form in its environment or its command line, and
 * the agent, which the story holds in a turn, is one of them: its
 * environment is what `env` prints in its shell. A host without `/proc`
 * has nothing to search, so the story cannot pass there.
 * @param {ReadonlyArray<Buffer>} forms
 */
const noValueInProcesses = (forms) => {
  const home = environment("HOME");
  if (home === undefined)
    unsupported("the Node names no home to find its processes by");
  const marker = Buffer.from(`HOME=${home}\0`);
  /** @type {string[]} */
  let pids = [];
  try {
    pids = readdirSync(procRoot()).filter((name) => /^\d+$/u.test(name));
  } catch {
    unsupported("this host has no /proc to read the agent's environment from");
  }
  const ours = pids.filter((pid) => procFile(pid, "environ").includes(marker));
  expect(
    ours.some((pid) => procFile(pid, "cmdline").includes("codex")),
    "no agent of the test runs, so its environment cannot be read",
  );
  const holding = ours.filter(
    (pid) =>
      holdsAny(procFile(pid, "environ"), forms) ||
      holdsAny(procFile(pid, "cmdline"), forms),
  );
  expect(
    holding.length === 0,
    `process ${holding.join(", ")} holds a secret's value in its environment or command line`,
  );
};

/** What the run's steps must answer. @param {Run} run @param {boolean} withEcho */
const expectedSteps = (run, withEcho) =>
  withEcho ? echoed(String(run.header)) : [...REFUSALS, SIBLING];
/** Each tool step answered as the docs say, in the runner's order. @param {Run} run @param {boolean} withEcho */
const checkSteps = (run, withEcho) => {
  const want = expectedSteps(run, withEcho);
  const steps = run.steps ?? [];
  expect(
    shown(steps.map(({ name }) => name)) === shown(want.map(([name]) => name)),
    `the Session took the steps ${shown(steps.map(({ name }) => name))}, not ${shown(want.map(([name]) => name))}`,
  );
  want.forEach(([name, expected], index) => {
    const step = steps[index] ?? {};
    if ("code" in expected) {
      expect(
        step.code === expected.code,
        `${name} answered ${shown(step.code ?? step.status)}, not ${expected.code}`,
      );
      return;
    }
    expect(
      step.status === expected.status,
      `${name} answered ${shown(step.code ?? step.status)}, not ${String(expected.status)}`,
    );
    expect(
      typeof step.body === "string" && expected.body.test(step.body),
      `${name}'s echo shows no masked secret header`,
    );
  });
};

/**
 * What the run's origins saw. On a default Node neither loopback origin
 * received a request. At the echo origin the runner compared what the
 * echo received with the values, in memory: each value must have arrived
 * in its header, and neither the landing origin the redirect names nor
 * the untrusted origin may have received a request.
 * @param {Run} run @param {boolean} withEcho
 */
const checkOrigins = (run, withEcho) => {
  if (!withEcho) {
    expect(
      run.hits?.bound === 0 && run.hits.other === 0,
      `the loopback origins received ${shown(run.hits)} requests, not none`,
    );
    return;
  }
  expect(
    run.received?.authorization === true,
    "the echo origin received no request with the secret in authorization",
  );
  expect(
    run.received?.header === true,
    `the echo origin received no request with the secret in ${String(run.header)}`,
  );
  expect(
    run.hits?.landing === 0,
    `the landing origin the redirect names received ${shown(run.hits?.landing)} requests, not none`,
  );
  expect(
    run.hits?.untrusted === 0,
    `the untrusted origin received ${shown(run.hits?.untrusted)} requests, not none`,
  );
};

/**
 * The items of a list the verifier reads in one page: a reply that names
 * a next page (`nextCursor`) fails, as the rest would go unread.
 * @param {string} what @param {ReadonlyArray<Buffer>} forms @param {unknown} reply
 * @returns {ReadonlyArray<Readonly<Record<string, unknown>>>}
 */
const onePage = (what, forms, reply) => {
  const { items = [], nextCursor } =
    /** @type {Readonly<{ items?: ReadonlyArray<Readonly<Record<string, unknown>>>; nextCursor?: unknown }>} */ (
      clean(what, forms, reply)
    );
  expect(
    nextCursor === undefined || nextCursor === null,
    `${what} names a next page, which the verifier does not read`,
  );
  return items;
};

/**
 * A method's receipts, as `<command ID> <secret>` lines; a receipt whose
 * target is no secret, as a request's card, is its command ID alone.
 * @param {string} method @param {ReadonlyArray<Buffer>} forms
 */
const receiptsOf = (method, forms) =>
  onePage(
    `maia receipt list --method ${method}`,
    forms,
    read("receipt", "list", "--method", method, "--limit", "32"),
  )
    .map(({ commandId, target }) => {
      const { id, type } =
        /** @type {Readonly<{ id?: unknown; type?: unknown }>} */ (
          target ?? {}
        );
      return type === "secret"
        ? `${String(commandId)} ${String(id)}`
        : String(commandId);
    })
    .toSorted();

/**
 * The receipts: one request and one set per name, not the changed set,
 * and one use per request that left the Node; a refusal before the Node
 * reads the value records none. The use's own event, `secret.used`, is an
 * internal kind that `maia events read` never returns, so the receipts,
 * which name each use's command ID and secret, are the public record of
 * it; the search of every file the Node writes covers its journal.
 * @param {Run} run @param {ReadonlyArray<Buffer>} forms
 */
const checkReceipts = (run, forms) => {
  const sets = run.sets ?? [];
  const left = (run.steps ?? []).filter(({ name }) => LEFT.has(String(name)));
  /** @type {ReadonlyArray<readonly [string, ReadonlyArray<string>]>} */
  const expected = [
    ["secret.request", sets.map(({ request }) => request)],
    ["secret.set.confirm", sets.map(({ name, set }) => `${set} ${name}`)],
    [
      "secret.http",
      left.map(
        ({ commandId, secret }) => `${String(commandId)} ${String(secret)}`,
      ),
    ],
  ];
  expected.forEach(([method, lines]) => {
    const found = receiptsOf(method, forms);
    const want = lines.toSorted();
    expect(
      want.length > 0 && shown(found) === shown(want),
      `the ${method} receipts are ${shown(found)}, not ${shown(want)}`,
    );
  });
};

/** A person settled one card per name. @param {Run} run @param {ReadonlyArray<Buffer>} forms */
const cardsSettled = (run, forms) => {
  const names = onePage(
    "maia inbox list --state settled",
    forms,
    read("inbox", "list", "--state", "settled", "--limit", "50"),
  )
    .filter(({ kind }) => kind === "secret_request")
    .map(({ secretName }) => String(secretName))
    .toSorted();
  const want = (run.sets ?? []).map(({ name }) => name).toSorted();
  expect(
    want.length > 0 && shown(names) === shown(want),
    `the settled secret cards name ${shown(names)}, not ${shown(want)}`,
  );
};

/**
 * The run set its distinct secrets, one for the secrets story and three
 * for secrets-echo (in `authorization`, in a header of its own, and at
 * the untrusted origin), each step names one of them, and the file of
 * values holds a value for each, so the search covers every value set.
 * @param {Run} run @param {Readonly<Record<string, unknown>>} byName @param {boolean} withEcho
 */
const checkSets = (run, byName, withEcho) => {
  const names = (run.sets ?? []).map(({ name }) => name);
  const count = withEcho ? 3 : 1;
  expect(
    names.length === count && new Set(names).size === count,
    `the run set the secrets ${shown(names)}, not ${String(count)} distinct ones`,
  );
  const stray = (run.steps ?? []).filter(
    ({ secret }) => !names.includes(String(secret)),
  );
  expect(
    stray.length === 0,
    `${shown(stray.map(({ name }) => name))} name a secret the run never set`,
  );
  const unvalued = names.filter((name) => typeof byName[name] !== "string");
  expect(
    unvalued.length === 0,
    `the file of values holds no value for ${shown(unvalued)}`,
  );
};

/** A step used each secret the run set, so none went unproven. @param {Run} run */
const checkUsed = (run) => {
  const used = new Set((run.steps ?? []).map(({ secret }) => String(secret)));
  const unused = (run.sets ?? [])
    .map(({ name }) => name)
    .filter((name) => !used.has(name));
  expect(
    unused.length === 0,
    `the run set ${shown(unused)} and no step used it`,
  );
};

/** The record names an https echo origin and a header name with the echo, and no origin without it. @param {Run} run @param {boolean} withEcho */
const checkEcho = (run, withEcho) => {
  const hasEcho = typeof run.echo === "string" && run.echo !== "";
  expect(
    withEcho === hasEcho,
    withEcho
      ? "the run named no echo origin"
      : "the run names an echo origin, which the secrets story never uses",
  );
  expect(
    !withEcho || String(run.echo).startsWith("https://"),
    `the run's echo origin ${shown(run.echo)} is not https`,
  );
  expect(
    !withEcho ||
      (typeof run.header === "string" && /^[a-z\d-]+$/iu.test(run.header)),
    `the run's own header ${shown(run.header)} is no header name`,
  );
};

/**
 * Every page of each Session's transcript holds messages and no value.
 * The Session list, one page with no value in it, names the Session that
 * asked, and the second Session of the secrets story, so an empty or
 * partial list cannot skip them.
 * @param {Run} run @param {ReadonlyArray<Buffer>} forms @param {boolean} withEcho
 */
const checkTranscripts = (run, forms, withEcho) => {
  const listed = onePage(
    "maia session list --all --limit 100",
    forms,
    listing(),
  );
  expect(
    typeof run.session === "string" &&
      run.session !== "" &&
      listed.some(({ id }) => id === run.session),
    `the Session list does not name the Session that asked, ${shown(run.session)}`,
  );
  expect(
    withEcho || listed.length >= 2,
    `the Session list names ${String(listed.length)} Sessions, not the one that asked and the second`,
  );
  listed.forEach(({ id }) => {
    const history = wholeHistory(String(id), (arguments_) =>
      read(...arguments_),
    );
    expect(
      Array.isArray(history) && history.length > 0,
      `the transcript of ${String(id)} is empty`,
    );
    clean(`the transcript of ${String(id)}`, forms, history);
  });
};

/**
 * The checks of both secrets stories, against their Node: the Node's own
 * records show what the secrets page promises, and no record, transcript,
 * file the test can write, or process of the test, the live agent among
 * them, holds a value in any form. `withEcho` adds the uses at the echo
 * origin (`secrets-echo`); without it the story claims the refusals and
 * the leak checks alone (`secrets`).
 * @param {boolean} withEcho
 */
export const checkSecrets = (withEcho) => {
  const { byName, run, values } = recorded();
  const forms = values.flatMap(formsOf);
  clean("the run's record", forms, run);
  checkEcho(run, withEcho);
  checkSets(run, byName, withEcho);
  checkSteps(run, withEcho);
  checkUsed(run);
  checkOrigins(run, withEcho);
  cardsSettled(run, forms);
  checkReceipts(run, forms);
  checkTranscripts(run, forms, withEcho);
  noValueOnDisk(forms);
  noValueInProcesses(forms);
};
