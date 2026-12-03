import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import {
  baselinePath,
  compareWithBaseline,
  doctorArguments,
  readBaseline,
} from "./react-doctor.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

/** @param {string} filePath @param {string} rule @param {number} [line] */
const finding = (filePath, rule, line = 1) => ({
  filePath,
  line,
  rule,
  title: `${rule} title`,
});

void test("passes findings the baseline counts exactly", () => {
  const { problems } = compareWithBaseline(
    [
      finding("src/a.tsx", "no-array-index-as-key"),
      finding("src/a.tsx", "no-array-index-as-key", 9),
    ],
    { ["src/a.tsx: no-array-index-as-key"]: 2 },
  );
  assert.deepEqual(problems, []);
});

void test("fails a finding beyond the baseline and names each finding of that file and rule", () => {
  const { fix, problems } = compareWithBaseline(
    [
      finding("src/a.tsx", "no-array-index-as-key", 3),
      finding("src/b.tsx", "js-hoist-intl", 7),
    ],
    { ["src/a.tsx: no-array-index-as-key"]: 1 },
  );
  assert.deepEqual(problems, [
    "src/b.tsx: js-hoist-intl: 1 finding(s), the baseline allows 0",
    "  apps/web/src/b.tsx:7 js-hoist-intl title",
  ]);
  assert.match(fix ?? "", /never raise one/u);
});

void test("fails a count the scan no longer reaches, so the baseline only shrinks", () => {
  const { problems } = compareWithBaseline(
    [finding("src/a.tsx", "no-array-index-as-key")],
    {
      ["src/a.tsx: no-array-index-as-key"]: 3,
      ["src/gone.tsx: js-hoist-intl"]: 1,
    },
  );
  assert.deepEqual(problems, [
    `${baselinePath}: lower "src/a.tsx: no-array-index-as-key" from 3 to 1`,
    `${baselinePath}: remove "src/gone.tsx: js-hoist-intl", which no longer occurs`,
  ]);
});

void test("scans offline: no score API, share URL, crash report or dependency lookup", () => {
  const arguments_ = doctorArguments("/tmp/report.json");
  assert.ok(arguments_.includes("--no-score"));
  assert.ok(arguments_.includes("--no-supply-chain"));
  assert.deepEqual(arguments_.slice(-3), [
    "--json",
    "--json-out",
    "/tmp/report.json",
  ]);
});

void test("the baseline holds positive counts", () => {
  const counts = Object.values(readBaseline(root));
  assert.ok(counts.length > 0);
  assert.ok(counts.every((count) => Number.isInteger(count) && count > 0));
});

void test("the web app's lint runs it, and its Turborepo inputs hold the script and the baseline", () => {
  /** @type {{ scripts: Record<string, string>; devDependencies: Record<string, string> }} */
  const web = JSON.parse(readFileSync(`${root}/apps/web/package.json`, "utf8"));
  assert.match(
    web.scripts.lint ?? "",
    /&& node \.\.\/\.\.\/scripts\/quality\/react-doctor\.mjs$/u,
  );
  assert.match(
    web.devDependencies["react-doctor"] ?? "",
    /^\d+\.\d+\.\d+$/u,
    "pinned exactly",
  );
  /** @type {{ tasks: Record<string, { inputs?: ReadonlyArray<string> }> }} */
  const turbo = JSON.parse(readFileSync(`${root}/turbo.json`, "utf8"));
  const inputs = turbo.tasks["@maiaos/web#lint"]?.inputs ?? [];
  assert.ok(inputs.includes("$TURBO_ROOT$/scripts/quality/react-doctor.mjs"));
  assert.ok(inputs.includes(`$TURBO_ROOT$/${baselinePath}`));
  assert.deepEqual(
    inputs.filter((input) => !input.includes("react-doctor")),
    turbo.tasks.lint?.inputs,
    "every other lint input stays the shared one",
  );
});
