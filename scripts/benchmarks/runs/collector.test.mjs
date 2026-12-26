import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  collectRun,
  directoryBytes,
  parseVerifier,
  readCgroup,
  writeRun,
} from "./collector.mjs";
import { decodeRun, RUN_SCHEMA } from "./run-schema.mjs";

/**
 * The collector and the `maia.bench/v1` schema, with no live Node. Every run
 * in `scripts/fixtures/bench-runs/runs` must decode, and must be what the
 * collector writes from the fake cgroup directory and install tree beside
 * them. A run without a verifier result is invalid, and the error names it.
 *
 * @typedef {import("./collector.mjs").Observed} Observed
 * @typedef {import("./run-schema.mjs").Run} Run
 */

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "../../fixtures/bench-runs");
const recorded = join(fixtures, "runs");
const cgroupDirectory = join(fixtures, "cgroup");
const installDirectory = join(fixtures, "install");
const scratch = mkdtempSync(join(tmpdir(), "maia-collector-"));
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
});

/** @param {string} id */
const recordedRun = (id) => {
  const run = /** @type {Run} */ (
    JSON.parse(readFileSync(join(recorded, `${id}.json`), "utf8"))
  );
  return run;
};

/** The verifier's exit status and its one JSON line. @param {number} status @param {object} line */
const verdict = (status, line) => ({
  status,
  stdout: `${JSON.stringify(line)}\n`,
});

const start = new Date("2026-11-21T08:00:00.000Z");
/** @param {number} seconds */
const after = (seconds) => new Date(start.getTime() + seconds * 1000);

const base = {
  cgroupDirectory,
  coldStartMilliseconds: [112, 98, 105, 101, 99, 140, 103, 100, 97, 120],
  driver: /** @type {const} */ ("scripted"),
  installDirectory,
  interventions: 0,
  startedAt: start,
  tool: { name: "fake-maia", version: "0.0.0" },
  turns: 2,
};

/** @type {Observed} */
const first = {
  ...base,
  driver: "agent",
  finishedAt: after(42.5),
  id: "first-run-agent-1",
  story: "first-run",
  tokens: { input: 18_250, output: 2140 },
  turns: 3,
  verifier: verdict(0, { result: "pass", story: "first-run" }),
};

/**
 * What a runner saw for each recorded run: a pass with an agent and its
 * tokens, a failure, an unsupported story and a pass after a fault.
 * @type {ReadonlyArray<Observed>}
 */
const observed = [
  first,
  {
    ...base,
    finishedAt: after(12),
    id: "bad-input-scripted-1",
    story: "bad-input",
    verifier: verdict(1, {
      reason: "maia session show is not a clear exit 66",
      result: "fail",
      story: "bad-input",
    }),
  },
  {
    ...base,
    finishedAt: after(1.5),
    id: "signed-trigger-scripted-1",
    story: "signed-trigger",
    turns: 0,
    verifier: verdict(3, {
      reason: "inbound triggers have no command yet (B5)",
      result: "unsupported",
      story: "signed-trigger",
    }),
  },
  {
    ...base,
    fault: { injected: ["network-loss"], recoverySeconds: 7.5, workLost: 0 },
    finishedAt: after(95.25),
    id: "flaky-network-scripted-1",
    story: "flaky-network",
    verifier: verdict(0, { result: "pass", story: "flaky-network" }),
  },
];

const recordedFiles = readdirSync(recorded).sort();
const flaky = recordedRun("flaky-network-scripted-1");

/** @type {ReadonlyArray<readonly [string, Record<string, unknown>, string]>} */
const outsideTheSchema = [
  ["an excess field", { claim: "passed" }, "claim"],
  ["another schema", { schema: "maia.bench/v2" }, "schema"],
  ["an id that is a path", { id: "../first-run" }, "id"],
  ["a story that is not an id", { story: "First run" }, "story"],
  ["a negative wall time", { wallSeconds: -1 }, "wallSeconds"],
  ["a fractional turn count", { turns: 1.5 }, "turns"],
  ["a start that is not UTC", { startedAt: "2026-11-21 08:00" }, "startedAt"],
  ["an unknown driver", { driver: "person" }, "driver"],
  [
    "an unknown fault",
    { fault: { ...flaky.fault, injected: ["flood"] } },
    "fault",
  ],
  [
    "a fault with no kind",
    { fault: { ...flaky.fault, injected: [] } },
    "fault",
  ],
  ["a tool with no version", { tool: { name: "x", version: "" } }, "tool"],
];

/** @type {ReadonlyArray<readonly [string, (directory: string) => void, RegExp]>} */
const damages = [
  [
    "a peak that is not a byte count",
    (directory) => {
      writeFileSync(join(directory, "memory.peak"), "max\n");
    },
    /memory\.peak is not a byte count/u,
  ],
  [
    "no CPU usage",
    (directory) => {
      writeFileSync(join(directory, "cpu.stat"), "user_usec 1\n");
    },
    /cpu\.stat has no usage_usec/u,
  ],
  [
    "a missing file",
    (directory) => {
      rmSync(join(directory, "memory.current"));
    },
    /ENOENT.*memory\.current/u,
  ],
];

