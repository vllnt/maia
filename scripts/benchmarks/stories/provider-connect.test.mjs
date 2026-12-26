import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "../../lib/process.mjs";

/**
 * The provider-connect verifier on what a published canary did and
 * answered, recorded once: the runner's record of both machines and the
 * replies the control's Node gave the verifier's own reads. Each case
 * changes one recorded value and must fail the verifier for its own
 * reason.
 *
 * @typedef {{ body: unknown; status?: number }} Reply
 * @typedef {Array<[string, Reply]>} World
 * @typedef {{ connected: boolean; detected: boolean; harness: string; personSteps: string[]; reason?: string; standIn: boolean; verified: string }} Row
 * @typedef {{ auth?: string; executor?: string; reason?: string }} Item
 * @typedef {{ command?: string; executor?: string; state?: string; step?: string; text?: string }} Step
 * @typedef {{ clean: { entries: Row[]; found: Record<string, string>; items: Item[]; standIns: string; steps: Step[] }; control: { entries: Row[]; executable: string } }} Run
 * @typedef {Readonly<{ record?: boolean; run?: (run: Run) => void; world?: (world: World) => void }>} Change one case's change to the recording
 * @typedef {{ auth?: string; binary: { found: boolean; path: string }; connection?: { connectionId: string }; executableApproved: boolean; executor: string }} Detected
 * @typedef {{ configRoot?: { kind: string }; connectionId: string; executor: string; state: string }} Account
 * @typedef {{ archivedAt?: string; executor: { connectionId: string }; latestTurnState: string; title: string }} SessionRow
 * @typedef {{ executors: Detected[] }} Detect
 * @typedef {{ items: Account[] }} Accounts
 * @typedef {{ items: Array<{ grantId: string; revision: string }> }} Grants
 * @typedef {{ items: Array<{ receiptId: string }> }} Receipts
 * @typedef {{ items: Array<{ authorization: { revision: string; state: string }; nextAction: string }> }} Approval
 * @typedef {{ checks: Array<{ code: string; ok: boolean }>; ok: boolean }} Doctor
 * @typedef {{ preview: { plan: { steps: Step[] } } }} SetUp
 * @typedef {{ items: SessionRow[] }} Sessions
 */

const here = dirname(fileURLToPath(import.meta.url));
const verifier = join(here, "verifiers/provider-connect.mjs");
const fake = join(here, "../../fixtures/bench-stories/fakes/fake-maia.sh");
/** @type {{ record: Run; world: World }} */
const recorded = JSON.parse(
  readFileSync(
    join(here, "../../fixtures/bench-stories/onboarding/provider-connect.json"),
    "utf8",
  ),
);
const scratch = mkdtempSync(join(tmpdir(), "maia-provider-connect-"));
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
});
const cli = join(scratch, "maia");
writeFileSync(cli, `#!/bin/sh\nexec /bin/sh "${fake}" "$@"\n`, {
  mode: 0o755,
});

/**
 * The verifier's exit status and reason on the recorded run and replies,
 * each changed first by `change`; without `record` the run has no record.
 * @param {Change} [change]
 */
const verdict = ({ record = true, run, world } = {}) => {
  const folder = mkdtempSync(join(scratch, "run-"));
  const replies = join(folder, "replies");
  mkdirSync(replies);
  /** @type {World} */
  const changedWorld = JSON.parse(JSON.stringify(recorded.world));
  world?.(changedWorld);
  changedWorld.forEach(([key, { body, status = 0 }]) => {
    const file = join(replies, key.replaceAll(" ", "_"));
    writeFileSync(`${file}.json`, JSON.stringify(body));
    if (status !== 0) writeFileSync(`${file}.status`, String(status));
  });
  /** @type {Run} */
  const changedRun = JSON.parse(JSON.stringify(recorded.record));
  run?.(changedRun);
  const expected = join(folder, "run.json");
  writeFileSync(expected, JSON.stringify(changedRun));
  const { status, stdout } = runCommand({
    arguments: [verifier],
    command: process.execPath,
    cwd: folder,
    environment: {
      ["FAKE_MAIA_REPLIES"]: replies,
      ["MAIA_BENCH_CLI"]: cli,
      ...(record ? { ["MAIA_BENCH_EXPECTED"]: expected } : {}),
    },
    timeoutMilliseconds: 60_000,
  });
  /** @type {{ reason?: string }} */
  const line = JSON.parse(stdout);
  return { reason: line.reason ?? "", status };
};

