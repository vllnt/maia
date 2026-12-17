import { readFileSync } from "node:fs";

import {
  activeGrant,
  environment,
  expect,
  read,
  receipts,
  unsupported,
  verify,
} from "../verify.mjs";

/**
 * What the runner did, from the record it writes (`MAIA_BENCH_EXPECTED`, a
 * JSON file): each refused command's exit, the plans it read, the
 * accounts and Projects the Node held after each refusal, the apply, the
 * repeat with the receipts around it, and the reader's own read.
 * @typedef {Readonly<{ code: unknown; error?: Readonly<{ code?: unknown; message?: unknown }>; ok?: unknown; output: string }>} Exit
 * @typedef {Readonly<{ connections: unknown; projects: unknown }>} Count
 * @typedef {Readonly<{ digest: unknown; noProject: unknown; project: unknown; steps: ReadonlyArray<unknown> }>} Plan
 * @typedef {Readonly<{ after: ReadonlyArray<unknown>; before: ReadonlyArray<unknown>; code: unknown; output: string }>} Repeat
 * @typedef {Readonly<{ applied: Readonly<{ code: unknown; project: unknown }>; counts: Readonly<Record<string, Count>>; digests: ReadonlyArray<unknown>; optedOut: Plan; outside: Plan; planted: string; previewed: Plan; readerStatus: unknown; refused: Readonly<Record<string, Exit>>; repeat: Repeat; slots: unknown }>} Run
 */

/**
 * Each refusal the run must hold: its exit code, its JSON error code and
 * the words its message must hold.
 * @type {ReadonlyArray<readonly [string, number, string, ReadonlyArray<string>]>}
 */
const REFUSALS = [
  [
    "folder",
    64,
    "invalid_argument",
    ["must name a file of at most 8192 bytes"],
  ],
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
  ["version", 64, "invalid_argument", ['must hold { "version": 1']],
  ["executor", 64, "invalid_argument", ['must hold { "version": 1']],
  ["maxSessions", 64, "invalid_argument", ['must hold { "version": 1']],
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
  [
    "needsPerson",
    66,
    "resource_not_found",
    ["Setup needs a person for claude-code"],
  ],
  ["reader", 77, "role_denied", ["connection.system.preview"]],
  ["stopped", 69, "node_unavailable", []],
];

/** Why a plan has no Project step, as the setup page documents. */
const NO_PROJECT = {
  optedOut: "'--no-project' asked for none",
  outside: "the working directory is not inside a Git repository",
};

/** The counts recorded after each refusal that must leave a fresh Node empty, and the refusal. */
const EMPTY_AFTER = /** @type {const} */ ([
  ["afterUnattended", "the unattended run"],
  ["afterNoProject", "the plan piped under --no-project"],
  ["afterChanged", "the plan piped with other choices"],
]);

/** Whether `value` holds a number. @param {unknown} value @returns {value is number} */
const isNumber = (value) => typeof value === "number";

/** Whether `value` holds a non-empty string. @param {unknown} value @returns {value is string} */
const isText = (value) => typeof value === "string" && value !== "";

/**
 * A reply read as the fields this verifier checks.
 * @template T @param {unknown} reply @returns {T}
 */
const as = (reply) => /** @type {T} */ (reply);

/** @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined)
    unsupported("no record of the run names the setups it tried");
  /** @type {Run} */
  const run = JSON.parse(readFileSync(path, "utf8"));
  return run;
};

/**
 * Each refusal: its exit code, `ok: false` with its error code, the words
 * of its message, and never the planted value.
 * @param {Run} run
 */
const refusedEach = ({ planted, refused }) => {
  expect(isText(planted), "the run recorded no planted value");
  REFUSALS.forEach(([name, exit, code, words]) => {
    const found = refused[name];
    expect(found !== undefined, `the run recorded no ${name} refusal`);
    expect(
      found.code === exit,
      `the ${name} setup exited ${String(found.code)}, not ${String(exit)}`,
    );
    expect(found.ok === false, `the ${name} setup printed no ok: false`);
    expect(
      found.error?.code === code,
      `the ${name} setup failed ${String(found.error?.code)}, not ${code}`,
    );
    const message = String(found.error?.message);
    const missing = words.filter((word) => !message.includes(word));
    expect(
      missing.length === 0,
      `the ${name} setup's message does not say ${JSON.stringify(missing)}`,
    );
    expect(
      !found.output.includes(planted),
      `the ${name} setup printed the planted value`,
    );
  });
};

