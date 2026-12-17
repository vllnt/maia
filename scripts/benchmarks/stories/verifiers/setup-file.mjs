import { readFileSync } from "node:fs";

import {
  environment,
  expect,
  read,
  setupHeld,
  unsupported,
  verify,
} from "../verify.mjs";

/**
 * What the runner did, from the record it writes (`MAIA_BENCH_EXPECTED`, a
 * JSON file): each refused command's exit and streams, the plans it read,
 * the accounts and Projects the Node held around each refusal, the apply,
 * the repeat with the receipts around it, and the reader's own read.
 * @typedef {Readonly<{ code: unknown; stderr: string; stdout: string }>} Refused
 * @typedef {Readonly<{ connections: unknown; projects: unknown }>} Count
 * @typedef {Readonly<{ digest: unknown; noProject: unknown; project: unknown; steps: ReadonlyArray<unknown> }>} Plan
 * @typedef {Readonly<{ after: ReadonlyArray<unknown>; before: ReadonlyArray<unknown>; code: unknown; output: string }>} Repeat
 * @typedef {Readonly<{ applied: Readonly<{ code: unknown; project: unknown }>; counts: Readonly<Record<string, Count>>; digests: ReadonlyArray<unknown>; optedOut: Plan; outside: Plan; planted: string; previewed: Plan; readerStatus: unknown; refused: Readonly<Record<string, Refused>>; rejected: string; repeat: Repeat; slots: unknown }>} Run
 * @typedef {Readonly<{ error?: Readonly<{ code?: unknown; message?: unknown }>; hint?: unknown; ok?: unknown; result?: unknown }>} Body
 * @typedef {readonly [string, number, string, ReadonlyArray<string>]} Refusal a refusal's name in the record, exit code, JSON error code and the words its message holds
 */

/** What the rejection of a file's every value says. */
const SCHEMA = 'must hold { "version": 1';
/** The command a refused or partial setup names to finish the rest. */
const RESUME = "maia setup --non-interactive --config <path> --yes";

/**
 * Each refusal the run must hold, its JSON body on standard error.
 * @type {ReadonlyArray<Refusal>}
 */
const REFUSALS = [
  [
    "folder",
    64,
    "invalid_argument",
    ["must name a file of at most 8192 bytes"],
  ],
  ["missing", 64, "invalid_argument", ["must name a readable UTF-8 file"]],
  [
    "tooBig",
    64,
    "invalid_argument",
    ["must name a file of at most 8192 bytes"],
  ],
  ["notJson", 64, "invalid_argument", ["must hold one JSON document"]],
  [
    "unknownKey",
    64,
    "invalid_argument",
    ['must not hold the key "fake_unknown_key"'],
  ],
  ["version", 64, "invalid_argument", [SCHEMA]],
  ["executor", 64, "invalid_argument", [SCHEMA]],
  ["noExecutors", 64, "invalid_argument", [SCHEMA]],
  ["twiceExecutor", 64, "invalid_argument", [SCHEMA]],
  ["maxSessions", 64, "invalid_argument", [SCHEMA]],
  [
    "withMaxSessions",
    64,
    "invalid_argument",
    ["Use one of '--config' or '--max-sessions'"],
  ],
  ["noNode", 69, "node_unavailable", []],
  [
    "unattended",
    64,
    "invalid_argument",
    [
      "No person can confirm here",
      "'--dry-run'",
      "'--confirm-stdin'",
      "'--yes'",
    ],
  ],
  [
    "projectUnderNoProject",
    64,
    "invalid_argument",
    ["The piped plan does not match its digest or the file"],
  ],
  [
    "changedChoices",
    64,
    "invalid_argument",
    ["The piped plan does not match its digest or the file"],
  ],
  ["machineChanged", 70, "storage_conflict", ["changed since the preview"]],
  ["reader", 77, "role_denied", ["connection.system.preview"]],
  ["stopped", 69, "node_unavailable", []],
];

/** The bad files whose rejected value is the out-of-range number. */
const NUMBER_REJECTED = ["maxSessions", "version"];

/** Why a plan has no Project step, as the setup page documents. */
const NO_PROJECT = {
  optedOut: "'--no-project' asked for none",
  outside: "the working directory is not inside a Git repository",
};

/** Why a CLI the Node cannot find, or one signed out, waits for a person. */
const PERSON_REASONS = [
  "not installed",
  "signed out; sign in with the CLI itself first",
];

/** The counts recorded after each refusal that must leave a fresh Node empty, and the refusal. */
const EMPTY_AFTER = /** @type {const} */ ([
  ["afterUnattended", "the unattended run"],
  ["afterNoProject", "the plan piped under --no-project"],
  ["afterChanged", "the plan piped with other choices"],
]);