/** A clean machine's row, to change in place. @param {Run} run @param {string} harness */
const rowOf = (run, harness) => {
  const found = run.clean.entries.find((row) => row.harness === harness);
  assert.ok(found !== undefined, harness);
  return found;
};

/** What setup said of a CLI on the clean machine. @param {Run} run @param {string} executor */
const itemOf = (run, executor) => {
  const found = run.clean.items.find((item) => item.executor === executor);
  assert.ok(found !== undefined, executor);
  return found;
};

/** Setup's `use` step for a CLI on the clean machine. @param {Run} run @param {string} executor */
const stepOf = (run, executor) => {
  const found = run.clean.steps.find(
    (step) => step.executor === executor && step.step === "use",
  );
  assert.ok(found !== undefined, executor);
  return found;
};

/** The control's reply to `key`, to change in place. @param {World} world @param {string} key */
const replyOf = (world, key) => {
  const found = world.find(([name]) => name === key);
  assert.ok(found !== undefined, key);
  return found[1];
};

/** The result of the control's reply to `key`, to change in place. @param {World} world @param {string} key @returns {unknown} */
const resultOf = (world, key) => {
  const body = /** @type {{ result: { result?: unknown } }} */ (
    replyOf(world, key).body
  );
  return body.result.result ?? body.result;
};

/**
 * The control's answer to the `call`th `key`, a copy of the first answer,
 * to change in place: what the verifier reads after its second setup.
 * @param {World} world @param {string} key @param {number} call @returns {unknown}
 */
const laterOf = (world, key, call) => {
  const later = `${key}#${String(call)}`;
  /** @type {Reply} */
  const copy = JSON.parse(JSON.stringify(replyOf(world, key)));
  world.push([later, copy]);
  return resultOf(world, later);
};

/** Which call of each read comes after the second setup; `connection list` and `integration status codex` are also read once before the two reads around it. */
const AFTER = {
  accounts: 3,
  approvals: 3,
  grants: 2,
  receipts: 2,
};

/** The control Node's codex-cli entry in `maia connection detect`. @param {World} world */
const detectedCodex = (world) =>
  /** @type {Detect} */ (resultOf(world, "connection detect")).executors.find(
    ({ executor }) => executor === "codex-cli",
  );

/** @param {World} world */
const accounts = (world) =>
  /** @type {Accounts} */ (resultOf(world, "connection list")).items;

/** @param {World} world */
const approvalOf = (world) =>
  /** @type {Approval} */ (resultOf(world, "integration status codex"));

/** @param {World} world */
const doctorOf = (world) => /** @type {Doctor} */ (resultOf(world, "doctor"));

/** The steps the second `maia setup --yes` found. @param {World} world */
const againOf = (world) =>
  /** @type {SetUp} */ (resultOf(world, "setup --yes")).preview.plan;

/** @param {World} world */
const sessionsOf = (world) =>
  /** @type {Sessions} */ (resultOf(world, "session list"));

/** @param {World} world */
const smokeOf = (world) =>
  sessionsOf(world).items.find(({ title }) => title === "maia doctor smoke");

