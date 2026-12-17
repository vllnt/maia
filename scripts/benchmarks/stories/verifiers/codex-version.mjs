import { readFileSync } from "node:fs";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): what
 * `maia integration plan codex` printed against each stand-in Codex it put
 * first on the Node's PATH, the status of the Codex integration after the
 * refused plans, and, for the Codex whose `--version` never answers, how
 * long the plan took and what became of it. The verifier checks the plan
 * refuses a Codex older than 0.153.0 and a Codex whose `--version` gives no
 * version Maia can read, each with `configuration_invalid` and its own
 * words, prints nothing a stand-in planted, ends a Codex that never
 * answers within the reader's deadline, refuses a version past the bound
 * every Codex version Maia stores or shows keeps (#610) without printing its
 * long part, still plans the original stand-in
 * and leaves the Codex integration unapproved, which it reads again.
 * @typedef {Readonly<{ code?: unknown; elapsedMs?: unknown; hung?: unknown; stderr?: unknown; stdout?: unknown }>} Printed
 * @typedef {Readonly<{ bare?: Printed; control?: Printed; digits?: Printed; core?: Printed; long?: Printed; old?: Printed; planted?: unknown; silent?: Printed; unapproved?: Printed }>} Run
 * @typedef {"bare" | "digits" | "core" | "long" | "old" | "silent"} Key
 * @typedef {Readonly<{ error?: Readonly<{ code?: unknown; message?: unknown }>; ok?: unknown; result?: Readonly<{ result?: Reading } & Reading> }>} Body
 * @typedef {Readonly<{ items?: ReadonlyArray<Readonly<{ reason?: unknown }>>; plan?: Readonly<{ planId?: unknown }> }>} Reading
 */

/** `EXIT_SOFTWARE` of the CLI's `output.ts`: where a refusal outside its named sets exits. */
const EXIT_REFUSED = 70;

/**
 * The longest a refusal of the Codex that never answers may take: the
 * reader's deadline (`DEFAULT_TIMEOUT` of `vendor-cli.ts`), the half second
 * it waits before the hard kill (`forceKillAfter`) and a margin for the
 * CLI's start, the Node's other steps of a plan and a busy host. The sum
 * stays under the 15 s the SDK gives a plan (`deadlines.ts`), so a plan
 * that waited for the Codex to answer, or for that deadline, fails.
 */
const DEADLINE_MS = 3000;
const KILL_GRACE_MS = 500;
const MARGIN_MS = 6500;
const BOUND_MS = DEADLINE_MS + KILL_GRACE_MS + MARGIN_MS;

const NO_VERSION = "Codex reported no version Maia can read";
const SILENT = "a Codex whose --version never answers";

/**
 * Each Codex whose version is past the bound of `isBoundedVersion` in the
 * Node's `semver.ts` (#610): its run, how a failure names it, and the part
 * past the bound, which the plan must never print. A Node without the bound
 * reads each as a version from 0.153.0 up and plans it.
 * @type {ReadonlyArray<readonly ["digits" | "core" | "long", string, string]>}
 */
const UNBOUNDED = [
  [
    "digits",
    "a Codex that reports codex-cli 0.153.0+<24 digits>",
    "012345678901234567890123",
  ],
  ["core", "a Codex that reports codex-cli 100000.0.0", "100000"],
  [
    "long",
    "a Codex that reports codex-cli 0.153.1-<17 letters>",
    "abcdefghijklmnopq",
  ],
];

/** Each Codex the plan must refuse: its run, how a failure names it, the words of its refusal. @type {ReadonlyArray<readonly [Key, string, string]>} */
const REFUSED = [
  ["old", "a Codex that reports codex-cli 0.0.1", "older than 0.153.0"],
  ["silent", SILENT, NO_VERSION],
  [
    "bare",
    "a Codex whose --version prints a bare 0.200.0 after an update notice",
    NO_VERSION,
  ],
  ...UNBOUNDED.map(
    ([key, what]) => /** @type {const} */ ([key, what, NO_VERSION]),
  ),
];

/** The runner's record. @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined) unsupported("the runner recorded no plans");
  const run = /** @type {Run} */ (JSON.parse(readFileSync(path, "utf8")));
  return run;
};

/** A CLI body, or nothing when the text holds none. @param {unknown} text @returns {Body | undefined} */
const bodyOf = (text) => {
  try {
    const body = /** @type {Body} */ (JSON.parse(String(text)));
    return body;
  } catch {
    return;
  }
};

/** What a CLI body reports: its result, inside the command's own. @param {Body | undefined} body @returns {Reading | undefined} */
const readingOf = (body) => body?.result?.result ?? body?.result;

/** The run the record holds of a plan. @param {Printed | undefined} printed @param {string} what @returns {Printed} */
const runOf = (printed, what) => {
  expect(
    printed !== undefined,
    `the record holds no run of the plan of ${what}`,
  );
  return printed;
};

