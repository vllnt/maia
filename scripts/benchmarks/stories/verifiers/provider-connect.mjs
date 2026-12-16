import { readFileSync } from "node:fs";

import { EXECUTOR_IDS } from "../../../../packages/protocol/src/executor/policy.ts";
import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner saw, from the record it writes (`MAIA_BENCH_EXPECTED`, a
 * JSON file): the clean machine's rows, what `maia setup` said of each CLI
 * there and the steps it planned, and the stand-in control's rows with the
 * stand-in Codex its Node must have approved.
 * @typedef {Readonly<{ connected: boolean; detected: boolean; harness: string; personSteps: ReadonlyArray<string>; standIn: boolean; verified: string }>} Row
 * @typedef {Readonly<{ auth?: unknown; executor?: unknown; reason?: unknown }>} Item
 * @typedef {Readonly<{ command?: unknown; executor?: unknown; state?: unknown; step?: unknown; text?: unknown }>} Step
 * @typedef {Readonly<{ clean: Readonly<{ entries: ReadonlyArray<Row>; items: ReadonlyArray<Item>; steps: ReadonlyArray<Step> }>; control: Readonly<{ entries: ReadonlyArray<Row>; executable: string }> }>} Run
 */

/** The command `maia setup` names to sign each vendor CLI in. */
const SIGN_IN = /** @type {const} */ ([
  [EXECUTOR_IDS.claudeCode, "claude auth login"],
  [EXECUTOR_IDS.codex, "codex login"],
]);

/** @param {unknown} value */
const named = (value) => typeof value === "string" && value.trim() !== "";

/** @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined)
    unsupported("no record of the run names the rows to check");
  /** @type {Run} */
  const record = JSON.parse(readFileSync(path, "utf8"));
  return record;
};

/**
 * One row per executor the protocol registers, each once, and its fields
 * agree: connected when detected, verified when connected, and a step for
 * a person whenever short of verified.
 * @param {ReadonlyArray<Row>} entries @param {string} machine
 */
const everyExecutor = (entries, machine) => {
  const ids = Object.values(EXECUTOR_IDS).toSorted();
  const rows = entries.map(({ harness }) => harness).toSorted();
  expect(
    rows.join(", ") === ids.join(", "),
    `the ${machine} has rows for ${rows.join(", ")}, not one for each of ${ids.join(", ")}`,
  );
  entries.forEach(({ connected, detected, harness, personSteps, verified }) => {
    const what = `on the ${machine}, ${harness}`;
    expect(!connected || detected, `${what} is connected but not detected`);
    expect(
      verified !== "yes" || connected,
      `${what} is verified but not connected`,
    );
    expect(
      verified === "yes" || personSteps.some(named),
      `${what} is ${verified} with no step for a person`,
    );
  });
};

/**
 * A vendor CLI signed out on the clean machine: Maia finds it, setup reads
 * it as signed out and names its own sign-in, and its row leaves a person
 * that sign-in.
 * @param {Run["clean"]} clean @param {readonly [string, string]} cli the executor and its sign-in
 */
const signedOut = ({ entries, items, steps }, [executor, command]) => {
  const row = entries.find(({ harness }) => harness === executor);
  const item = items.find((each) => each.executor === executor);
  const step = steps.find(
    (each) => each.executor === executor && each.step === "use",
  );
  expect(
    row?.detected === true,
    `on the clean machine, ${executor} was not detected, though a signed-out ${executor} is on its PATH`,
  );
  expect(
    item?.auth === "none" && item.reason === "signed-out",
    `maia setup read ${executor} as ${String(item?.auth)} (${String(item?.reason)}), not signed out`,
  );
  expect(
    ["needs-person", "skipped"].includes(String(step?.state)) &&
      step?.command === command,
    `maia setup's step for ${executor} is ${String(step?.state)} naming ${String(step?.command)}, not one that names ${command}`,
  );
  expect(
    row?.personSteps.some((said) => said.includes(command)) ?? false,
    `the clean machine's ${executor} row leaves a person no '${command}'`,
  );
};

/**
 * The clean machine holds no credential, so no harness answers a smoke,
 * and signed-out Claude Code and Codex leave a person their own sign-in.
 * @param {Run["clean"]} clean
 */
const cleanHeld = (clean) => {
  everyExecutor(clean.entries, "clean machine");
  clean.entries.forEach(({ harness, verified }) => {
    expect(
      verified !== "yes",
      `on the clean machine, ${harness} answered a smoke with no sign-in: a credential reached the sandbox`,
    );
  });
  SIGN_IN.forEach((cli) => {
    signedOut(clean, cli);
  });
};

/**
 * The stand-in control gave one row, its stand-in Codex detected,
 * connected and verified. @param {ReadonlyArray<Row>} entries
 */
const controlRow = (entries) => {
  const [row, ...others] = entries;
  expect(
    others.length === 0 &&
      row?.harness === EXECUTOR_IDS.codex &&
      row.standIn &&
      row.detected &&
      row.connected &&
      row.verified === "yes",
    `the stand-in control's rows are ${entries.map(({ connected, detected, harness, standIn, verified }) => `${harness}${standIn ? " (stand-in)" : ""} detected ${String(detected)}, connected ${String(connected)}, verified ${verified}`).join("; ")}, not one verified stand-in codex-cli`,
  );
};

