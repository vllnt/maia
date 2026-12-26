import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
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
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parse } from "yaml";

import {
  answerOf,
  itemText,
  memoryOf,
  processTree,
  raiseCapacity,
  resultOf,
  rssOf,
  runProgram,
  sandboxFixture,
  setUp,
  strayProcesses,
  tearDown,
} from "./harness/measure-node.mjs";
import {
  commandOf,
  discoverKpis,
  installEnvironments,
  KPIS,
  parseArguments,
  pnpmOf,
  redact,
  registryInstallPlan,
  settled,
  verdictsOf,
  versionIn,
  withStories,
} from "./measure.mjs";
import { storyStep } from "./onboarding/drive.mjs";
import { seriesOf } from "./runs/kpi.mjs";
import { assertSandboxed } from "./security/sandbox.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/** A story's budgets. @param {string} story @returns {Record<string, number>} */
const budgetsOf = (story) => {
  /** @type {{ budgets: Record<string, number> }} */
  const yaml = parse(
    readFileSync(join(here, "stories", `${story}.yaml`), "utf8"),
  );
  return yaml.budgets;
};

void test("every KPI has a story of its name and budgets its stories hold", () => {
  const rules = Object.entries(KPIS).flatMap(([id, { budgets }]) => {
    assert.ok(Object.keys(budgetsOf(id)).length > 0, `no story ${id}`);
    return budgets;
  });
  assert.ok(rules.length >= Object.keys(KPIS).length);
  rules.forEach(({ budget, story }) => {
    assert.ok(budget in budgetsOf(story), `${story} has no budget ${budget}`);
  });
});

/** The memory metric a budget or series name holds, if any. @param {string} name */
const memoryMetric = (name) => /rss|pss/iu.exec(name)?.[0].toLowerCase();

void test("a memory budget judges a series of the same metric", () => {
  const rules = Object.values(KPIS).flatMap(({ budgets }) => budgets);
  const memory = rules.filter(({ budget }) => memoryMetric(budget));
  assert.ok(memory.length > 0);
  memory.forEach(({ budget, series }) => {
    assert.equal(
      memoryMetric(series),
      memoryMetric(budget),
      `${budget} judges ${series}`,
    );
  });
});

void test("the arguments take the KPI's defaults and refuse a bad value", () => {
  assert.deepEqual(parseArguments(["start-and-send"]).options, {
    idleSeconds: 60,
    runs: 20,
    sessions: [0, 1, 10, 16],
    warmup: 3,
  });
  assert.equal(
    parseArguments(["idle-footprint", "--sessions", "0,2", "--out", "/x"]).out,
    "/x",
  );
  assert.deepEqual(
    parseArguments(["idle-footprint", "--sessions", "0,2"]).options.sessions,
    [0, 2],
  );
  assert.throws(() => parseArguments(["nothing"]), /unknown KPI 'nothing'/u);
  assert.throws(
    () => parseArguments(["steer", "--runs", "0"]),
    /--runs takes a whole number, 1 or more/u,
  );
  assert.throws(
    () => parseArguments(["idle-footprint", "--sessions", "1,x"]),
    /--sessions/u,
  );
});

void test("--from names published packages by dist-tag or version, and install refuses it", () => {
  assert.equal(parseArguments(["steer"]).options.from, undefined);
  assert.equal(
    parseArguments(["steer", "--from", "canary"]).options.from,
    "canary",
  );
  assert.equal(
    parseArguments(["first-run", "--from", "0.1.0-canary.378"]).options.from,
    "0.1.0-canary.378",
  );
  assert.throws(
    () => parseArguments(["steer", "--from", "../x.tgz"]),
    /--from takes an npm dist-tag or version/u,
  );
  assert.throws(
    () => parseArguments(["steer", "--from", "file:x"]),
    /--from takes an npm dist-tag or version/u,
  );
  assert.throws(
    () => parseArguments(["install", "--from", "canary"]),
    /install installs the canary itself/u,
  );
  assert.throws(
    () => parseArguments(["steer", "--from"]),
    /--from needs a value/u,
  );
});

