import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import process from "node:process";
import test from "node:test";

import {
  canaryCounts,
  canaryReport,
  canarySection,
  installTools,
} from "./native-canary.mjs";
import { countsText } from "./native-outcome.mjs";

const baseline = {
  blockers: 5,
  entry: "src/bin/main.ts",
  fences: 0,
  islandReasons: 43,
  scriptc: "0.5.2",
};
const versions = "effect 4.2.1, scriptc 0.5.2";

/** Advice the canary may never give: it changes no pinned baseline. */
const advice = /--write|lower the baseline|re-seed|commit it/u;

/** The host on Effect 4.2.1: coverage stops in preflight and the build fails. */
const failedHost = {
  findings: [
    "scriptc coverage exit 1 with no report the gate reads (scriptc stopped in phase preflight): error SC0001",
    "scriptc build exit 1 without an executable: src/host/host.ts:15:25 - error SC0001: Cannot find module 'effect/Crypto'\n  15 | import * as Crypto from \"effect/Crypto\";",
  ],
  measured: [
    "no executable, so no link, output or start measure",
    countsText(),
  ],
};

void test("a failed candidate build says what failed and that the counts are unavailable", () => {
  const { findings, text } = canarySection({
    baseline,
    name: "@maiaos/host-prototype",
    outcome: failedHost,
    versions,
  });
  assert.equal(findings.length, 2, "the step fails, so the job reports it");
  assert.match(text, /^### @maiaos\/host-prototype: candidate fails$/mu);
  assert.match(
    text,
    /- measured: blockers, own fences and Node island reasons: unavailable/u,
  );
  assert.match(
    text,
    /- candidate failure: scriptc build exit 1 without an executable: .*effect\/Crypto'\n\n {2}```text\n {4}15 \| import/u,
  );
  assert.doesNotMatch(text, advice);
  assert.doesNotMatch(
    text,
    /\b0 blockers\b/u,
    "no zero stands in for a missing measure",
  );
});

/** The proxy on Effect 4.2.1: coverage counts, but the build needs Node. */
const proxyCounts = {
  blockers: 0,
  fences: 0,
  islandReasons: 57,
  version: "0.5.2",
};
const failedProxy = {
  counts: proxyCounts,
  findings: [
    "scriptc build exit 1 without an executable: error SC8005: this program calls into Node.js (@scriptc/node), but no libnode pack is installed",
  ],
  measured: [countsText(proxyCounts)],
};

void test("candidate counts above the pinned baseline fail, below it are notes, and nothing advises a change", () => {
  assert.deepEqual(canaryCounts(proxyCounts, baseline), {
    failures: ["islandReasons 57, pinned baseline 43: above it"],
    notes: ["blockers 0, pinned baseline 5: below it, information only"],
  });
  const { findings, text } = canarySection({
    baseline,
    name: "@maiaos/model-proxy-prototype",
    outcome: failedProxy,
    versions,
  });
  assert.equal(findings.length, 2);
  assert.match(
    text,
    /- candidate failure: scriptc build exit 1 without an executable: error SC8005/u,
  );
  assert.match(
    text,
    /- note: blockers 0, pinned baseline 5: below it, information only/u,
  );
  assert.doesNotMatch(text, advice);
});

void test("counts from another scriptc version are notes, and a passing candidate says so", () => {
  const counts = {
    blockers: 9,
    fences: 0,
    islandReasons: 43,
    version: "0.6.0",
  };
  assert.deepEqual(canaryCounts(counts, baseline), {
    failures: [],
    notes: [
      "blockers 9, pinned baseline 5 (scriptc 0.6.0 against the pinned 0.5.2, not comparable)",
    ],
  });
  assert.deepEqual(canaryCounts(undefined, baseline), {
    failures: [],
    notes: [],
  });
  const { findings, text } = canarySection({
    baseline,
    name: "@maiaos/host-prototype",
    outcome: {
      counts: { ...counts, blockers: 5, version: "0.5.2" },
      findings: [],
      measured: [],
    },
    versions,
  });
  assert.deepEqual(findings, []);
  assert.match(text, /: candidate passes$/mu);
});

void test("the report's introduction claims no build when no candidate built", () => {
  const host = canarySection({
    baseline,
    name: "@maiaos/host-prototype",
    outcome: failedHost,
    versions,
  });
  const proxy = canarySection({
    baseline,
    name: "@maiaos/model-proxy-prototype",
    outcome: failedProxy,
    versions,
  });
  const { passed, report } = canaryReport([host, proxy]);
  assert.equal(passed, false, "the script exits 1, and the step reports it");
  assert.match(
    report,
    /^This report checks the native programs against the latest Effect 4\.x and scriptc\./mu,
  );
  assert.doesNotMatch(report, /\bbuilt\b/u);
  assert.match(
    report,
    /host-prototype: candidate fails[\s\S]*Cannot find module 'effect\/Crypto'/u,
  );
  assert.match(report, /model-proxy-prototype: candidate fails[\s\S]*SC8005/u);
  assert.doesNotMatch(report, advice);
});

/**
 * A pnpm that installs a scriptc package the way 0.6 ships: a launcher
 * that writes the compiler on its first run, and no compiler yet.
 * @param {string} root @returns {string} the folder holding that pnpm
 */
const launcherOnlyPnpm = (root) => {
  const bin = join(root, "bin");
  mkdirSync(bin);
  const launcher = [
    'import { mkdirSync, writeFileSync } from "node:fs";',
    'const bin = new URL("bin/", import.meta.url);',
    "mkdirSync(bin, { recursive: true });",
    'writeFileSync(new URL("scriptc.exe", bin), "#!/bin/sh\\nexit 9\\n");',
  ].join("\n");
  writeFileSync(
    join(bin, "pnpm"),
    `#!/bin/sh\nmkdir -p node_modules/scriptc\ncat > node_modules/scriptc/launcher.mjs <<'EOF'\n${launcher}\nEOF\n`,
  );
  chmodSync(join(bin, "pnpm"), 0o755);
  return bin;
};

void test("the canary's scriptc install ends with a compiler when the package writes it on first launch", () => {
  const root = mkdtempSync(join(tmpdir(), "native-canary-tools-"));
  const path = process.env.PATH;
  try {
    process.env.PATH = `${launcherOnlyPnpm(root)}${delimiter}${path ?? ""}`;
    const scriptc = installTools(join(root, "tools"));
    assert.equal(
      scriptc,
      join(root, "tools/node_modules/scriptc/bin/scriptc.exe"),
    );
    assert.ok(existsSync(scriptc), "no compiler after the install");
  } finally {
    process.env.PATH = path;
    rmSync(root, { force: true, recursive: true });
  }
});
