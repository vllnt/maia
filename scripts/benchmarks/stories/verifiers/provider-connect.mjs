import { readFileSync } from "node:fs";

import { EXECUTOR_IDS } from "../../../../packages/protocol/src/executor/policy.ts";
import { VERDICTS } from "../../runs/kpi-result.mjs";
import {
  allReceipts,
  environment,
  expect,
  read,
  run,
  unsupported,
  verify,
} from "../verify.mjs";

/**
 * What the runner saw, from the record it writes (`MAIA_BENCH_EXPECTED`, a
 * JSON file). The clean machine's Node has stopped by the time the verifier
 * runs, so its checks judge this record: its rows, the executable detect found for
 * each executor, the folder of the signed-out stand-ins, what `maia setup`
 * said of each CLI and the steps it planned. The stand-in control's rows
 * and the stand-in Codex its Node must have approved come with it, and the
 * verifier reads the control's Node itself.
 * @typedef {Readonly<{ connected: boolean; detected: boolean; harness: string; personSteps: ReadonlyArray<string>; standIn: boolean; verified: string }>} Row
 * @typedef {Readonly<{ auth?: unknown; executor?: unknown; reason?: unknown }>} Item
 * @typedef {Readonly<{ command?: unknown; executor?: unknown; state?: unknown; step?: unknown; text?: unknown }>} Step
 * @typedef {Readonly<{ entries: ReadonlyArray<Row>; found: Readonly<Record<string, string>>; items: ReadonlyArray<Item>; standIns: string; steps: ReadonlyArray<Step> }>} Clean
 * @typedef {Readonly<{ clean: Clean; control: Readonly<{ entries: ReadonlyArray<Row>; executable: string }> }>} Run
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
 * The clean machine has one row per executor the protocol registers, each
 * once, none from the stand-in control, and each row's fields agree:
 * connected when detected, a verdict the runner knows, short of a smoke
 * that answered (it holds no credential), and a step for a person.
 * @param {ReadonlyArray<Row>} entries
 */
const everyExecutor = (entries) => {
  const ids = Object.values(EXECUTOR_IDS).toSorted();
  const rows = entries.map(({ harness }) => harness).toSorted();
  expect(
    rows.join(", ") === ids.join(", "),
    `the clean machine has rows for ${rows.join(", ")}, not one for each of ${ids.join(", ")}`,
  );
  entries.forEach(
    ({ connected, detected, harness, personSteps, standIn, verified }) => {
      const what = `on the clean machine, ${harness}`;
      expect(!standIn, `${what} is a stand-in control row`);
      expect(!connected || detected, `${what} is connected but not detected`);
      expect(
        /** @type {ReadonlyArray<string>} */ (VERDICTS).includes(verified),
        `${what} is ${verified}, a verdict the runner does not give`,
      );
      expect(
        verified !== "yes",
        `${what} answered a smoke with no sign-in: a credential reached the sandbox`,
      );
      expect(
        personSteps.some(named),
        `${what} is ${verified} with no step for a person`,
      );
    },
  );
};

/**
 * A signed-out CLI's row gets as far as a signed-out CLI gets: Maia
 * approves it and it waits for a sign-in, except for the stand-in Claude
 * Code, a script the Node refuses as a Claude Code executable, which stops
 * at detection.
 * @param {Row} row
 * @param {Readonly<{ executor: string; path: string; standIns: string }>} where the executor, where detect found it, and the stand-ins' folder
 */
const reached = (row, { executor, path, standIns }) => {
  const script =
    executor === EXECUTOR_IDS.claudeCode && path.startsWith(`${standIns}/`);
  const [connected, verified] = script
    ? [false, "no"]
    : [true, "needs-sign-in"];
  expect(
    row.connected === connected && row.verified === verified,
    `on the clean machine, ${executor} at ${path} is connected ${String(row.connected)}, ${row.verified}, not connected ${String(connected)}, ${verified}`,
  );
};

/**
 * A vendor CLI signed out on the clean machine: Maia finds it, setup reads
 * it as signed out and names its own sign-in, its row leaves a person that
 * sign-in, and it gets as far as a signed-out CLI gets (`reached`).
 * @param {Clean} clean @param {readonly [string, string]} cli the executor and its sign-in
 */