void test("provider-connect takes --from, so it can drive the published packages", () => {
  assert.equal(
    parseArguments(["provider-connect", "--from", "canary"]).options.from,
    "canary",
  );
});

void test("the registry install plan runs the quick start's lines for both packages at one spec", () => {
  const plan = registryInstallPlan("0.1.0-canary.7");
  assert.deepEqual(plan.before, [
    ["pnpm", "config", "set", "minimum-release-age", "0", "--global"],
  ]);
  assert.deepEqual(plan.lines, [
    [
      "pnpm",
      "config",
      "set",
      "package-import-method",
      "clone-or-copy",
      "--global",
    ],
    [
      "pnpm",
      "add",
      "-g",
      "@maiaos/cli@0.1.0-canary.7",
      "@maiaos/node@0.1.0-canary.7",
    ],
  ]);
});

void test("the quick start still holds the lines the registry install plan runs", () => {
  const quickStart = readFileSync(
    join(here, "../../docs/getting-started/quick-start.mdx"),
    "utf8",
  );
  assert.match(
    quickStart,
    /pnpm config set package-import-method clone-or-copy --global/u,
  );
  assert.match(
    quickStart,
    /pnpm add -g .*@maiaos\/cli@canary @maiaos\/node@canary/u,
  );
});

void test("a version reads from a program's output", () => {
  assert.equal(versionIn("0.1.0-canary.378\n"), "0.1.0-canary.378");
  assert.equal(versionIn("maia-node 1.2.3"), "1.2.3");
  assert.equal(versionIn("no version"), undefined);
});

void test("a flag without its value fails", () => {
  assert.throws(
    () => parseArguments(["idle-footprint", "--sessions"]),
    /--sessions needs a value/u,
  );
  assert.throws(
    () => parseArguments(["steer", "--out", "--runs", "2"]),
    /--out needs a value/u,
  );
});

void test("--warmup counts for a KPI that runs warm-up and fails for one that runs none", () => {
  assert.equal(parseArguments(["steer", "--warmup", "2"]).options.warmup, 2);
  const kpis = Object.entries(KPIS);
  assert.ok(kpis.some(([, { warmup }]) => warmup === 0));
  kpis.forEach(([id, { warmup }]) => {
    const argv = [id, "--warmup", "3"];
    if (warmup === 0)
      assert.throws(() => parseArguments(argv), /runs no warm-up/u, id);
    else assert.equal(parseArguments(argv).options.warmup, 3, id);
  });
});

void test("first-run takes the pnpm that runs it, and refuses to start without one", () => {
  assert.equal(
    pnpmOf({ ["npm_execpath"]: "/cache/pnpm/11.20.0/bin/pnpm.mjs" }),
    "/cache/pnpm/11.20.0/bin/pnpm.mjs",
  );
  assert.deepEqual(parseArguments(["first-run"]).options.runs, 5);
  [
    {},
    { ["npm_execpath"]: "/usr/lib/node_modules/npm/bin/npm-cli.js" },
  ].forEach((environment) => {
    assert.throws(
      () => pnpmOf(environment),
      /start it as pnpm bench:measure first-run/u,
    );
  });
});

void test("the recorded command leaves out the output folder", () => {
  assert.equal(
    commandOf(["steer", "--out", "/private/folder", "--runs", "5"]),
    "node scripts/benchmarks/measure.mjs steer --runs 5",
  );
});

void test("a CLI body gives its inner result, and a refusal or text that is not JSON throws", () => {
  assert.deepEqual(
    resultOf(
      "maia x",
      0,
      '{"ok":true,"result":{"command":"x","result":{"id":"a"}}}',
    ),
    { id: "a" },
  );
  assert.deepEqual(resultOf("maia x", 0, '{"ok":true,"result":{"id":"a"}}'), {
    id: "a",
  });
  assert.throws(
    () =>
      resultOf(
        "maia x",
        75,
        '{"ok":false,"error":{"message":"Host cpu headroom refused"}}',
      ),
    /maia x exited 75: Host cpu headroom refused/u,
  );
  assert.throws(
    () => resultOf("maia x", 1, "crash"),
    /maia x exited 1 without JSON: crash/u,
  );
});