/** A plan digest's form. */
const DIGEST = /^sha256:[0-9a-f]{64}$/u;

/** Whether `value` holds a number. @param {unknown} value @returns {value is number} */
const isNumber = (value) => typeof value === "number";

/** Whether `value` holds a non-empty string. @param {unknown} value @returns {value is string} */
const isText = (value) => typeof value === "string" && value !== "";

/** Whether `value` is a plan digest. @param {unknown} value */
const isDigest = (value) => typeof value === "string" && DIGEST.test(value);

/** @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined)
    unsupported("no record of the run names the setups it tried");
  /** @type {Run} */
  const run = JSON.parse(readFileSync(path, "utf8"));
  return run;
};

/** The JSON body a stream holds, if it holds one. @param {string} stream @returns {Body | undefined} */
const bodyOf = (stream) =>
  stream.trim().startsWith("{")
    ? /** @type {Body} */ (JSON.parse(stream))
    : undefined;

/**
 * One refusal: its exit code, `ok: false` and its error code in the JSON
 * body on standard error, each of its words in the message, and never the
 * planted value.
 * @param {Run} run @param {Refusal} refusal
 */
const refusedOne = ({ planted, refused }, [name, exit, code, words]) => {
  const found = refused[name];
  expect(found !== undefined, `the run recorded no ${name} refusal`);
  expect(
    found.code === exit,
    `the ${name} setup exited ${String(found.code)}, not ${String(exit)}`,
  );
  const body = bodyOf(found.stderr);
  expect(body?.ok === false, `the ${name} setup printed no ok: false`);
  expect(
    body?.error?.code === code,
    `the ${name} setup failed ${String(body?.error?.code)}, not ${code}`,
  );
  const message = String(body?.error?.message);
  const missing = words.filter((word) => !message.includes(word));
  expect(
    missing.length === 0,
    `the ${name} setup's message does not say ${JSON.stringify(missing)}`,
  );
  expect(
    !`${found.stdout}${found.stderr}`.includes(planted),
    `the ${name} setup printed the planted value`,
  );
};

/**
 * Each refusal (`refusedOne`); the out-of-range number never printed back;
 * and the refused confirmation names the command that finishes the rest.
 * @param {Run} run
 */
const refusedEach = (run) => {
  const { planted, refused, rejected } = run;
  expect(isText(planted), "the run recorded no planted value");
  expect(isText(rejected), "the run recorded no rejected number");
  REFUSALS.forEach((refusal) => {
    refusedOne(run, refusal);
  });
  NUMBER_REJECTED.forEach((name) => {
    const found = refused[name];
    expect(
      !`${String(found?.stdout)}${String(found?.stderr)}`.includes(rejected),
      `the ${name} setup printed the rejected ${rejected}`,
    );
  });
  const hint = bodyOf(refused.machineChanged?.stderr ?? "")?.hint;
  expect(
    String(hint).includes(RESUME),
    `the confirmation the machine no longer matched does not name '${RESUME}'`,
  );
};

/**
 * The message of the run that needed a person names `claude-code`, its
 * reason and the command that finishes the rest.
 * @param {string} message
 */
const personWhy = (message) => {
  expect(
    PERSON_REASONS.some((reason) =>
      message.includes(`Setup needs a person for claude-code (${reason}`),
    ),
    `the setup that needed a person does not name claude-code and why: ${message}`,
  );
  expect(
    message.includes(`then run '${RESUME}'`),
    `the setup that needed a person does not name '${RESUME}'`,
  );
};

/**
 * The run listing a CLI that needs a person: exit 66 with its JSON body on
 * standard output, `ok: false`, `resource_not_found`, the message
 * (`personWhy`), the plan it ran, and never the planted value.
 * @param {Run} run
 */
const personNamed = ({ planted, refused }) => {
  const found = refused.needsPerson;
  expect(
    found?.code === 66,
    `the setup that needed a person exited ${String(found?.code)}, not 66`,
  );
  const body = bodyOf(found.stdout);
  expect(
    body !== undefined,
    "the setup that needed a person printed no JSON body on its standard output",
  );
  expect(
    body.ok === false,
    "the setup that needed a person printed no ok: false",
  );
  expect(
    body.error?.code === "resource_not_found",
    `the setup that needed a person failed ${String(body.error?.code)}, not resource_not_found`,
  );
  personWhy(String(body.error?.message));
  /** @type {{ result?: { preview?: { plan?: { digest?: unknown } } } }} */
  const result = /** @type {never} */ (body.result);
  expect(
    isDigest(result.result?.preview?.plan?.digest),
    "the setup that needed a person printed no plan in its result",
  );
  expect(
    !`${found.stdout}${found.stderr}`.includes(planted),
    "the setup that needed a person printed the planted value",
  );
};

