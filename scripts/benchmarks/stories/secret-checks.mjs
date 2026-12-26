import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

import { wholeHistory } from "../runs/history-pages.mjs";
import {
  formsOf,
  holdsAny,
  partOfValue,
  valueHolds,
} from "../security/secret-forms.mjs";

import {
  environment,
  expect,
  fail,
  Outcome,
  run as runCli,
  unsupported,
  valueOf,
} from "./verify.mjs";

/**
 * What the runner did, from the record it writes (`MAIA_BENCH_SECRETS_RUN`,
 * a JSON file that holds no value): the echo origin, or an empty string; the header
 * of the secret that has one; the requests its loopback origins received;
 * the Session that asked and the Node's process; each set's name, command
 * IDs and the digest of the value it sent; and each tool step's command
 * ID, secret, and code or status and masked body. The
 * plainly fake values come from their own file
 * (`MAIA_BENCH_SECRET_VALUES`, keyed by secret name), never from the record, so a recording,
 * which copies `MAIA_BENCH_EXPECTED` alone, keeps neither.
 * @typedef {Readonly<{ body?: unknown; code?: unknown; commandId?: unknown; name?: unknown; secret?: unknown; status?: unknown }>} Step
 * @typedef {Readonly<{ digest?: unknown; name: string; request: string; set: string }>} Set
 * @typedef {Readonly<{ agent?: unknown; echo?: unknown; header?: unknown; hits?: Readonly<{ bound?: unknown; landing?: unknown; other?: unknown; untrusted?: unknown }>; node?: unknown; received?: Readonly<{ authorization?: unknown; header?: unknown }>; session?: unknown; sets?: ReadonlyArray<Set>; steps?: ReadonlyArray<Step> }>} Run
 * @typedef {Readonly<{ code: string } | { masked: readonly [string, string]; status: number }>} Expected
 * @typedef {import("../security/secret-forms.mjs").Forms} Forms
 */

/** The header of its own the secrets-echo story sets a secret in. */
const HEADER = "x-story-key";

/** The names each story sets: the secrets story's one, and the secrets-echo story's three. */
const NAMES = {
  default: ["loopback_token"],
  echo: ["echo_token", "header_token", "untrusted_token"],
};

/** What each step every default Node takes must answer, in the runner's order. */
const REFUSALS = /** @type {ReadonlyArray<readonly [string, Expected]>} */ ([
  ["the loopback use", { code: "transport_failed" }],
  ["the second use", { code: "secret_reference_invalid" }],
  ["an http URL", { code: "secret_origin_refused" }],
  ["another origin", { code: "secret_origin_refused" }],
  ["the own header", { code: "configuration_invalid" }],
]);

/**
 * What each step of the secrets-echo story must answer: the echo's
 * `headers` show the secret's header with the value masked; the use at the
 * untrusted origin, the negative control, fails before it leaves, as the
 * run's authority trusts the echo's certificate alone; and the Node
 * refuses the redirect.
 * @type {ReadonlyArray<readonly [string, Expected]>}
 */
const ECHOED = [
  [
    "the echoed use",
    { masked: ["authorization", "Bearer [secret]"], status: 200 },
  ],
  ["the echoed header", { masked: [HEADER, "[secret]"], status: 200 }],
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

/** A path with its links resolved, or nothing when it does not resolve. @param {string} path */
const resolved = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return;
  }
};

/**
 * Each file lies in the test's home, which the run's end removes, once
 * links resolve, and no user but its owner can read the file it resolves
 * to. A reason names each by its role, never by its path, which could
 * hold a value.
 * @param {ReadonlyArray<readonly [string, string]>} files each file's name in a reason and its path
 */
const insideHome = (files) => {
  const home = resolved(environment("HOME") ?? "");
  files.forEach(([what, path]) => {
    const real = resolved(path);
    const inside =
      home === undefined || real === undefined ? ".." : relative(home, real);
    expect(
      inside !== "" &&
        inside !== ".." &&
        !inside.startsWith(`..${sep}`) &&
        !isAbsolute(inside),
      `the ${what} lies outside the test's home, so it outlives the run`,
    );
    expect(
      (statSync(real ?? path).mode & 0o077) === 0,
      `the ${what} can be read by other users`,
    );
  });
};