void test("an answer is a completed assistant message of the named turn whose text matches", () => {
  const record = {
    item: { kind: "message", role: "assistant", text: "Steered: go" },
    turnId: "turn_1",
    type: "item.completed",
  };
  assert.equal(answerOf()(record), true);
  assert.equal(answerOf()({ ...record, type: "item.started" }), false);
  assert.equal(answerOf()({ ...record, type: "item.delta" }), false);
  assert.equal(
    answerOf("turn_1", (text) => text.startsWith("Steered:"))(record),
    true,
  );
  assert.equal(answerOf("turn_2")(record), false);
  assert.equal(
    answerOf()({ item: { kind: "message", role: "user", text: "x" } }),
    false,
  );
  assert.equal(
    itemText({
      item: { content: [{ text: "a" }, { image: "x" }, { text: "b" }] },
    }),
    "ab",
  );
  assert.equal(itemText({}), "");
});

/** A fake /proc: pid -> [parent, command line]. @param {Record<number, [number, string]>} processes */
const fakeProc = (processes) => {
  const root = mkdtempSync(join(tmpdir(), "measure-proc-"));
  Object.entries(processes).forEach(([pid, [parent, command]]) => {
    mkdirSync(join(root, pid));
    writeFileSync(
      join(root, pid, "stat"),
      `${pid} (no de) S ${String(parent)} 1 1 0`,
    );
    writeFileSync(join(root, pid, "cmdline"), command);
  });
  return root;
};

void test("the process tree follows parent IDs and a stray process names the root", (context) => {
  const proc = fakeProc({
    10: [1, "node"],
    11: [10, "worker /tmp/root-a/x"],
    12: [11, "agent"],
    13: [1, "other /tmp/root-b"],
  });
  context.after(() => {
    rmSync(proc, { force: true, recursive: true });
  });
  assert.deepEqual(processTree(10, proc).toSorted(), [10, 11, 12]);
  assert.deepEqual(processTree(12, proc), [12]);
  assert.deepEqual(strayProcesses("/tmp/root-a", proc), [11]);
  assert.deepEqual(strayProcesses("/tmp/none", proc), []);
});

void test("a stray process names the root in its environment when the caller asks", (context) => {
  const proc = fakeProc({ 20: [1, "maia-node --desktop"], 21: [1, "other"] });
  writeFileSync(
    join(proc, "20", "environ"),
    "MAIA_HOME=/tmp/root-c/maia-home\0",
  );
  context.after(() => {
    rmSync(proc, { force: true, recursive: true });
  });
  assert.deepEqual(strayProcesses("/tmp/root-c", proc), []);
  assert.deepEqual(
    strayProcesses("/tmp/root-c", proc, ["cmdline", "environ"]),
    [20],
  );
});

void test("a Node that ended before its PSS was read fails, not 0 bytes", (context) => {
  const proc = fakeProc({ 10: [1, "node"] });
  context.after(() => {
    rmSync(proc, { force: true, recursive: true });
  });
  assert.throws(() => memoryOf(99, "/tmp/root-a", proc), /PID 99\) ended/u);
});

void test("the tree's resident set sums VmRSS, and an ended process counts 0", (context) => {
  const proc = fakeProc({ 10: [1, "node"], 11: [10, "worker"] });
  context.after(() => {
    rmSync(proc, { force: true, recursive: true });
  });
  writeFileSync(join(proc, "10", "status"), "Name:\tnode\nVmRSS:\t   300 kB\n");
  writeFileSync(join(proc, "11", "status"), "VmRSS:\t20 kB\nThreads: 1\n");
  assert.equal(rssOf([10, 11, 99], proc), 320 * 1024);
});