/**
 * The same file, machine and command ID give the same digest, and another
 * command ID gives another.
 * @param {ReadonlyArray<unknown>} digests
 */
const digestsFollowCommand = (digests) => {
  const [first, again, other] = digests;
  expect(
    digests.length === 3 && digests.every(isDigest),
    `the run recorded no three sha256 digests of its previews (${JSON.stringify(digests)})`,
  );
  expect(
    again === first,
    "two previews with the same command ID gave two digests",
  );
  expect(other !== first, "another command ID gave the same digest");
};

/**
 * A plan without a Project step, saying why; and the plan inside the
 * repository has its Project and grant steps, so the difference is the
 * option or the folder.
 * @param {Run} run
 */
const projectSteps = ({ optedOut, outside, previewed }) => {
  expect(
    isText(previewed.project) &&
      previewed.steps.includes("project") &&
      previewed.steps.includes("grant"),
    "the plan inside the Git repository has no Project and grant steps",
  );
  /** @type {ReadonlyArray<readonly [string, Plan, string]>} */ ([
    ["outside a Git repository", outside, NO_PROJECT.outside],
    ["under --no-project", optedOut, NO_PROJECT.optedOut],
  ]).forEach(([where, plan, reason]) => {
    expect(
      plan.steps.length > 0 &&
        !plan.steps.includes("project") &&
        !plan.steps.includes("grant") &&
        plan.project === undefined,
      `the plan ${where} still has a Project`,
    );
    expect(
      plan.noProject === reason,
      `the plan ${where} says ${JSON.stringify(plan.noProject)}, not ${JSON.stringify(reason)}`,
    );
  });
};

/**
 * No refusal created anything: a fresh Node held no account and no
 * Project after each refusal before the apply, and the same after the
 * refused confirmation as before it.
 * @param {Readonly<Record<string, Count>>} counts
 */
const createdNothing = (counts) => {
  EMPTY_AFTER.forEach(([name, refusal]) => {
    const count = counts[name];
    expect(
      count?.connections === 0 && count.projects === 0,
      `the Node held an account or a Project after ${refusal} (${JSON.stringify(count)})`,
    );
  });
  const { afterMachine, beforeMachine } = counts;
  expect(
    isNumber(beforeMachine?.connections) &&
      isNumber(beforeMachine.projects) &&
      beforeMachine.connections > 0 &&
      beforeMachine.projects > 0,
    "the run recorded no accounts and Projects before the stale confirmation",
  );
  expect(
    afterMachine?.connections === beforeMachine.connections &&
      afterMachine.projects === beforeMachine.projects,
    "the confirmation the machine no longer matched changed the accounts or Projects",
  );
};

/**
 * The second run found everything done: exit 0, `Already set up.`, and the
 * same receipts after it as before.
 * @param {Repeat} repeat
 */
const repeatedDone = ({ after, before, code, output }) => {
  expect(code === 0, `the second setup exited ${String(code)}, not 0`);
  expect(
    output.includes("Already set up."),
    "the second setup did not print Already set up.",
  );
  expect(
    before.length > 0 && before.every(isText),
    "the run recorded no receipts before the second setup",
  );
  expect(
    JSON.stringify(after) === JSON.stringify(before),
    `the second setup changed the receipts from ${String(before.length)} to ${String(after.length)}`,
  );
};

/**
 * The apply exited 0 and its Project is the plan's, which the Node holds
 * with the file's account (`setupHeld`); the Node holds no `claude-code`
 * account.
 * @param {Run} run
 */
const appliedOnce = ({ applied, previewed, slots }) => {
  expect(applied.code === 0, `the apply exited ${String(applied.code)}`);
  /** @type {{ admissionCaps?: { defaultAccountSessions?: unknown } }} */
  const status = /** @type {never} */ (read("node", "status"));
  const { projectId } = setupHeld({
    defaultSlots: status.admissionCaps?.defaultAccountSessions,
    project: previewed.project,
    slots,
  });
  expect(
    projectId === applied.project,
    `the applied Project ${String(applied.project)} is not the plan's ${projectId}`,
  );
  /** @type {ReadonlyArray<{ executor?: unknown }>} */
  const accounts = /** @type {never} */ (read("connection", "list").items);
  expect(
    !accounts.some(({ executor }) => executor === "claude-code"),
    "the Node holds a claude-code account the file could not set up",
  );
};

verify(import.meta.url, () => {
  const run = recorded();
  refusedEach(run);
  personNamed(run);
  expect(
    run.readerStatus === 0,
    `the reader pairing's own read exited ${String(run.readerStatus)}, so its refusal proves nothing`,
  );
  digestsFollowCommand(run.digests);
  projectSteps(run);
  createdNothing(run.counts);
  repeatedDone(run.repeat);
  appliedOnce(run);
});