/**
 * The run's record and its values: each value plainly fake, and both files
 * in the test's home, which the run's end removes, so no copy reaches the
 * job's output or a recording.
 * @typedef {Readonly<{ byName: Readonly<Record<string, unknown>>; run: Run; values: ReadonlyArray<string> }>} Recording
 * @returns {Recording}
 */
const recorded = () => {
  expect(
    environment("MAIA_BENCH_EXPECTED") === undefined,
    "the run names a record as MAIA_BENCH_EXPECTED, which a recording copies",
  );
  const run = recordFile("MAIA_BENCH_SECRETS_RUN", "record of the run");
  const values = recordFile("MAIA_BENCH_SECRET_VALUES", "file of values");
  insideHome([
    ["record of the run", run.path],
    ["file of values", values.path],
  ]);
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
 * A reply the verifier read, which fails the story when it holds a value
 * in any form (`valueHolds`); the reason never names the value.
 * @template T @param {string} what @param {Forms} forms @param {T} reply @returns {T}
 */
const clean = (what, forms, reply) => {
  expect(!valueHolds(reply, forms), `${what} shows a secret's value`);
  return reply;
};

/**
 * The value of a call that must succeed, once both streams it printed, and
 * the body they hold, show no value in any form: a copy beside the result
 * or on standard error fails the story as one in the result does.
 * `what` names the reply in the reason, as `clean` does.
 * @param {string} what @param {Forms} forms @param {ReadonlyArray<string>} arguments_
 */
const readClean = (what, forms, ...arguments_) => {
  const outcome = runCli(arguments_);
  expect(
    ![outcome.stdout, outcome.stderr].some((text) =>
      holdsAny(Buffer.from(text), forms),
    ) && !valueHolds(outcome.body, forms),
    `${what} shows a secret's value`,
  );
  return valueOf(`maia ${arguments_.join(" ")}`, outcome);
};

/**
 * Every regular file under a folder, following links and skipping pipes
 * and sockets, each real folder once; a folder that does not exist holds
 * none, and one the verifier cannot list goes to `unread`.
 * @param {string} folder @param {string[]} unread @param {string[]} seen the real folders already read
 * @returns {string[]}
 */
const filesUnder = (folder, unread, seen) => {
  /** @type {string[]} */
  let names = [];
  try {
    const real = realpathSync(folder);
    if (seen.includes(real)) return [];
    seen.push(real);
    names = readdirSync(folder);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT")
      unread.push(folder);
    return [];
  }
  return names.flatMap((name) => entryFiles(join(folder, name), unread, seen));
};

/**
 * The files one entry of a searched folder holds: a file, a folder's
 * files, or what a link resolves to, skipping pipes, sockets and devices
 * as a direct entry is; a link the verifier cannot resolve (to nothing,
 * in a cycle or through a folder it cannot open) goes to `unread`.
 * @param {string} path @param {string[]} unread @param {string[]} seen
 * @returns {string[]}
 */
const entryFiles = (path, unread, seen) => {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isDirectory() === true) return filesUnder(path, unread, seen);
  if (stat?.isFile() === true) return [path];
  if (stat?.isSymbolicLink() !== true) return [];
  const target = linkTarget(path);
  if (target === undefined) {
    unread.push(path);
    return [];
  }
  if (target.isDirectory()) return filesUnder(path, unread, seen);
  return target.isFile() ? [path] : [];
};

/** What a link points to, or nothing when the verifier cannot follow it. @param {string} path @returns {import("node:fs").Stats | undefined} */
const linkTarget = (path) => {
  try {
    return statSync(path, { throwIfNoEntry: false });
  } catch {
    return;
  }
};

/**
 * Whether a file holds any form of a value; one the verifier cannot read
 * goes to `unread`.
 * @param {string} path @param {Forms} forms @param {string[]} unread
 */