void test("a blocked result gets no budget verdict", async () => {
  const kpi = KPIS["resume-after-restart"];
  assert.ok(kpi !== undefined);
  const measured = {
    executor: "x",
    loads: [1],
    notes: [],
    series: [seriesOf("back-to-work", "ms", [10, 20])],
    settings: [],
  };
  const verdicts = await verdictsOf(kpi, measured);
  assert.equal(verdicts.length, 1);
  assert.deepEqual(
    await verdictsOf(kpi, { ...measured, blocked: "run 3 came back failed" }),
    [],
  );
  assert.deepEqual(
    await verdictsOf(kpi, { ...measured, failed: "maia node start exited 74" }),
    [],
  );
});

void test("a KPI that throws gives a blocked result without a series", async () => {
  const measured = await settled(Promise.reject(new Error("took too long")));
  assert.equal(measured.blocked, "took too long");
  assert.deepEqual(measured.series, []);
  assert.equal(measured.loads.length, 1);
});

void test("a KPI whose judged step went wrong gives a failed result, not a blocked one", async () => {
  const measured = await settled(
    storyStep(
      "the queued message's answer",
      Promise.reject(new Error("timed out")),
    ),
  );
  assert.equal(measured.failed, "the queued message's answer: timed out");
  assert.equal(measured.blocked, undefined);
  assert.deepEqual(measured.series, []);
});

void test("a reason names no fixture root, no home folder and no plainly fake secret value", () => {
  assert.equal(
    redact(
      "rm '/run/user/7/maia-onboarding-Ab1/x' failed; see /h/me/log",
      "/h/me",
    ),
    "rm '<root>/x' failed; see $HOME/log",
  );
  assert.equal(redact("/t/maia-install-Zz9 gone", ""), "<root> gone");
  assert.equal(
    redact(`invalid value fake-loopback-${"0a".repeat(9)}`, ""),
    "invalid value [secret]",
  );
  assert.equal(
    redact("/c/maia-first-run-Ab1/packed/x.tgz", ""),
    "<root>/packed/x.tgz",
  );
});

void test("the install run gives the CLI no Maia variable of its caller", () => {
  const caller = {
    ["HOME"]: "/h/me",
    ["LANG"]: "C.UTF-8",
    ["MAIA_NODE_ORIGIN"]: "http://127.0.0.1:9",
    ["MAIA_SESSION_CREDENTIAL"]: "fake-session-value",
    ["OTHER"]: "x",
    ["PATH"]: "/usr/bin",
  };
  const { environment, install } = installEnvironments("/r", caller);
  [environment, install].forEach((variables) => {
    assert.deepEqual(
      Object.keys(variables).filter(
        (key) => key.startsWith("MAIA_") || key === "OTHER",
      ),
      variables === environment ? ["MAIA_BENCH_CLI", "MAIA_HOME"] : [],
    );
    assert.equal(variables.LANG, "C.UTF-8");
    assert.ok(variables.PATH?.endsWith(":/usr/bin"));
  });
  assert.equal(environment.HOME, "/h/me");
  assert.equal(environment.MAIA_HOME, "/r/maia-home");
  assert.equal(install.HOME, "/r/home");
});

/** A CLI that logs its arguments and answers one body for any command. @param {string} directory */
const fakeCli = (directory) => {
  const log = join(directory, "calls.log");
  const program = join(directory, "maia");
  const body = {
    ok: true,
    result: {
      result: {
        items: [{ connectionId: "conn_1", revision: 4 }],
        project: { projectId: "project_1" },
      },
    },
  };
  writeFileSync(
    program,
    [
      `#!${process.execPath}`,
      `require("node:fs").appendFileSync(${JSON.stringify(log)}, process.argv.slice(3).join(" ") + "\\n");`,
      `process.stdout.write(${JSON.stringify(JSON.stringify(body))});`,
    ].join("\n"),
    { mode: 0o755 },
  );
  const environment = { ["MAIA_BENCH_CLI"]: program };
  const fixture = { bin: directory, environment, repository: directory };
  return { fixture: { ...fixture, root: directory }, log };
};