/**
 * The control's Node finds the stand-in Codex at `executable`, signed in
 * and approved, and names the account it uses.
 * @param {string} executable @returns {unknown} the account detect names
 */
const foundOn = (executable) => {
  const { executors } =
    /** @type {{ executors: ReadonlyArray<{ auth?: unknown; binary?: { found?: unknown; path?: unknown }; connection?: { connectionId?: unknown }; executableApproved?: unknown; executor?: unknown }> }} */ (
      /** @type {unknown} */ (read("connection", "detect"))
    );
  const found = executors.find(
    ({ executor }) => executor === EXECUTOR_IDS.codex,
  );
  expect(
    found?.binary?.found === true &&
      found.binary.path === executable &&
      found.executableApproved === true &&
      found.auth === "vendor-login",
    `maia connection detect finds codex-cli at ${String(found?.binary?.path)}, approved ${String(found?.executableApproved)}, ${String(found?.auth)}, not the signed-in stand-in at ${executable}, approved`,
  );
  return found?.connection?.connectionId;
};

/**
 * The control's Node holds one enabled, system-default codex-cli account,
 * the one detect names, and an active integration approval.
 * @param {Run["control"]} control @returns {string} the account
 */
const connectedOn = ({ entries, executable }) => {
  controlRow(entries);
  const detected = foundOn(executable);
  const { items } =
    /** @type {{ items: ReadonlyArray<{ configRoot?: { kind?: unknown }; connectionId?: unknown; executor?: unknown; state?: unknown }> }} */ (
      /** @type {unknown} */ (read("connection", "list"))
    );
  const enabled = items.filter(({ state }) => state === "enabled");
  const [account] = enabled;
  expect(
    enabled.length === 1 &&
      account?.executor === EXECUTOR_IDS.codex &&
      account.configRoot?.kind === "system-default" &&
      named(account.connectionId) &&
      detected === account.connectionId,
    `the control's Node holds ${String(enabled.length)} enabled accounts, not one system-default codex-cli account that detect names`,
  );
  const status =
    /** @type {{ items: ReadonlyArray<{ authorization?: { state?: unknown }; nextAction?: unknown }> }} */ (
      /** @type {unknown} */ (read("integration", "status", "codex"))
    );
  expect(
    status.items.some(
      ({ authorization, nextAction }) =>
        authorization?.state === "active" && nextAction === "none",
    ),
    "maia integration status codex shows no active approval",
  );
  return String(account?.connectionId);
};

/**
 * The smoke ran its Session on the account to a completed turn and
 * archived it. @param {string} account
 */
const smokedOn = (account) => {
  const { items } =
    /** @type {{ items: ReadonlyArray<{ archivedAt?: unknown; executor?: { connectionId?: unknown }; latestTurnState?: unknown; title?: unknown }> }} */ (
      /** @type {unknown} */ (read("session", "list"))
    );
  const smoke = items.find(({ title }) => title === "maia doctor smoke");
  expect(
    smoke?.executor?.connectionId === account &&
      smoke.latestTurnState === "completed" &&
      named(smoke.archivedAt),
    `the smoke's Session ran on ${String(smoke?.executor?.connectionId)} to a ${String(smoke?.latestTurnState)} turn, archived ${String(smoke?.archivedAt)}, not on ${account} to a completed turn, archived`,
  );
};

/**
 * The control's Node checks out, a second `maia setup` would change
 * nothing, and the smoke ran on the account. @param {string} account
 */
const settledOn = (account) => {
  const doctor =
    /** @type {{ checks: ReadonlyArray<{ code?: unknown; ok?: unknown }>; ok?: unknown }} */ (
      /** @type {unknown} */ (read("doctor"))
    );
  const failing = ["codex-cli.account", "codex-cli.executable"].filter(
    (code) =>
      !doctor.checks.some((check) => check.code === code && check.ok === true),
  );
  expect(
    doctor.ok === true && failing.length === 0,
    `maia doctor fails ${failing.join(", ") || "a check"}`,
  );
  const { plan } = /** @type {{ plan: { steps: ReadonlyArray<Step> } }} */ (
    /** @type {unknown} */ (read("setup", "--dry-run"))
  );
  const left = plan.steps.filter(
    ({ executor, state, step }) =>
      (executor === EXECUTOR_IDS.codex || step === "project") &&
      state !== "done",
  );
  expect(
    left.length === 0,
    `a second maia setup would still ${left.map(({ text }) => String(text)).join("; ")}`,
  );
  smokedOn(account);
};

/**
 * Run against the stand-in control's Node of the provider-connect story:
 * every executor has a row on each machine; on the clean machine nothing
 * answers without a sign-in and signed-out Claude Code and Codex leave a
 * person their own sign-in; on the control, Maia detected, approved,
 * connected and verified the stand-in Codex, and a second setup changes
 * nothing.
 */
verify(import.meta.url, () => {
  const run = recorded();
  cleanHeld(run.clean);
  settledOn(connectedOn(run.control));
});