/** @type {ReadonlyArray<Readonly<[string, Change, RegExp]>>} */
const MISTAKES = [
  [
    "a clean machine with a row missing",
    {
      run: (run) => {
        run.clean.entries = run.clean.entries.filter(
          ({ harness }) => harness !== "pi",
        );
      },
    },
    /the clean machine has rows for .*, not one for each of/u,
  ],
  [
    "a clean machine with a row twice",
    {
      run: (run) => {
        run.clean.entries.push({ ...rowOf(run, "maia-agent") });
      },
    },
    /the clean machine has rows for .*maia-agent, maia-agent/u,
  ],
  [
    "a clean machine with a row for an executor the protocol does not register",
    {
      run: (run) => {
        rowOf(run, "pi").harness = "another-cli";
      },
    },
    /the clean machine has rows for another-cli/u,
  ],
  [
    "a harness connected but not detected",
    {
      run: (run) => {
        Object.assign(rowOf(run, "pi"), { connected: true, detected: false });
      },
    },
    /on the clean machine, pi is connected but not detected/u,
  ],
  [
    "a clean machine with a row from the stand-in control",
    {
      run: (run) => {
        run.clean.entries.forEach((row) => {
          row.standIn = true;
        });
      },
    },
    /on the clean machine, claude-code is a stand-in control row/u,
  ],
  [
    "a clean-machine row with a verdict the runner does not give",
    {
      run: (run) => {
        rowOf(run, "pi").verified = "maybe";
      },
    },
    /on the clean machine, pi is maybe, a verdict the runner does not give/u,
  ],
  [
    "a harness short of verified that leaves a person nothing to do",
    {
      run: (run) => {
        rowOf(run, "grok-cli").personSteps = [" "];
      },
    },
    /on the clean machine, grok-cli is refused with no step for a person/u,
  ],
  [
    "a harness that answered on the clean machine",
    {
      run: (run) => {
        Object.assign(rowOf(run, "maia-agent"), { verified: "yes" });
      },
    },
    /maia-agent answered a smoke with no sign-in: a credential reached the sandbox/u,
  ],
  [
    "a signed-out Claude Code the clean machine did not detect",
    {
      run: (run) => {
        Object.assign(rowOf(run, "claude-code"), {
          connected: false,
          detected: false,
        });
      },
    },
    /claude-code was not detected \(found at \S+\), though a signed-out claude-code is on its PATH/u,
  ],
  [
    "a record that names no folder for the stand-ins",
    {
      run: (run) => {
        run.clean.standIns = " ";
      },
    },
    /the record names no folder for the signed-out stand-ins/u,
  ],
  [
    "a signed-out Codex detect found at no path",
    {
      run: (run) => {
        delete run.clean.found["codex-cli"];
      },
    },
    /codex-cli was not detected \(found at undefined\)/u,
  ],
  [
    "a signed-out Claude Code that stopped short of an approval",
    {
      run: (run) => {
        Object.assign(rowOf(run, "claude-code"), {
          connected: false,
          verified: "no",
        });
      },
    },
    /claude-code at \S+ is connected false, no, not connected true, needs-sign-in/u,
  ],
  [
    "a signed-out Claude Code approved but read as a plain no",
    {
      run: (run) => {
        rowOf(run, "claude-code").verified = "no";
      },
    },
    /claude-code at \S+ is connected true, no, not connected true, needs-sign-in/u,
  ],
  [
    "a signed-out Codex waiting for a sign-in but not approved",
    {
      run: (run) => {
        rowOf(run, "codex-cli").connected = false;
      },
    },
    /codex-cli at \S+ is connected false, needs-sign-in, not connected true, needs-sign-in/u,
  ],
  [
    "a stand-in Claude Code the Node approved",
    {
      run: (run) => {
        run.clean.found["claude-code"] = `${run.clean.standIns}/claude`;
      },
    },
    /claude-code at \S+\/signed-out\/claude is connected true, needs-sign-in, not connected false, no/u,
  ],
  [
    "a Codex whose sign-in setup could not read",
    {
      run: (run) => {
        Object.assign(itemOf(run, "codex-cli"), {
          auth: "unknown",
          reason: "auth-unknown",
        });
      },
    },
    /maia setup read codex-cli as unknown \(auth-unknown\), not signed out/u,
  ],
  [
    "a Claude Code setup read as signed in",
    {
      run: (run) => {
        Object.assign(itemOf(run, "claude-code"), { auth: "vendor-login" });
      },
    },
    /maia setup read claude-code as vendor-login \(signed-out\), not signed out/u,
  ],
  [
    "a Codex setup found signed out for another reason",
    {
      run: (run) => {
        itemOf(run, "codex-cli").reason = "not-on-node-path";
      },
    },
    /maia setup read codex-cli as none \(not-on-node-path\), not signed out/u,
  ],
  [
    "a setup step that names another sign-in",
    {
      run: (run) => {
        stepOf(run, "claude-code").command = "claude login";
      },
    },
    /maia setup's step for claude-code is skipped naming claude login, not one that names claude auth login/u,
  ],
  [
    "a setup step that names another sign-in behind another step of that CLI",
    {
      run: (run) => {
        stepOf(run, "claude-code").command = "claude login";
        run.clean.steps.unshift({
          command: "claude auth login",
          executor: "claude-code",
          state: "needs-person",
          step: "executable",
        });
      },
    },
    /maia setup's step for claude-code is skipped naming claude login/u,
  ],
  [
    "a setup step for a signed-out CLI marked done",
    {
      run: (run) => {
        stepOf(run, "codex-cli").state = "done";
      },
    },
    /maia setup's step for codex-cli is done naming codex login/u,
  ],
  [
    "a row that leaves a person no sign-in",
    {
      run: (run) => {
        const row = rowOf(run, "codex-cli");
        row.personSteps = row.personSteps.filter(
          (step) => !step.includes("codex login"),
        );
      },
    },
    /the clean machine's codex-cli row leaves a person no 'codex login'/u,
  ],
  [
    "a stand-in control that did not verify",
    {
      run: (run) => {
        const [row] = run.control.entries;
        if (row !== undefined) row.verified = "needs-sign-in";
      },
    },
    /the stand-in control's rows are codex-cli \(stand-in\) detected true, connected true, verified needs-sign-in, not one/u,
  ],
  [
    "a stand-in control with a second row",
    {
      run: (run) => {
        const [row] = run.control.entries;
        if (row !== undefined) run.control.entries.push({ ...row });
      },
    },
    /verified yes; codex-cli \(stand-in\) detected true, connected true, verified yes, not one/u,
  ],
  [
    "a stand-in control row for another CLI",
    {
      run: (run) => {
        const [row] = run.control.entries;
        if (row !== undefined) row.harness = "claude-code";
      },
    },
    /the stand-in control's rows are claude-code \(stand-in\)/u,
  ],
  [
    "a control row that is not the stand-in",
    {
      run: (run) => {
        const [row] = run.control.entries;
        if (row !== undefined) row.standIn = false;
      },
    },
    /the stand-in control's rows are codex-cli detected true/u,
  ],
  [
    "a control row verified but not detected",
    {
      run: (run) => {
        const [row] = run.control.entries;
        if (row !== undefined) row.detected = false;
      },
    },
    /codex-cli \(stand-in\) detected false, connected true, verified yes/u,
  ],
  [
    "a control row verified but not connected",
    {
      run: (run) => {
        const [row] = run.control.entries;
        if (row !== undefined) row.connected = false;
      },
    },
    /codex-cli \(stand-in\) detected true, connected false, verified yes/u,
  ],
  [
    "a control account with an empty ID that detect names alike",
    {
      world: (world) => {
        const [first] = accounts(world);
        if (first !== undefined) first.connectionId = "";
        const codex = detectedCodex(world);
        if (codex !== undefined) codex.connection = { connectionId: "" };
      },
    },
    /holds 1 enabled accounts, not one system-default codex-cli account that detect names/u,
  ],
  [
    "a control Node that found another executable",
    {
      world: (world) => {
        const codex = detectedCodex(world);
        if (codex !== undefined) codex.binary.path = "/usr/bin/codex";
      },
    },
    /maia connection detect finds codex-cli at \/usr\/bin\/codex/u,
  ],
  [
    "a stand-in at no path that detect finds at none alike",
    {
      run: (run) => {
        run.control.executable = "";
      },
      world: (world) => {
        const codex = detectedCodex(world);
        if (codex !== undefined) codex.binary.path = "";
      },
    },
    /maia connection detect finds codex-cli at , approved true/u,
  ],
  [
    "a control Node that did not approve the stand-in",
    {
      world: (world) => {
        const codex = detectedCodex(world);
        if (codex !== undefined) codex.executableApproved = false;
      },
    },
    /maia connection detect finds codex-cli at \S+, approved false/u,
  ],
  [
    "a control Node that reads the stand-in as signed out",
    {
      world: (world) => {
        const codex = detectedCodex(world);
        if (codex !== undefined) codex.auth = "none";
      },
    },
    /approved true, none, not the signed-in stand-in/u,
  ],
  [
    "a control Node that found no Codex",
    {
      world: (world) => {
        const codex = detectedCodex(world);
        if (codex !== undefined) codex.binary.found = false;
      },
    },
    /maia connection detect finds codex-cli at/u,
  ],
  [
    "a control Node with no enabled account",
    {
      world: (world) => {
        accounts(world).forEach((account) => {
          account.state = "disabled";
        });
      },
    },
    /the control's Node holds 0 enabled accounts/u,
  ],
  [
    "a control Node with two enabled accounts",
    {
      world: (world) => {
        const [first] = accounts(world);
        if (first !== undefined)
          accounts(world).push({ ...first, connectionId: "connection_other" });
      },
    },
    /the control's Node holds 2 enabled accounts/u,
  ],
  [
    "a control account that is not the system default",
    {
      world: (world) => {
        const [first] = accounts(world);
        if (first !== undefined) first.configRoot = { kind: "managed" };
      },
    },
    /holds 1 enabled accounts, not one system-default codex-cli account/u,
  ],
  [
    "a control account for another CLI",
    {
      world: (world) => {
        const [first] = accounts(world);
        if (first !== undefined) first.executor = "claude-code";
      },
    },
    /holds 1 enabled accounts, not one system-default codex-cli account/u,
  ],
  [
    "a control account detect does not name",
    {
      world: (world) => {
        const codex = detectedCodex(world);
        if (codex !== undefined)
          codex.connection = { connectionId: "connection_other" };
      },
    },
    /holds 1 enabled accounts, not one system-default codex-cli account that detect names/u,
  ],
  [
    "an integration approval that is not active",
    {
      world: (world) => {
        approvalOf(world).items.forEach((item) => {
          item.authorization.state = "revoked";
        });
      },
    },
    /maia integration status codex shows no active approval/u,
  ],
  [
    "an integration approval that waits on a step",
    {
      world: (world) => {
        approvalOf(world).items.forEach((item) => {
          item.nextAction = "apply";
        });
      },
    },
    /maia integration status codex shows no active approval/u,
  ],
  [
    "a doctor that fails",
    {
      world: (world) => {
        doctorOf(world).ok = false;
      },
    },
    /maia doctor fails a check/u,
  ],
  [
    "a doctor that fails the Codex account",
    {
      world: (world) => {
        doctorOf(world).checks.forEach((check) => {
          if (check.code === "codex-cli.account") check.ok = false;
        });
      },
    },
    /maia doctor fails codex-cli\.account$/u,
  ],
  [
    "a doctor that fails the Codex executable",
    {
      world: (world) => {
        doctorOf(world).checks.forEach((check) => {
          if (check.code === "codex-cli.executable") check.ok = false;
        });
      },
    },
    /maia doctor fails codex-cli\.executable$/u,
  ],
  [
    "a second setup that fails",
    {
      world: (world) => {
        Object.assign(replyOf(world, "setup --yes"), {
          body: {
            error: { code: "storage_conflict", message: "planted" },
            ok: false,
          },
          status: 1,
        });
      },
    },
    /a second maia setup --yes exited 1: planted/u,
  ],
  [
    "a second setup that exits 0 but answers not ok",
    {
      world: (world) => {
        replyOf(world, "setup --yes").body = {
          error: { code: "storage_conflict", message: "planted" },
          ok: false,
        };
      },
    },
    /a second maia setup --yes exited 0: planted/u,
  ],
  [
    "a second setup that answers ok but exits non-zero",
    {
      world: (world) => {
        replyOf(world, "setup --yes").status = 2;
      },
    },
    /a second maia setup --yes exited 2: undefined/u,
  ],
  [
    "a second setup that plans no step",
    {
      world: (world) => {
        againOf(world).steps = [];
      },
    },
    /a second maia setup found executable, account, project, grant not done and would still do nothing/u,
  ],
  [
    "a second setup that plans no Project or grant",
    {
      world: (world) => {
        const plan = againOf(world);
        plan.steps = plan.steps.filter(
          ({ step }) => step !== "project" && step !== "grant",
        );
      },
    },
    /a second maia setup found project, grant not done/u,
  ],
  [
    "a second setup that would still change the account",
    {
      world: (world) => {
        againOf(world).steps.forEach((step) => {
          if (step.step === "account") step.state = "change";
        });
      },
    },
    /a second maia setup found account not done and would still use account codex/u,
  ],
  [
    "a second setup that would still register the Project",
    {
      world: (world) => {
        againOf(world).steps.forEach((step) => {
          if (step.step === "project") step.state = "change";
        });
      },
    },
    /a second maia setup found project not done and would still use Project/u,
  ],
  [
    "a second setup that would still change a step of Codex it does not name",
    {
      world: (world) => {
        againOf(world).steps.push({
          executor: "codex-cli",
          state: "change",
          step: "model",
          text: "pick a model",
        });
      },
    },
    /a second maia setup found every step not done and would still pick a model/u,
  ],
  [
    "a second setup that writes a receipt",
    {
      world: (world) => {
        const { items } = /** @type {Receipts} */ (
          laterOf(world, "receipt list --limit 32", AFTER.receipts)
        );
        const [first] = items;
        if (first !== undefined)
          items.unshift({ ...first, receiptId: "receipt_planted" });
      },
    },
    /a second maia setup changed the Node: .*after .*receipt receipt_planted/u,
  ],
  [
    "a second setup that moves the account a revision on",
    {
      world: (world) => {
        const [first] =
          /** @type {Accounts & { items: Array<{ revision: string }> }} */ (
            laterOf(world, "connection list", AFTER.accounts)
          ).items;
        if (first !== undefined) first.revision = "2";
      },
    },
    /a second maia setup changed the Node: .*after account connection_\w+@2/u,
  ],
  [
    "a second setup that grants the account again",
    {
      world: (world) => {
        const { items } = /** @type {Grants} */ (
          laterOf(world, "connection grant list", AFTER.grants)
        );
        const [first] = items;
        if (first !== undefined)
          items.push({ ...first, grantId: "grant_planted" });
      },
    },
    /a second maia setup changed the Node: .*after .*grant grant_planted@1/u,
  ],
  [
    "a second setup that approves the stand-in again",
    {
      world: (world) => {
        /** @type {Approval} */ (
          laterOf(world, "integration status codex", AFTER.approvals)
        ).items.forEach((item) => {
          item.authorization.revision = "3";
        });
      },
    },
    /a second maia setup changed the Node: .*after .*approval plan_codex_\w+@3/u,
  ],
  [
    "a smoke that left no Session",
    {
      world: (world) => {
        sessionsOf(world).items = [];
      },
    },
    /the smoke's Session ran on undefined/u,
  ],
  [
    "a Session that is not the smoke's",
    {
      world: (world) => {
        const smoke = smokeOf(world);
        if (smoke !== undefined)
          sessionsOf(world).items = [{ ...smoke, title: "another Session" }];
      },
    },
    /the smoke's Session ran on undefined/u,
  ],
  [
    "a smoke on another account",
    {
      world: (world) => {
        const smoke = smokeOf(world);
        if (smoke !== undefined)
          smoke.executor = { ...smoke.executor, connectionId: "connection_x" };
      },
    },
    /the smoke's Session ran on connection_x/u,
  ],
  [
    "a smoke whose turn did not complete",
    {
      world: (world) => {
        const smoke = smokeOf(world);
        if (smoke !== undefined) smoke.latestTurnState = "failed";
      },
    },
    /to a failed turn/u,
  ],
  [
    "a smoke Session left unarchived",
    {
      world: (world) => {
        const smoke = smokeOf(world);
        if (smoke !== undefined) delete smoke.archivedAt;
      },
    },
    /archived undefined, not on/u,
  ],
];