void test("every recorded run decodes as maia.bench/v1", () => {
  const problems = recordedFiles.flatMap((file) => {
    try {
      const { id, story } = decodeRun(
        JSON.parse(readFileSync(join(recorded, file), "utf8")),
      );
      return [
        ...(`${id}.json` === file ? [] : [`${file}: id is ${id}`]),
        ...(existsSync(join(here, "../stories", `${story}.yaml`))
          ? []
          : [`${id}: story ${story} has no story file`]),
      ];
    } catch (error) {
      return [error instanceof Error ? error.message : String(error)];
    }
  });
  assert.deepEqual(problems, []);
  const runs = recordedFiles.map((file) => recordedRun(file.slice(0, -5)));
  assert.deepEqual(
    new Set(runs.map(({ verifier }) => verifier.result)),
    new Set(["fail", "pass", "unsupported"]),
  );
  assert.ok(runs.some(({ fault }) => fault !== undefined));
  assert.ok(runs.some(({ tokens }) => tokens !== undefined));
});

void test("the collector writes the recorded runs from the fake cgroup and install tree", () => {
  assert.deepEqual(
    recordedFiles,
    observed.map(({ id }) => `${id}.json`).sort(),
  );
  observed.forEach((run) => {
    assert.deepEqual(collectRun(run), recordedRun(run.id), run.id);
  });
  assert.deepEqual(readCgroup(cgroupDirectory), {
    cpuSeconds: 42.5,
    idleRssBytes: 268_435_456,
    peakRssBytes: 314_572_800,
  });
  assert.equal(directoryBytes(installDirectory), 140);
  const run = collectRun(first);
  assert.deepEqual(run.coldStartMs, { p50: 101, p95: 140, samples: 10 });
  assert.equal(run.wallSeconds, 42.5);
});

void test("a run without a verifier result is invalid and the error names the run", () => {
  const { verifier, ...withoutVerifier } = recordedRun("first-run-agent-1");
  assert.equal(verifier.result, "pass");
  assert.throws(
    () => decodeRun(withoutVerifier),
    /^Error: first-run-agent-1: Missing key at \["verifier"\]$/u,
  );
  assert.throws(
    () => decodeRun({ ...withoutVerifier, verifier: { result: "fail" } }),
    /first-run-agent-1: .*verifier/u,
    "a failure says why",
  );
  assert.throws(
    () => decodeRun({ ...withoutVerifier, verifier: { result: "claimed" } }),
    /first-run-agent-1: .*verifier/u,
  );
});

void test("the collector reads the verifier's own result and never a guess", () => {
  const pass = verdict(0, { result: "pass", story: "first-run" });
  assert.deepEqual(parseVerifier(pass, "first-run"), { result: "pass" });
  /** @type {ReadonlyArray<readonly [string, Observed["verifier"]]>} */
  const none = [
    ["a crash", { status: 1, stdout: "" }],
    ["another exit code", { ...pass, status: 2 }],
    ["an exit code that disagrees", { ...pass, status: 1 }],
    ["another story", verdict(0, { result: "pass", story: "install" })],
    ["no JSON", { status: 0, stdout: "all good\n" }],
    ["a claim", verdict(0, { result: "claimed", story: "first-run" })],
  ];
  none.forEach(([name, verifier]) => {
    assert.equal(parseVerifier(verifier, "first-run"), undefined, name);
    assert.throws(
      () => collectRun({ ...first, verifier }),
      /^Error: first-run-agent-1: .*verifier/u,
      name,
    );
  });
  const directory = mkdtempSync(join(scratch, "runs-"));
  assert.throws(
    () => writeRun(directory, /** @type {never} */ ({ id: "no-verifier" })),
    /^Error: no-verifier: /u,
  );
  assert.deepEqual(readdirSync(directory), []);
});

void test("a run outside the schema is invalid and the error names the run and the field", () => {
  outsideTheSchema.forEach(([name, changes, field]) => {
    const input = { ...flaky, ...changes };
    assert.throws(
      () => decodeRun(input),
      (error) =>
        error instanceof Error &&
        error.message.startsWith(`${input.id}: `) &&
        error.message.includes(`at ["${field}"]`),
      name,
    );
  });
  assert.equal(flaky.schema, RUN_SCHEMA);
  assert.throws(
    () => collectRun({ ...first, coldStartMilliseconds: [] }),
    /^Error: first-run-agent-1: .* at \["coldStartMs"\]/mu,
    "no cold start samples",
  );
});

void test("the collector fails closed on a cgroup it cannot read", () => {
  damages.forEach(([name, damage, problem]) => {
    const directory = mkdtempSync(join(scratch, "cgroup-"));
    cpSync(cgroupDirectory, directory, { recursive: true });
    damage(directory);
    assert.throws(() => readCgroup(directory), problem, name);
  });
});

void test("the install size counts regular files and no symbolic link", () => {
  const tree = mkdtempSync(join(scratch, "install-"));
  cpSync(installDirectory, tree, { recursive: true });
  symlinkSync(join(tree, "lib"), join(tree, "link"));
  symlinkSync(join(tree, "lib/payload.txt"), join(tree, "lib/copy.txt"));
  assert.equal(directoryBytes(tree), 140);
});

void test("a run is written once under its id", () => {
  const directory = mkdtempSync(join(scratch, "runs-"));
  const file = writeRun(directory, flaky);
  assert.equal(file, join(directory, "flaky-network-scripted-1.json"));
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), flaky);
  assert.throws(() => writeRun(directory, flaky), /EEXIST/u);
});