const signedOut = (clean, [executor, command]) => {
  const { entries, found, items, standIns, steps } = clean;
  const row = entries.find(({ harness }) => harness === executor);
  const item = items.find((each) => each.executor === executor);
  const step = steps.find(
    (each) => each.executor === executor && each.step === "use",
  );
  const path = found[executor];
  expect(
    named(path) && row?.detected === true,
    `on the clean machine, ${executor} was not detected (found at ${String(path)}), though a signed-out ${executor} is on its PATH`,
  );
  reached(row, { executor, path: String(path), standIns });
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
 * @param {Clean} clean
 */
const cleanHeld = (clean) => {
  expect(
    named(clean.standIns),
    "the record names no folder for the signed-out stand-ins",
  );
  everyExecutor(clean.entries);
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
      named(executable) &&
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

/** The steps a settled `maia setup` finds done for the stand-in Codex. */
const SETTLED = /** @type {const} */ ([
  [EXECUTOR_IDS.codex, "executable"],
  [EXECUTOR_IDS.codex, "account"],
  [undefined, "project"],
  [EXECUTOR_IDS.codex, "grant"],
]);

/**
 * What a second `maia setup` must not change, each by ID and revision:
 * every account, grant and integration approval, and every receipt.
 */
const held = () => {
  const accounts =
    /** @type {{ items: ReadonlyArray<{ connectionId?: unknown; revision?: unknown }> }} */ (
      /** @type {unknown} */ (read("connection", "list"))
    );
  const grants =
    /** @type {{ items: ReadonlyArray<{ grantId?: unknown; revision?: unknown }> }} */ (
      /** @type {unknown} */ (read("connection", "grant", "list"))
    );
  const approvals =
    /** @type {{ items: ReadonlyArray<{ authorization?: { planId?: unknown; revision?: unknown } }> }} */ (
      /** @type {unknown} */ (read("integration", "status", "codex"))
    );
  return [
    ...accounts.items.map(
      ({ connectionId, revision }) =>
        `account ${String(connectionId)}@${String(revision)}`,
    ),
    ...grants.items.map(
      ({ grantId, revision }) => `grant ${String(grantId)}@${String(revision)}`,
    ),
    ...approvals.items.map(
      ({ authorization }) =>
        `approval ${String(authorization?.planId)}@${String(authorization?.revision)}`,
    ),
    ...allReceipts().map(({ receiptId }) => `receipt ${receiptId}`),
  ].join(", ");
};

/**
 * The steps a second `maia setup` found: the stand-in Codex's executable,
 * account and grant and the Project, each there and done, and no other
 * step of Codex or the Project left to do. @param {ReadonlyArray<Step>} steps
 */
const settled = (steps) => {
  const missing = SETTLED.filter(
    ([executor, name]) =>
      !steps.some(
        (step) =>
          step.executor === executor &&
          step.step === name &&
          step.state === "done",
      ),
  );
  const left = steps.filter(
    ({ executor, state, step }) =>
      (executor === EXECUTOR_IDS.codex || step === "project") &&
      state !== "done",
  );
  expect(
    missing.length === 0 && left.length === 0,
    `a second maia setup found ${missing.map(([, name]) => name).join(", ") || "every step"} not done and would still ${left.map(({ text }) => String(text)).join("; ") || "do nothing"}`,
  );
};

/**
 * A second `maia setup --yes` on the control's Node succeeds, finds every
 * step of the stand-in Codex and the Project there and done, and writes
 * nothing: no account, grant, approval or receipt is new or a revision on.
 */
const setUpAgain = () => {
  const before = held();
  const { body, status } = run(["setup", "--yes"]);
  expect(
    status === 0 && body?.ok === true,
    `a second maia setup --yes exited ${String(status)}: ${String(body?.error?.message)}`,
  );
  const { preview } =
    /** @type {{ preview?: { plan?: { steps?: ReadonlyArray<Step> } } }} */ (
      /** @type {unknown} */ (body.result.result ?? body.result)
    );
  settled(preview?.plan?.steps ?? []);
  const after = held();
  expect(
    after === before,
    `a second maia setup changed the Node: before ${before}; after ${after}`,
  );
};

/**
 * The control's Node checks out, a second `maia setup` changes nothing,
 * and the smoke ran on the account. @param {string} account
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
  setUpAgain();
  smokedOn(account);
};

/**
 * Run against the stand-in control's Node of the provider-connect story:
 * the clean machine has a row for every executor, nothing there answers
 * without a sign-in, and signed-out Claude Code and Codex leave a person
 * their own sign-in; on the control, Maia detected, approved, connected and
 * verified the stand-in Codex, and a second `maia setup --yes` changes
 * nothing.
 */
verify(import.meta.url, () => {
  const run = recorded();
  cleanHeld(run.clean);
  settledOn(connectedOn(run.control));
});