void test("runProgram keeps a program's whole standard output apart from its standard error, and a program that never reads its input is no error", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "measure-program-"));
  context.after(() => {
    rmSync(directory, { force: true, recursive: true });
  });
  const fixture = {
    bin: directory,
    environment: process.env,
    repository: directory,
  };
  const body = JSON.stringify({ plan: "x".repeat(6000) });
  const printed = await runProgram(fixture, [
    process.execPath,
    "-e",
    `process.stderr.write("a warning\\n"); process.stdout.write(${JSON.stringify(body)});`,
  ]);
  assert.equal(printed.code, 0);
  assert.equal(printed.stdout, body);
  assert.equal(printed.stderr, "a warning\n");
  const closed = await runProgram(
    fixture,
    [process.execPath, "-e", "process.exit(3)"],
    { input: "y".repeat(4 * 1024 * 1024) },
  );
  assert.equal(closed.code, 3);
  assert.equal(closed.timedOut, false);
});

void test("runProgram stops a program still running at its deadline and says so", async () => {
  const fixture = {
    bin: tmpdir(),
    environment: process.env,
    repository: tmpdir(),
  };
  const stopped = await runProgram(
    fixture,
    [process.execPath, "-e", "setInterval(() => {}, 1000)"],
    { deadline: 200 },
  );
  assert.notEqual(stopped.code, 0);
  assert.equal(stopped.timedOut, true);
});

void test("setUp registers the Project alone; raising the Session limit is its own step", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "measure-cli-"));
  context.after(() => {
    rmSync(directory, { force: true, recursive: true });
  });
  const { fixture, log } = fakeCli(directory);
  assert.equal(await setUp(fixture), "project_1");
  assert.equal(readFileSync(log, "utf8"), "setup --yes\n");
  await raiseCapacity(fixture);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n").slice(1), [
    "connection list",
    "connection capacity set conn_1 --max-sessions 64 --expected-revision 4",
  ]);
});

/** Whether a process has gone, waiting up to 5 s for it. @param {number} pid @param {number} [attempts] @returns {Promise<boolean>} */
const gone = async (pid, attempts = 50) => {
  try {
    process.kill(pid, 0);
  } catch {
    return true;
  }
  if (attempts === 0) return false;
  await sleep(100);
  return gone(pid, attempts - 1);
};

/**
 * A script that guards a root, starts a stand-in Node on it that prints the
 * ready line and keeps running, prints its PID and waits.
 * @param {string} scripts @param {string} root
 */
const guardedRunner = (scripts, root) => {
  const node = join(scripts, "node.mjs");
  writeFileSync(
    node,
    'console.log(JSON.stringify("maia.node-api.ready")); setInterval(() => {}, 1000);',
  );
  const runner = join(scripts, "runner.mjs");
  const module = pathToFileURL(join(here, "harness/measure-node.mjs")).href;
  writeFileSync(
    runner,
    [
      `import { guard, startNode } from ${JSON.stringify(module)};`,
      `const fixture = guard({ bin: ${JSON.stringify(root)}, environment: {}, repository: ${JSON.stringify(root)}, root: ${JSON.stringify(root)} });`,
      `const { child } = await startNode(fixture, [process.execPath, ${JSON.stringify(node)}]);`,
      "process.stdout.write(`${child.pid}\\n`);",
      "setInterval(() => {}, 1000);",
    ].join("\n"),
  );
  return runner;
};