/** A refusal on standard error: ok false, `configuration_invalid` and its own words. @param {Printed} printed @param {string} what @param {string} words */
const expectRefusal = (printed, what, words) => {
  const body = bodyOf(printed.stderr);
  expect(
    body?.ok === false,
    `the plan of ${what} printed no refusal on standard error (ok is not false)`,
  );
  expect(
    body.error?.code === "configuration_invalid",
    `the plan of ${what} refused with ${String(body.error?.code)}, not configuration_invalid`,
  );
  const message = String(body.error.message);
  expect(
    message.includes(words),
    `the plan of ${what} refused with "${message}", which does not say "${words}"`,
  );
};

/** The plan refused one Codex as the source says, and printed nothing the stand-in planted. @param {Run} run @param {readonly [Key, string, string]} refused */
const checkRefusal = (run, [key, what, words]) => {
  const printed = runOf(run[key], what);
  expect(
    printed.code !== 0,
    `the plan approved ${what} (exit 0), not refused with configuration_invalid`,
  );
  expect(
    printed.code === EXIT_REFUSED,
    `the plan of ${what} exited ${String(printed.code)}, not ${String(EXIT_REFUSED)}`,
  );
  expectRefusal(printed, what, words);
  expect(
    !`${String(printed.stdout)}${String(printed.stderr)}`.includes(
      String(run.planted),
    ),
    `the plan of ${what} printed the value the stand-in planted in its own output`,
  );
};

/** The plan printed no part of a version past the bound. @param {Run} run @param {readonly ["digits" | "core" | "long", string, string]} unbounded */
const checkUnprinted = (run, [key, what, part]) => {
  const printed = runOf(run[key], what);
  expect(
    !`${String(printed.stdout)}${String(printed.stderr)}`.includes(part),
    `the plan of ${what} printed ${part}, the part of its version past the bound`,
  );
};

/** The plan of the Codex that never answers refused within the bound, and its process ended. @param {Run} run */
const checkHung = (run) => {
  const { elapsedMs, hung } = run.silent ?? {};
  expect(
    typeof elapsedMs === "number",
    `the record holds no number of milliseconds for the plan of ${SILENT}`,
  );
  expect(
    elapsedMs < BOUND_MS,
    `the plan of ${SILENT} took ${String(elapsedMs)} ms to refuse, over the ${String(BOUND_MS)} ms its reader's deadline, hard kill and a margin allow`,
  );
  expect(hung !== "never started", `the plan never ran --version of ${SILENT}`);
  expect(
    hung !== "left running",
    `${SILENT} was still running 5 s after the plan refused it`,
  );
  expect(hung === "ended", `the record holds no state of ${SILENT}`);
};

/** A Codex integration that shows no approval. @param {unknown} reading the status the CLI printed, read as `Reading` @param {string} when */
const expectUnapproved = (reading, when) => {
  const reason = /** @type {Reading | undefined} */ (reading)?.items?.[0]
    ?.reason;
  expect(
    reason === "no_authorization",
    `maia integration status codex shows an approval ${when}, not no_authorization`,
  );
};

/** The status the runner read after the refused plans shows no approval. @param {Run} run */
const checkUnapproved = (run) => {
  const { unapproved } = run;
  expect(
    unapproved !== undefined,
    "the record holds no status read after the refused plans",
  );
  expect(
    unapproved.code === 0,
    `maia integration status codex exited ${String(unapproved.code)} after the refused plans`,
  );
  expectUnapproved(
    readingOf(bodyOf(unapproved.stdout)),
    "after the refused plans",
  );
};

/** The plan of the original stand-in Codex, restored, succeeds, so a refusal above comes from the version, not a broken fixture. @param {Run} run */
const checkControl = (run) => {
  const what = "the original stand-in Codex";
  const control = runOf(run.control, what);
  expect(
    control.code === 0,
    `the plan of ${what} exited ${String(control.code)}, not 0: a refusal above may come from the fixture, not the version`,
  );
  const planId = readingOf(bodyOf(control.stdout))?.plan?.planId;
  expect(
    typeof planId === "string" && planId !== "",
    `the plan of ${what} named no plan ID`,
  );
};

verify(import.meta.url, () => {
  const run = recorded();
  expect(
    typeof run.planted === "string" && run.planted !== "",
    "the record names no planted value",
  );
  REFUSED.forEach((refused) => {
    checkRefusal(run, refused);
  });
  UNBOUNDED.forEach((unbounded) => {
    checkUnprinted(run, unbounded);
  });
  checkHung(run);
  checkUnapproved(run);
  checkControl(run);
  expectUnapproved(
    read("integration", "status", "codex"),
    "at the end of the run",
  );
});
