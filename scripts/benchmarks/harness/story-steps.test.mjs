import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { firstRunFromPack, stoppedBy } from "../measure.mjs";
import {
  driveFlow,
  judged,
  makeFixture,
  removeFolders,
  StoryFailure,
} from "../onboarding/drive.mjs";

import {
  crowdedHost,
  forget,
  readyNode,
  sandboxFixture,
  startDocumented,
  tearDown,
} from "./measure-node.mjs";

/**
 * The stand-in `maia`: it logs each call to `log`, and `node start` prints
 * the file `said` on stderr and exits `startCode`.
 * @param {string} log @param {string} said
 * @param {Readonly<{ pid: number; startCode: number }>} behaviour
 */
const loggedCli = (log, said, { pid, startCode }) =>
  [
    "#!/bin/sh\ncat > /dev/null",
    `echo "maia $*" >> '${log}'`,
    'case "$*" in',
    `  "node start") cat '${said}' >&2; exit ${String(startCode)} ;;`,
    `  "--json status") echo '{"ok":true,"result":{"pid":${String(pid)}}}' ;;`,
    "esac",
    "",
  ].join("\n");

/**
 * Installed programs that log each call: `maia node start` exits with
 * `startCode`, `maia --json status` names `pid`, and `maia-node` itself
 * logs and exits 1, so a story that spawns it in place of `maia node start` shows
 * in the log. `maia` reads its standard input to the end first, so the
 * pipe stays open until the runner's write of the empty input lands: a
 * shell that exits at once can close it first, and the write then fails
 * with EPIPE.
 * `startText` is what `maia node start` prints on stderr.
 * @param {import("node:test").TestContext} context
 * @param {Readonly<{ pid: number; startCode: number; startText?: string }>} behaviour
 */