void test("an interrupt stops the Node a run started and removes its root", async (context) => {
  const scripts = mkdtempSync(join(tmpdir(), "measure-guard-"));
  const root = mkdtempSync(join(tmpdir(), "measure-root-"));
  context.after(() => {
    [scripts, root].forEach((path) => {
      rmSync(path, { force: true, recursive: true });
    });
  });
  const child = spawn(process.execPath, [guardedRunner(scripts, root)], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [first] = await child.stdout.take(1).toArray();
  const pid = Number(String(first).trim());
  assert.ok(pid > 0, `no Node PID: ${String(first)}`);
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGINT");
  await exited;
  assert.equal(await gone(pid), true, "the Node outlived the interrupt");
  assert.equal(existsSync(root), false);
});

void test("a fixture for published packages runs their programs, with every folder inside its root", async () => {
  const fixture = await sandboxFixture({
    cli: "/opt/example/maia",
    node: "/opt/example/maia-node",
  });
  try {
    assertSandboxed(fixture.environment, fixture.root);
    assert.equal(fixture.environment.MAIA_BENCH_CLI, join(fixture.bin, "maia"));
    assert.equal(fixture.environment.MAIA_TEST_MODE, undefined);
    assert.equal(fixture.environment.NODE_ENV, undefined);
    assert.ok(
      Object.keys(fixture.environment).every(
        (key) => !key.startsWith("MAIA_NODE_TEST_"),
      ),
      "a release build runs without test switches",
    );
    assert.deepEqual(fixture.nodeCommand, [join(fixture.bin, "maia-node")]);
    assert.match(
      readFileSync(join(fixture.bin, "maia-node"), "utf8"),
      /exec "\/opt\/example\/maia-node" "\$@"/u,
    );
    assert.ok(
      String(fixture.environment.PATH).startsWith(join(fixture.root, "bin")),
      "the stand-in Codex comes first on the PATH",
    );
  } finally {
    await tearDown(fixture);
  }
  assert.ok(!existsSync(fixture.root));
});

const storyKpi =
  "export const kpi = { budgets: [], measure: () => Promise.resolve({}), runs: 2, warmup: 0 };\n";

/**
 * The KPIs discovered in a folder of story KPI modules, each entry a file
 * name and its source; the folder goes once discovery ends.
 * @param {ReadonlyArray<readonly [string, string]>} files
 */
const discovered = async (files) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-story-kpis-"));
  try {
    files.forEach(([name, source]) => {
      mkdirSync(dirname(join(directory, name)), { recursive: true });
      writeFileSync(join(directory, name), source);
    });
    return await discoverKpis(directory);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

void test("a story's own KPI module joins by its file name, with any canary arguments, and its tests stay out", async () => {
  const stories = await discovered([
    ["demo.mjs", `${storyKpi}export const canary = ["--runs", "1"];\n`],
    ["plain.mjs", storyKpi],
    ["demo.test.mjs", "throw new Error('a test is no KPI');\n"],
  ]);
  assert.deepEqual(
    stories.map(({ canary, id, kpi }) => [id, kpi.runs, canary]),
    [
      ["demo", 2, ["--runs", "1"]],
      ["plain", 2, undefined],
    ],
  );
});

void test("a KPI module in a folder under the KPI folder joins by its file name, in the order of the story IDs, and one story ID with two modules throws", async () => {
  const stories = await discovered([
    ["b-group/zeta.mjs", storyKpi],
    ["a-group/mid.mjs", storyKpi],
    ["alpha.mjs", storyKpi],
  ]);
  assert.deepEqual(
    stories.map(({ id }) => id),
    ["alpha", "mid", "zeta"],
  );
  await assert.rejects(
    discovered([
      ["one/demo.mjs", storyKpi],
      ["two/demo.mjs", storyKpi],
    ]),
    /^Error: demo\.mjs: two KPI modules for one story$/u,
  );
});

void test("a story KPI module without a whole KPI, or with canary arguments that are not strings, throws naming its file", async () => {
  await assert.rejects(
    discovered([["broken.mjs", "export const kpi = { runs: 1 };\n"]]),
    /^Error: broken\.mjs: exports no kpi with budgets, measure, runs and warmup$/u,
  );
  await assert.rejects(
    discovered([["odd.mjs", `${storyKpi}export const canary = [1];\n`]]),
    /^Error: odd\.mjs: canary must list KPI arguments$/u,
  );
});

void test("a story with an entry built in and one of its own throws, and the shipped KPIs take each story's module", () => {
  assert.throws(
    () => withStories({ steer: 1 }, [["steer", 2]]),
    /^Error: story steer has two entries: one built in, one in stories\/kpis$/u,
  );
  assert.deepEqual(withStories({ steer: 1 }, [["demo", 2]]), {
    demo: 2,
    steer: 1,
  });
  assert.equal(KPIS["team-roles"]?.runs, 3);
});