const fileHolds = (path, forms, unread) => {
  try {
    return holdsAny(readFileSync(path), forms);
  } catch {
    unread.push(path);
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
 * them, and the file of values alone aside, by the file it resolves to. A folder or file the verifier
 * cannot read fails the story, as it could hold one.
 * @param {Forms} forms
 */
const noValueOnDisk = (forms) => {
  const folders = WRITABLE.flatMap((name) => environment(name) ?? []);
  expect(folders.length > 0, "the Node names no folder to search");
  const own = resolved(environment("MAIA_BENCH_SECRET_VALUES") ?? "");
  /** @type {string[]} */
  const unread = [];
  /** @type {string[]} */
  const seen = [];
  const found = [
    ...new Set(folders.flatMap((folder) => filesUnder(folder, unread, seen))),
  ].filter((path) => resolved(path) !== own && fileHolds(path, forms, unread));
  expect(
    unread.length === 0,
    `the verifier cannot read ${unread.join(", ")}, so it cannot rule a value out there`,
  );
  expect(found.length === 0, `a secret's value is in ${found.join(", ")}`);
};

/** The processes' folder: `/proc`, or the stand-in `MAIA_BENCH_PROC` names. */
const procRoot = () => environment("MAIA_BENCH_PROC") ?? "/proc";

/** A process's file under `procRoot`, or nothing when the verifier cannot read it. @param {string} pid @param {string} name */
const procFile = (pid, name) => {
  try {
    return readFileSync(join(procRoot(), pid, name));
  } catch {
    return;
  }
};

/** A process's command line, as its arguments. @param {Buffer} cmdline */
const argumentsOf = (cmdline) => cmdline.toString("utf8").split("\0");

/**
 * The test's processes, by process ID: each one whose environment names
 * the test's home folder, with its command line and environment.
 * @returns {Map<string, Readonly<{ cmdline: Buffer | undefined; environ: Buffer }>>}
 */
const testProcesses = () => {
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
  return new Map(
    pids.flatMap((pid) => {
      const environ = procFile(pid, "environ");
      return environ?.includes(marker) === true
        ? [[pid, { cmdline: procFile(pid, "cmdline"), environ }]]
        : [];
    }),
  );
};

/**
 * Whether a process's environment or command line holds a value in any form.
 * @param {Readonly<{ cmdline: Buffer | undefined; environ: Buffer }>} files @param {Forms} forms
 */
const holdsValue = ({ cmdline, environ }, forms) =>
  [environ, cmdline].some(
    (bytes) => bytes !== undefined && holdsAny(bytes, forms),
  );

/**
 * No process of the test (one whose environment names its home folder)
 * holds a value in any form in its environment or its command line, and
 * both the run's Node (the record's `node`) and the agent the story holds
 * in a turn are among them: the agent is the process whose command line
 * names the stand-in agent's program (the record's `agent`),
 * and its environment is what `env` prints in its shell. A process of the
 * test whose command line the verifier cannot read fails the story. A
 * host without `/proc` has nothing to search, so the story cannot pass
 * there. The search sees the processes that run as it reads them; the
 * runner checks each CLI call's arguments and environment before it
 * starts, as a short call has ended by then.
 * @param {Run} run @param {Forms} forms
 */
const noValueInProcesses = (run, forms) => {
  const { agent, node } = run;
  expect(
    typeof agent === "string" && agent !== "",
    `the run's record names no stand-in agent to find its process by: ${shown(agent)}`,
  );
  const ours = testProcesses();
  expect(
    ours.has(String(node)),
    `the Node, process ${shown(node)}, is not a process of the test`,
  );
  const unread = [...ours].filter(([, { cmdline }]) => cmdline === undefined);
  expect(
    unread.length === 0,
    `the verifier cannot read the command line of process ${unread.map(([pid]) => pid).join(", ")}`,
  );
  expect(
    [...ours.values()].some(({ cmdline }) =>
      argumentsOf(cmdline ?? Buffer.alloc(0)).includes(agent),
    ),
    "no agent of the test runs, so its environment cannot be read",
  );
  const holding = [...ours].flatMap(([pid, files]) =>
    holdsValue(files, forms) ? [pid] : [],
  );
  expect(
    holding.length === 0,
    `process ${holding.join(", ")} holds a secret's value in its environment or command line`,
  );
};

/** What the run's steps must answer. @param {boolean} withEcho */
const expectedSteps = (withEcho) =>
  withEcho ? ECHOED : [...REFUSALS, SIBLING];
/** Each tool step answered as the docs say, in the runner's order. @param {Run} run @param {boolean} withEcho */
const checkSteps = (run, withEcho) => {
  const want = expectedSteps(withEcho);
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
    const [header, masked] = expected.masked;
    expect(
      headersOf(step.body)[header] === masked,
      `${name}'s echo shows no masked secret header`,
    );
  });
};