const loggedProduct = (
  context,
  { pid, startCode, startText = "the Node did not answer ready\n" },
) => {
  const folder = mkdtempSync(join(tmpdir(), "story-steps-"));
  context.after(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  const log = join(folder, "calls.log");
  const said = join(folder, "start.txt");
  writeFileSync(said, startText);
  writeFileSync(
    join(folder, "maia"),
    loggedCli(log, said, { pid, startCode }),
    {
      mode: 0o700,
    },
  );
  writeFileSync(
    join(folder, "maia-node"),
    `#!/bin/sh\necho "maia-node $*" >> '${log}'\nexit 1\n`,
    { mode: 0o700 },
  );
  return {
    calls: () =>
      existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [],
    product: { cli: join(folder, "maia"), node: join(folder, "maia-node") },
  };
};

void test("a story's Node starts with maia node start and takes the PID maia status names", async (context) => {
  const running = spawn("sleep", ["30"], { stdio: "ignore" });
  context.after(() => running.kill("SIGKILL"));
  const pid = running.pid ?? 0;
  const { calls, product } = loggedProduct(context, { pid, startCode: 0 });
  const fixture = await sandboxFixture(product);
  try {
    const node = await startDocumented(fixture);
    assert.equal(node.pid, pid);
    assert.deepEqual(fixture.nodes, [pid]);
    assert.deepEqual(calls(), ["maia node start", "maia --json status"]);
    forget(fixture, pid);
    assert.deepEqual(fixture.nodes, []);
  } finally {
    await tearDown(fixture);
  }
});

void test("a story fails, naming the step, when maia node start fails, and never spawns maia-node itself", async (context) => {
  const { calls, product } = loggedProduct(context, { pid: 1, startCode: 74 });
  const refused = await readyNode({ product }).catch(
    (/** @type {unknown} */ error) => error,
  );
  assert.ok(refused instanceof StoryFailure, String(refused));
  assert.match(
    refused.message,
    /^maia node start exited 74: the Node did not answer ready/u,
  );
  assert.deepEqual(calls(), ["maia node start"]);
  assert.deepEqual(stoppedBy(refused), { failed: refused.message });
});

void test("a failed maia node start gives the story its first line, cut to 400 characters, not the tail", async (context) => {
  const reason =
    "maia: The Node did not start: Could not prepare the local runtime directory.";
  const { product } = loggedProduct(context, {
    pid: 1,
    startCode: 69,
    startText: `\n${reason}\n${"detail line\n".repeat(60)}`,
  });
  const refused = await readyNode({ product }).catch(
    (/** @type {unknown} */ error) => error,
  );
  assert.ok(refused instanceof StoryFailure, String(refused));
  assert.equal(refused.message, `maia node start exited 69: ${reason}`);

  const long = loggedProduct(context, {
    pid: 1,
    startCode: 69,
    startText: `${reason} ${"x".repeat(600)}\n`,
  });
  const cut = await readyNode({ product: long.product }).catch(
    (/** @type {unknown} */ error) => error,
  );
  assert.ok(cut instanceof StoryFailure, String(cut));
  const given = cut.message.slice("maia node start exited 69: ".length);
  assert.equal(given.length, 400);
  assert.ok(given.startsWith(reason), given);
  assert.ok(given.endsWith("..."), given);
});

void test("a failed maia node start's 400-character reason never ends in half of a surrogate pair", async (context) => {
  const paired = loggedProduct(context, {
    pid: 1,
    startCode: 69,
    startText: `${"x".repeat(396)}${"\u{1F600}".repeat(10)}\n`,
  });
  const split = await readyNode({ product: paired.product }).catch(
    (/** @type {unknown} */ error) => error,
  );
  assert.ok(split instanceof StoryFailure, String(split));
  assert.equal(
    split.message,
    `maia node start exited 69: ${"x".repeat(396)}...`,
  );
});

const FAILING_FLOW = [
  "## 1. Start",
  "",
  "```sh",
  "false",
  "```",
  "",
  "## 2. Send",
  "",
  "```sh",
  "maia session create --project p --text hi",
  "```",
  "",
].join("\n");

void test("a typed quick-start line that exits non-zero fails the first run instead of blocking it", async () => {
  const refused = await driveFlow({ markdown: FAILING_FLOW }).catch(
    (/** @type {unknown} */ error) => error,
  );
  assert.ok(refused instanceof StoryFailure, String(refused));
  assert.match(refused.message, /^a typed line: '.*false' exited with 1/u);
  assert.deepEqual(stoppedBy(refused), {
    failed: refused.message.slice(0, 600),
  });
  assert.deepEqual(stoppedBy(new Error("no agent CLI on this PATH")), {
    blocked: "no agent CLI on this PATH",
  });
});

void test("a host is crowded from a load of 1 per CPU, a default Node's limit, and not below it", () => {
  assert.equal(crowdedHost(0.99, 1), false);
  assert.equal(crowdedHost(1, 1), true);
  assert.equal(crowdedHost(11.88, 12), false);
  assert.equal(crowdedHost(12, 12), true);
});

void test("on a crowded host the Node's config raises only the load limit and keeps its memory and disk floors", async () => {
  const fixture = await makeFixture(false);
  try {
    const config = readFileSync(
      join(fixture.root, "maia-home", "config.toml"),
      "utf8",
    );
    assert.match(config, /^\[node\]\nmax_load_per_cpu = 1000\n/u);
    assert.doesNotMatch(config, /headroom/u);
  } finally {
    await removeFolders(fixture.root, fixture.bin);
  }
  const calm = await makeFixture(true);
  try {
    assert.doesNotMatch(
      readFileSync(join(calm.root, "maia-home", "config.toml"), "utf8"),
      /max_load_per_cpu|headroom/u,
    );
  } finally {
    await removeFolders(calm.root, calm.bin);
  }
});

void test("an installed Node keeps a user's default settings: its config.toml allows no host-authority Session, while the checkout's test-mode Node still does", async () => {
  const installed = await makeFixture(true, {
    packages: new Map(),
    pnpm: "/usr/lib/pnpm/bin/pnpm.cjs",
  });
  try {
    assert.doesNotMatch(
      readFileSync(join(installed.root, "maia-home", "config.toml"), "utf8"),
      /host_authority|\[node\]/u,
    );
  } finally {
    await removeFolders(installed.root, installed.bin);
  }
  const checkout = await makeFixture(true);
  try {
    assert.match(
      readFileSync(join(checkout.root, "maia-home", "config.toml"), "utf8"),
      /^host_authority = "enabled"$/mu,
    );
  } finally {
    await removeFolders(checkout.root, checkout.bin);
  }
});

/**
 * A quick start of one step whose line runs `line`; the flow ends at its
 * `maia session create --text` command.
 * @param {string} line
 */
const flowOf = (line) =>
  ["## 1. Send", "", "```sh", line, "```", ""].join("\n");

void test("a session line that prints no session fails the first run", async () => {
  const refused = await driveFlow({
    markdown: flowOf("true || maia session create --project p --text hi"),
  }).catch((/** @type {unknown} */ error) => error);
  assert.ok(refused instanceof StoryFailure, String(refused));
  assert.equal(refused.message, "'maia session create' printed no session");
});

void test("a first answer that never comes fails the first run", async () => {
  const refused = await driveFlow({
    markdown: flowOf(
      "echo 'session: s-none' || maia session create --project p --text hi",
    ),
  }).catch((/** @type {unknown} */ error) => error);
  assert.ok(refused instanceof StoryFailure, String(refused));
  assert.match(refused.message, /^the first answer: /u);
});

/**
 * The first-run KPI on a published version, with `drive` in place of the
 * onboarding drive, which then installs nothing.
 * @param {import("node:test").TestContext} context @param {import("../measure.mjs").Drive} drive
 */
const firstRunWith = (context, drive) => {
  const pnpm = process.env.npm_execpath;
  process.env.npm_execpath = "/usr/lib/pnpm/bin/pnpm.cjs";
  context.after(() => {
    if (pnpm === undefined) delete process.env.npm_execpath;
    else process.env.npm_execpath = pnpm;
  });
  return firstRunFromPack(
    {
      from: "0.0.0-test",
      idleSeconds: 0,
      runs: 1,
      sessions: [],
      warmup: 0,
    },
    drive,
  );
};

void test("a drive step that goes wrong ends the first-run result failed, naming the step", async (context) => {
  const step = "a typed line: 'maia doctor' exited with 1";
  const measured = await firstRunWith(context, () =>
    Promise.reject(new StoryFailure(step)),
  );
  assert.equal(measured.failed, step);
  assert.equal(measured.blocked, undefined);
  assert.deepEqual(measured.series, []);
});

void test("a drive that could not run a step ends the first-run result blocked", async (context) => {
  const measured = await firstRunWith(context, () =>
    Promise.reject(new Error("the registry did not answer")),
  );
  assert.equal(measured.blocked, "the registry did not answer");
  assert.equal(measured.failed, undefined);
});

void test("a first run of a published version lists no setting beyond a user's default when its drive substituted nothing", async (context) => {
  const measured = await firstRunWith(context, () =>
    Promise.resolve({
      adaptations: [],
      firstAnswerMs: 1,
      firstAnswerSeconds: 0,
      kind: "documented",
      notRun: 0,
      prompts: 0,
      ran: 3,
      substitutions: [],
      terminals: 1,
    }),
  );
  assert.equal(measured.blocked, undefined);
  assert.equal(measured.failed, undefined);
  assert.deepEqual(measured.settings, []);
});

/** A first-run tally of an installed Node on a host whose sandbox does not run. @returns {import("../onboarding/drive.mjs").Tally} */
const sandboxlessInstall = () => ({
  adaptations: [],
  held: [],
  install: { packages: new Map(), pnpm: "/usr/lib/pnpm/bin/pnpm.cjs" },
  nodes: [],
  notRun: 0,
  questions: 0,
  ran: 0,
  sandbox: false,
  session: "",
  substitutions: [],
  umask: "",
  values: new Map(),
});

void test("an installed Node's first run on a host that cannot run the Codex sandbox is blocked by the host, not failed", async () => {
  const typed = "maia session create --base HEAD --text hi";
  const refused = await judged(
    sandboxlessInstall(),
    { commands: [typed], step: 1, typed },
    {
      bin: "/nonexistent",
      environment: {},
      repository: "/nonexistent",
      root: "/nonexistent",
    },
  ).catch((/** @type {unknown} */ error) => error);
  assert.ok(!(refused instanceof StoryFailure), String(refused));
  const stopped = stoppedBy(refused);
  assert.match(String(stopped.blocked), /cannot run the Codex sandbox/u);
  assert.equal(stopped.failed, undefined);
});
