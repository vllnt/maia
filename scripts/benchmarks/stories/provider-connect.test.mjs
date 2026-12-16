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
 * @typedef {Readonly<{ body: unknown; status?: number }>} Reply
 * @typedef {Array<[string, Reply]>} World
 * @typedef {{ connected: boolean; detected: boolean; harness: string; personSteps: string[]; reason?: string; standIn: boolean; verified: string }} Row
 * @typedef {{ auth?: string; executor?: string; reason?: string }} Item
 * @typedef {{ command?: string; executor?: string; state?: string; step?: string; text?: string }} Step
 * @typedef {{ clean: { entries: Row[]; items: Item[]; steps: Step[] }; control: { entries: Row[]; executable: string } }} Run
 * @typedef {Readonly<{ record?: boolean; run?: (run: Run) => void; world?: (world: World) => void }>} Change one case's change to the recording
 * @typedef {{ auth?: string; binary: { found: boolean; path: string }; connection?: { connectionId: string }; executableApproved: boolean; executor: string }} Detected
 * @typedef {{ configRoot?: { kind: string }; connectionId: string; executor: string; state: string }} Account
 * @typedef {{ archivedAt?: string; executor: { connectionId: string }; latestTurnState: string; title: string }} SessionRow
 * @typedef {{ executors: Detected[] }} Detect
 * @typedef {{ items: Account[] }} Accounts
 * @typedef {{ items: Array<{ authorization: { state: string }; nextAction: string }> }} Approval
 * @typedef {{ checks: Array<{ code: string; ok: boolean }>; ok: boolean }} Doctor
 * @typedef {{ plan: { steps: Step[] } }} Preview
 * @typedef {{ items: SessionRow[] }} Sessions
 */

const here = dirname(fileURLToPath(import.meta.url));
const verifier = join(here, "verifiers/provider-connect.mjs");
const fake = join(here, "../../fixtures/bench-stories/fake-maia.sh");
/** @type {{ record: Run; world: World }} */
const recorded = JSON.parse(
  readFileSync(
    join(here, "../../fixtures/bench-stories/provider-connect.json"),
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

/** The result of the control's reply to `key`, to change in place. @param {World} world @param {string} key @returns {unknown} */
const resultOf = (world, key) => {
  const found = world.find(([name]) => name === key);
  assert.ok(found !== undefined, key);
  const body = /** @type {{ result: { result?: unknown } }} */ (found[1].body);
  return body.result.result ?? body.result;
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

/** @param {World} world */
const previewOf = (world) =>
  /** @type {Preview} */ (resultOf(world, "setup --dry-run"));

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
    "a harness verified but not connected",
    {
      run: (run) => {
        Object.assign(rowOf(run, "antigravity"), { verified: "yes" });
      },
    },
    /on the clean machine, antigravity is verified but not connected/u,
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
    /claude-code was not detected, though a signed-out claude-code is on its PATH/u,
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
    "a second setup that would still change the account",
    {
      world: (world) => {
        previewOf(world).plan.steps.forEach((step) => {
          if (step.step === "account") step.state = "change";
        });
      },
    },
    /a second maia setup would still use account codex/u,
  ],
  [
    "a second setup that would still register the Project",
    {
      world: (world) => {
        previewOf(world).plan.steps.forEach((step) => {
          if (step.step === "project") step.state = "change";
        });
      },
    },
    /a second maia setup would still use Project/u,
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

void test("the provider-connect run recorded from a canary passes, and fails on a missing or extra row, rows that disagree, an answer with no sign-in, a signed-out CLI setup misreads, a control Maia did not detect, approve, connect or verify, or a setup that would change again", () => {
  const green = verdict();
  assert.equal(green.status, 0, green.reason);
  MISTAKES.forEach(([what, change, reason]) => {
    const { reason: said, status } = verdict(change);
    assert.equal(status, 1, `${what} still passes`);
    assert.match(said, reason, what);
  });
  assert.equal(verdict({ record: false }).status, 3);
});