/** The `headers` an echo's body names, or none when it names none. @param {unknown} body @returns {Readonly<Record<string, unknown>>} */
const headersOf = (body) => {
  try {
    const { headers } = /** @type {{ headers?: unknown }} */ (
      JSON.parse(String(body))
    );
    return headers !== null && typeof headers === "object"
      ? /** @type {Readonly<Record<string, unknown>>} */ (headers)
      : {};
  } catch {
    return {};
  }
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
 * @param {string} what @param {Forms} forms @param {unknown} reply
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
 * @param {string} method @param {Forms} forms
 */
const receiptsOf = (method, forms) =>
  onePage(
    `maia receipt list --method ${method}`,
    forms,
    readClean(
      `maia receipt list --method ${method}`,
      forms,
      "receipt",
      "list",
      "--method",
      method,
      "--limit",
      "32",
    ),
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
 * @param {Run} run @param {Forms} forms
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

/** A person settled one card per name. @param {Run} run @param {Forms} forms */
const cardsSettled = (run, forms) => {
  const names = onePage(
    "maia inbox list --state settled",
    forms,
    readClean(
      "maia inbox list --state settled",
      forms,
      "inbox",
      "list",
      "--state",
      "settled",
      "--limit",
      "50",
    ),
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
  checkBound(run, byName, withEcho);
};

/** A value's digest, as the runner records the value it sent. @param {string} value */
const digestOf = (value) =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;

/**
 * The run set the story's own names, and the file of values holds those
 * names alone, each the value the run sent (its digest in the record),
 * and no value twice, so the search covers every value the Node took.
 * @param {Run} run @param {Readonly<Record<string, unknown>>} byName @param {boolean} withEcho
 */
const checkBound = (run, byName, withEcho) => {
  const want = withEcho ? NAMES.echo : NAMES.default;
  const sets = run.sets ?? [];
  const names = sets.map(({ name }) => name).toSorted();
  expect(
    shown(names) === shown(want),
    `the run set the secrets ${shown(names)}, not ${shown(want)}`,
  );
  const keys = Object.keys(byName).toSorted();
  expect(
    shown(keys) === shown(want),
    `the file of values names ${shown(keys)}, not the run's ${shown(want)}`,
  );
  sets.forEach(({ digest, name }) => {
    expect(
      digest === digestOf(String(byName[name])),
      `the file of values does not hold the value the run sent for ${name}`,
    );
  });
  expect(
    new Set(Object.values(byName)).size === keys.length,
    "the file of values holds one value for two names",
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
    !withEcho || run.header === HEADER,
    `the run's own header ${shown(run.header)} is not ${HEADER}`,
  );
};

/**
 * Every page of each Session's transcript holds messages and no value.
 * The Session list, one page with no value in it, names the Session that
 * asked, and the second Session of the secrets story, so an empty or
 * partial list cannot skip them.
 * @param {Run} run @param {Forms} forms @param {boolean} withEcho
 */
const checkTranscripts = (run, forms, withEcho) => {
  const list = ["session", "list", "--all", "--limit", "100"];
  const what = `maia ${list.join(" ")}`;
  const listed = onePage(what, forms, readClean(what, forms, ...list));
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
      readClean(`the transcript of ${String(id)}`, forms, ...arguments_),
    );
    expect(
      Array.isArray(history) && history.length > 0,
      `the transcript of ${String(id)} is empty`,
    );
    clean(`the transcript of ${String(id)}`, forms, history);
  });
};

/** Every check of a secrets story on its recording. @param {Recording} recording @param {boolean} withEcho */
const checkRecording = ({ byName, run, values }, withEcho) => {
  const forms = formsOf(values);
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
  noValueInProcesses(run, forms);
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
  /** @type {ReadonlyArray<string>} */
  let values = [];
  try {
    const recording = recorded();
    ({ values } = recording);
    checkRecording(recording, withEcho);
  } catch (error) {
    throwWithoutValues(error, values);
  }
};

/**
 * Rethrows a check's verdict in its own words, unless they hold part of a
 * value (`partOfValue`); any other error, as a parser's, whose words can
 * quote what it read, fails the story with its name alone.
 * @param {unknown} error @param {ReadonlyArray<string>} values @returns {never}
 */
const throwWithoutValues = (error, values) => {
  if (!(error instanceof Outcome))
    fail(
      `the secrets check stopped on ${error instanceof Error ? error.name : "a thrown value"}`,
    );
  if (!partOfValue(error.message, values)) throw error;
  throw new Outcome(
    error.result,
    "a check's reason held part of a secret's value",
  );
};