/**
 * The same file, machine and command ID give the same digest, and another
 * command ID gives another.
 * @param {ReadonlyArray<unknown>} digests
 */
const digestsFollowCommand = ([first, again, other]) => {
  expect(
    isText(first) && isText(other),
    "the run recorded no digest of its previews",
  );
  expect(
    again === first,
    "two previews with the same command ID gave two digests",
  );
  expect(other !== first, "another command ID gave the same digest");
};

/**
 * A plan without a Project step, saying why; and the plan inside the
 * repository has one, so the difference is the option or the folder.
 * @param {Run} run
 */
const projectSteps = ({ optedOut, outside, previewed }) => {
  expect(
    isText(previewed.project) && previewed.steps.includes("project"),
    "the plan inside the Git repository has no Project step",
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
 * The Node's one `codex-cli` account, enabled with the file's slots, not
 * the default, still in use after the run that needed a person, and no
 * `claude-code` account.
 * @param {unknown} slots @param {unknown} defaultSlots
 */
const accountHeld = (slots, defaultSlots) => {
  expect(
    isNumber(slots) && isNumber(defaultSlots) && slots !== defaultSlots,
    "the setup file asks for the default Session slots, so it proves nothing",
  );
  /** @type {ReadonlyArray<{ connectionId?: unknown; executor?: unknown; maxConcurrentSessions?: unknown; state?: unknown }>} */
  const listed = as(read("connection", "list").items);
  const accounts = listed.filter(({ executor }) => executor === "codex-cli");
  expect(accounts.length === 1, "the Node holds no single codex-cli account");
  const [account] = accounts;
  expect(
    account?.state === "enabled",
    `the codex-cli account is ${String(account?.state)}, not enabled`,
  );
  expect(
    account.maxConcurrentSessions === slots,
    `the codex-cli account has ${String(account.maxConcurrentSessions)} Session slots, not the file's ${String(slots)}`,
  );
  expect(
    !listed.some(({ executor }) => executor === "claude-code"),
    "the Node holds a claude-code account the file could not set up",
  );
  return account;
};

/**
 * The applied run's Project is the plan's, and the account holds an
 * active grant to it; the Node created one account and one Project in
 * all.
 * @param {Run} run @param {unknown} defaultSlots
 */
const appliedOnce = ({ applied, previewed, slots }, defaultSlots) => {
  expect(applied.code === 0, `the apply exited ${String(applied.code)}`);
  const account = accountHeld(slots, defaultSlots);
  /** @type {ReadonlyArray<{ id?: unknown; name?: unknown }>} */
  const projects = as(read("project", "list").items);
  const project = projects.find(({ id }) => id === applied.project);
  expect(
    isText(applied.project) && typeof project?.id === "string",
    `the applied Project ${String(applied.project)} is not registered`,
  );
  expect(
    project.name === previewed.project,
    `the applied Project is ${String(project.name)}, not the plan's ${String(previewed.project)}`,
  );
  expect(
    activeGrant(account.connectionId, project.id),
    `the codex-cli account holds no active grant to the Project ${applied.project}`,
  );
  expect(
    receipts("connection.create") === 1 && receipts("project.register") === 1,
    "the Node holds no single account and Project creation",
  );
};

verify(import.meta.url, () => {
  const run = recorded();
  refusedEach(run);
  expect(
    run.readerStatus === 0,
    `the reader pairing's own read exited ${String(run.readerStatus)}, so its refusal proves nothing`,
  );
  digestsFollowCommand(run.digests);
  projectSteps(run);
  createdNothing(run.counts);
  repeatedDone(run.repeat);
  /** @type {{ admissionCaps?: { defaultAccountSessions?: unknown } }} */
  const status = as(read("node", "status"));
  appliedOnce(run, status.admissionCaps?.defaultAccountSessions);
});