/** Runs that must still pass. @type {ReadonlyArray<Readonly<[string, Change]>>} */
const PASSES = [
  ["the run as recorded", {}],
  [
    "a stand-in Claude Code that stopped at detection",
    {
      run: (run) => {
        run.clean.found["claude-code"] = `${run.clean.standIns}/claude`;
        Object.assign(rowOf(run, "claude-code"), {
          connected: false,
          verified: "no",
        });
      },
    },
  ],
  [
    "a stand-in Codex approved and waiting for a sign-in",
    {
      run: (run) => {
        run.clean.found["codex-cli"] = `${run.clean.standIns}/codex`;
      },
    },
  ],
];

void test("the provider-connect run recorded from a canary passes, and fails on a missing or extra row, rows that disagree, an answer with no sign-in, a signed-out CLI setup misreads, a control Maia did not detect, approve, connect or verify, or a second setup that fails or changes the Node", () => {
  PASSES.forEach(([what, change]) => {
    const green = verdict(change);
    assert.equal(green.status, 0, `${what}: ${green.reason}`);
  });
  MISTAKES.forEach(([what, change, reason]) => {
    const { reason: said, status } = verdict(change);
    assert.equal(status, 1, `${what} still passes`);
    assert.match(said, reason, what);
  });
  assert.equal(verdict({ record: false }).status, 3);
});
