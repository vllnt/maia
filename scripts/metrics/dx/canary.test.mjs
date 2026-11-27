import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, URL } from "node:url";

import { clean, refusal, suite, timingFile, versions } from "./canary.mjs";
import { canaryStepNames } from "./canary-path.mjs";
import { run } from "./dx.mjs";
import { readJson } from "./report.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const directory = mkdtempSync(join(tmpdir(), "dx-canary-"));
after(() => {
  rmSync(directory, { force: true, recursive: true });
});

const host = { manager: "running", status: "" };

void test("the command starts on a host whose user service manager answers, with a clean checkout", () => {
  assert.equal(refusal(host), undefined);
  assert.equal(refusal({ ...host, manager: "degraded" }), undefined);
});

void test("the command refuses a host where no user service manager answers (no answer at all where the host has none), says what it needs and never falls back to the in-process restart", () => {
  ["", "offline", "stopping"].forEach((manager) => {
    const refused = refusal({ ...host, manager });
    assert.match(refused ?? "", /No user service manager answers here/u);
    assert.match(refused ?? "", /systemctl --user is-system-running/u);
    assert.match(refused ?? "", /never falls back to the in-process restart/u);
  });
});

void test("the command refuses a checkout with uncommitted changes, tracked or not, and names them", () => {
  [" M package.json", "?? scripts/new.mjs"].forEach((status) => {
    const refused = refusal({ ...host, status });
    assert.match(refused ?? "", /uncommitted changes/u);
    assert.ok(refused?.includes(status));
  });
});

void test("the timing file the command writes is one the collector takes, and it fills metric 1 with the ship result of the same canary", () => {
  const commit = "a".repeat(40);
  const timing = join(directory, "canary-timing.json");
  writeFileSync(
    timing,
    JSON.stringify(
      timingFile({
        commit,
        load: { after: 2.5, before: 1.5 },
        startedAt: "2026-11-18T11:55:00.000Z",
        steps: canaryStepNames.map((name, index) => ({
          name,
          seconds: index + 0.125,
        })),
      }),
    ),
  );
  // prettier-ignore
  const collected = run(["collect", "--runs", join(here, "fixtures", "runs.json"), "--window=2026-11-11..2026-11-18", "--label=fixture", `--sha=${commit}`, "--canary-timing", timing, "--ship-result", join(here, "fixtures", "ship-result.json")]);
  assert.equal(collected.exitCode, 0, collected.output);
  const report = join(directory, "report.json");
  writeFileSync(report, collected.output);
  const checked = run(["check", report, "--require-measured"]);
  assert.equal(checked.exitCode, 0, checked.output);
  const { canary } = /** @type {{ canary: { version: string } }} */ (
    readJson(report)
  );
  assert.equal(canary.version, versions.canary);
});

void test("the upgrade suite has the case the command runs and reads the plan from the variable the command sets", () => {
  const source = readFileSync(
    join(here, "../../../services/node", suite.file),
    "utf8",
  );
  assert.ok(source.includes(`describePacked("${suite.case}"`));
  assert.ok(source.includes(`CANARY_PLAN_VARIABLE = "${suite.plan}"`));
});

void test("cleaning takes a run ID and nothing that could name another folder or unit", () => {
  ["", "../x", "c1/../..", "C12345", "1abc", "c12345678", "c*"].forEach(
    (id) => {
      assert.throws(() => clean(id), /A run ID is a letter/u, id);
    },
  );
});
