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
import test from "node:test";

import { runCommand } from "../../lib/process.mjs";
import { REPOSITORY_ROOT, StoryFailure } from "../onboarding/drive.mjs";
import {
  decodeKpiResult,
  environmentOf,
  KPI_SCHEMA,
} from "../runs/kpi-result.mjs";

import {
  connectEnvironment,
  detectedOf,
  HARNESSES,
  requireControl,
  seriesOfTimes,
  setupStepsOf,
  SIGNED_OUT,
  signedOutSource,
  summarize,
  verdictOf,
} from "./provider-connect.mjs";

/** @typedef {import("../runs/kpi-result.mjs").Harness} Harness */

const [CLAUDE, CODEX] = HARNESSES;
const PI = HARNESSES.find(({ harness }) => harness === "pi");

/** @param {number | null} code @param {unknown} body */
const ran = (code, body) => ({ body, code, ms: 1 });

/** @param {Partial<Harness>} [extra] @returns {Harness} */
const row = (extra = {}) => ({
  connected: true,
  detected: true,
  harness: "pi",
  personSteps: [],
  standIn: false,
  verified: "needs-sign-in",
  ...extra,
});

void test("the story covers every executor the protocol registers", () => {
  const source = readFileSync(
    join(REPOSITORY_ROOT, "packages/protocol/src/executor/policy.ts"),
    "utf8",
  );
  const block = /EXECUTOR_IDS = \{([^}]*)\}/u.exec(source)?.[1] ?? "";
  const ids = [...block.matchAll(/:\s*"([^"]+)"/gu)].map(([, id]) => id);
  assert.ok(ids.length > 0, "no executor ids read from the protocol");
  assert.deepEqual(
    HARNESSES.map(({ harness }) => harness).toSorted(),
    ids.toSorted(),
  );
});

void test("a clean machine keeps every folder under its root and takes no Maia, bus or key variable", () => {
  const environment = connectEnvironment("/r", "/b", {
    ["ANTHROPIC_API_KEY"]: "fake-key-part",
    ["DBUS_SESSION_BUS_ADDRESS"]: "unix:path=/run/bus",
    ["HOME"]: "/home/person",
    ["LANG"]: "en_US.UTF-8",
    ["MAIA_HOME"]: "/home/person/.maia",
    ["PATH"]: "/usr/bin",
    ["USER"]: "person",
    ["XDG_RUNTIME_DIR"]: "/run/user/1",
  });
  assert.equal(environment.HOME, "/r/home");
  assert.equal(environment.MAIA_HOME, "/r/maia-home");
  assert.equal(environment.XDG_RUNTIME_DIR, "/r/run");
  assert.equal(environment.TMPDIR, "/r");
  assert.equal(environment.LANG, "en_US.UTF-8");
  assert.equal(environment.USER, "person");
  assert.ok(environment.PATH?.startsWith("/b:"));
  assert.ok(environment.PATH?.endsWith(":/usr/bin:/r/signed-out"));
  assert.equal(environment.ANTHROPIC_API_KEY, undefined);
  assert.equal(environment.DBUS_SESSION_BUS_ADDRESS, undefined);
  assert.ok(
    Object.values(environment).every(
      (value) => !String(value).includes("/home/person"),
    ),
  );
});

void test("a clean machine's PATH has no empty folder, which would make the Node search none", () => {
  [
    {},
    { ["PATH"]: "" },
    { ["PATH"]: "/usr/bin:" },
    { ["PATH"]: ":/usr/bin" },
  ].forEach((caller) => {
    const folders = String(connectEnvironment("/r", "/b", caller).PATH).split(
      ":",
    );
    assert.ok(!folders.includes(""), JSON.stringify(caller));
    assert.equal(folders.at(-1), "/r/signed-out");
  });
});

/**
 * What a stand-in CLI at `program` answers `command`, with `home` as its
 * HOME or no HOME at all: its exit status, what it wrote on `stream` and
 * on the other stream.
 * @param {string} program @param {"stderr" | "stdout"} stream
 * @param {Readonly<{ command: string; home?: string }>} call
 */
const standInSaid = (program, stream, { command, home }) => {
  const { status, stderr, stdout } = runCommand({
    arguments: command.split(" "),
    command: program,
    cwd: dirname(program),
    environment: { ["HOME"]: home },
    timeoutMilliseconds: 10_000,
  });
  return {
    other: stream === "stdout" ? stderr : stdout,
    status,
    text: stream === "stdout" ? stdout : stderr,
  };
};

/**
 * One stand-in written under `root`: signed out with no HOME or an empty
 * one, signed in once its sign-in file lies under HOME.
 * @param {string} root @param {import("./provider-connect.mjs").SignedOut} cli
 */
const standInAnswers = (root, { name, ...cli }) => {
  const program = join(root, name);
  writeFileSync(program, signedOutSource(cli), { mode: 0o700 });
  const home = join(root, `${name}-home`);
  mkdirSync(home);
  /** @param {Readonly<{ command?: string; home?: string }>} call */
  const said = ({ command = cli.probe, ...rest }) =>
    standInSaid(program, cli.stream, { command, ...rest });
  assert.equal(said({ command: "--version", home }).status, 0);
  const signedOut = { other: "", status: 1, text: `${cli.signedOut}\n` };
  assert.deepEqual(said({ home }), signedOut, name);
  assert.deepEqual(said({}), signedOut, name);
  mkdirSync(dirname(join(home, cli.credential)), { recursive: true });
  writeFileSync(join(home, cli.credential), "{}");
  assert.deepEqual(
    said({ home }),
    { other: "", status: 0, text: `${cli.signedIn}\n` },
    name,
  );
  assert.equal(said({ command: "exec", home }).status, 2);
};

void test("the stand-in CLIs answer the sign-in probe on the real CLI's stream, signed in only with a sign-in file under HOME", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-signed-out-"));
  try {
    SIGNED_OUT.forEach((cli) => {
      standInAnswers(root, cli);
    });
    const [claude, codex] = SIGNED_OUT;
    assert.equal(codex?.stream, "stderr");
    assert.deepEqual(JSON.parse(String(claude?.signedOut)), {
      apiProvider: "firstParty",
      authMethod: "none",
      loggedIn: false,
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

const DETECT = {
  ok: true,
  result: {
    command: "connection.detect",
    result: {
      executors: [
        { binary: { found: true }, executor: "claude-code" },
        { binary: { found: false }, executor: "codex-cli" },
      ],
    },
  },
};

void test("a CLI setup handles is detected by its binary", () => {
  assert.ok(CLAUDE !== undefined && CODEX !== undefined);
  assert.equal(detectedOf(CLAUDE, { detect: DETECT }), true);
  assert.equal(detectedOf(CODEX, { detect: DETECT }), false);
});

/**
 * Whether `harness` counts as detected when the Node refuses its plan with
 * `code` and `message`.
 * @param {string} harness @param {string} code @param {string} message
 */
const refused = (harness, code, message) => {
  const spec = HARNESSES.find((item) => item.harness === harness);
  assert.ok(spec !== undefined);
  return detectedOf(spec, {
    detect: DETECT,
    plan: ran(70, { error: { code, message }, ok: false }),
  });
};

void test("another harness is detected by a plan that succeeds, and by none when it has no plan", () => {
  assert.ok(PI !== undefined);
  assert.equal(detectedOf(PI, { detect: DETECT }), false);
  assert.equal(
    detectedOf(PI, { detect: DETECT, plan: ran(0, { ok: true, result: {} }) }),
    true,
  );
});

void test("a Pi RPC plan the Node refuses for a missing executable is not detected", () => {
  assert.equal(
    refused(
      "pi",
      "resource_not_found",
      "No executable pi was found on the Node's PATH for the pi integration.",
    ),
    false,
  );
  assert.equal(
    refused(
      "maia-agent",
      "resource_not_found",
      "No executable maia was found on the Node's PATH for the maia-agent integration.",
    ),
    false,
  );
});

void test("a closed-catalog plan the Node refuses for a missing executable is not detected", () => {
  assert.equal(
    refused(
      "grok-cli",
      "resource_not_found",
      "The closed-catalog Grok CLI integration target is unavailable.",
    ),
    false,
  );
  assert.equal(
    refused(
      "antigravity",
      "resource_not_found",
      "The closed-catalog Antigravity integration target is unavailable.",
    ),
    false,
  );
});

void test("a platform that approves no executable detects none, and a found executable the Node refuses is detected", () => {
  assert.equal(
    refused(
      "grok-cli",
      "command_not_implemented",
      "Grok CLI integration authorization is unsupported on this platform.",
    ),
    false,
  );
  assert.equal(
    refused(
      "antigravity",
      "configuration_invalid",
      "The Antigravity executable at $HOME/.local/bin/agy is a script or forwarding shim.",
    ),
    true,
  );
  assert.ok(PI !== undefined);
  assert.equal(
    detectedOf(PI, {
      detect: DETECT,
      plan: ran(1, { text: "a crash with no JSON" }),
    }),
    false,
  );
});

/** A smoke whose start failed with `detail`. @param {string} detail */
const start = (detail) => [{ code: "smoke.start", detail, ok: false }];

/** The verdict of a smoke whose start failed with `detail`. @param {string} detail */
const startVerdict = (detail) => verdictOf(start(detail)).verified;

void test("a smoke whose checks all pass is verified, and one with no checks is not", () => {
  assert.deepEqual(
    verdictOf([
      { code: "smoke.reply", ok: true },
      { code: "smoke.archive", ok: true },
    ]),
    { verified: "yes" },
  );
  assert.deepEqual(verdictOf([]), {
    reason: "the smoke gave no checks",
    verified: "no",
  });
});

void test("a smoke that needs an account or a provider key waits on a sign-in", () => {
  assert.equal(
    startVerdict(
      "No claude-code account is granted to Project project_1, its Workspace or its pool.",
    ),
    "needs-sign-in",
  );
  assert.equal(
    startVerdict(
      "The pi executor has no vendor account to pick: name a gateway account that serves it with '--connection'.",
    ),
    "needs-sign-in",
  );
  assert.equal(
    startVerdict(
      "Every codex-cli account is disabled or signed out: sign one in with 'maia login codex --name <name>'.",
    ),
    "needs-sign-in",
  );
});

void test("an account that is full or a gateway failure is a plain no, not a sign-in", () => {
  assert.equal(
    startVerdict("The codex-cli account reached its Session capacity."),
    "no",
  );
  assert.equal(
    startVerdict("The gateway account answered 502 Bad Gateway."),
    "no",
  );
});

void test("a harness this platform refuses is unsupported, one every platform refuses is refused, and any other failure is a plain no", () => {
  assert.equal(
    startVerdict(
      "The antigravity executor cannot enforce an OS-level read-only workspace on linux, so it runs no Session.",
    ),
    "unsupported",
  );
  assert.equal(
    startVerdict(
      "The grok-cli executor cannot keep a reading Session read-only, so it runs no Session.",
    ),
    "refused",
  );
  const sandbox = verdictOf(
    start(
      "Codex Sessions on this Linux Node cannot start their sandbox: the Node's runtime folder lies inside /tmp.",
    ),
  );
  assert.equal(sandbox.verified, "no");
  assert.match(String(sandbox.reason), /sandbox/u);
});

void test("setup's person steps are its own words, with the command it names", () => {
  const plan = {
    steps: [
      {
        command: "claude auth login",
        executor: "claude-code",
        state: "skipped",
        text: "signed out; sign in with the CLI itself first",
      },
      { executor: "codex-cli", state: "change", text: "create account" },
      { state: "skipped", text: "no account would reach it" },
    ],
  };
  assert.deepEqual(setupStepsOf(plan, "claude-code"), [
    "signed out; sign in with the CLI itself first; run 'claude auth login'",
  ]);
  assert.deepEqual(setupStepsOf(plan, "codex-cli"), []);
  assert.deepEqual(setupStepsOf({}, "codex-cli"), []);
});

void test("the summary keeps the last run's rows and names a harness whose outcome changed", () => {
  const steady = summarize([[row()], [row()]]);
  assert.deepEqual(steady.notes, []);
  assert.equal(steady.harnesses.length, 1);
  const changed = summarize([
    [row(), row({ harness: "codex-cli", standIn: true, verified: "yes" })],
    [
      row({ verified: "no" }),
      row({ harness: "codex-cli", standIn: true, verified: "yes" }),
    ],
  ]);
  assert.equal(changed.notes.length, 1);
  assert.match(
    changed.notes[0] ?? "",
    /^pi changed between runs: run 1 .*verified needs-sign-in; run 2 .*verified no$/u,
  );
  assert.equal(changed.harnesses[0]?.verified, "no");
  assert.deepEqual(summarize([]), { harnesses: [], notes: [] });
});

void test("a stand-in control that does not verify, or gives no row, blocks the run", () => {
  const control = { harness: "codex-cli", standIn: true };
  assert.doesNotThrow(() => {
    requireControl([row({ ...control, verified: "yes" })]);
  });
  const blocking = { message: /^the stand-in control did not verify: /u };
  assert.throws(
    () => {
      requireControl([
        row({ ...control, reason: "the Node refused", verified: "no" }),
      ]);
    },
    { message: /the Node refused$/u },
  );
  assert.throws(() => {
    requireControl([]);
  }, blocking);
});

void test("a stand-in control Maia did not detect and connect does not count, and on an installed Node it fails the story", () => {
  /** @type {Partial<Harness>} */
  const control = { harness: "codex-cli", standIn: true, verified: "yes" };
  /** @type {ReadonlyArray<Partial<Harness>>} */
  const missingSteps = [{ detected: false }, { connected: false }];
  missingSteps.forEach((missing) => {
    assert.throws(
      () => {
        requireControl([row({ ...control, ...missing })]);
      },
      (/** @type {unknown} */ error) =>
        error instanceof Error && !(error instanceof StoryFailure),
    );
  });
  assert.throws(
    () => {
      requireControl([row({ ...control, verified: "no" })], true);
    },
    (/** @type {unknown} */ error) => error instanceof StoryFailure,
  );
  assert.doesNotThrow(() => {
    requireControl([row(control)], true);
  });
});

void test("each phase gets one series over the runs that reached it", () => {
  const series = seriesOfTimes([
    new Map([
      ["detect", 30],
      ["verify-pi", 5],
    ]),
    new Map([["detect", 10]]),
  ]);
  assert.deepEqual(
    series.map(({ name, samples }) => [name, samples]),
    [
      ["detect", [30, 10]],
      ["verify-pi", [5]],
    ],
  );
});

const BASE = {
  budgets: [],
  busyHost: false,
  command: "node scripts/benchmarks/measure.mjs provider-connect --runs 1",
  commit: "0123456789abcdef0123456789abcdef01234567",
  environment: environmentOf([1]),
  executor: "the agent CLIs on this PATH",
  kpi: "provider-connect",
  measuredAt: "2026-12-15T02:30:12.345Z",
  notes: [],
  runs: 1,
  schema: KPI_SCHEMA,
  series: [],
  story: "provider-connect",
  warmup: 0,
};

void test("a result carries its harness rows", () => {
  const decoded = decodeKpiResult({ ...BASE, harnesses: [row()] });
  assert.equal(decoded.harnesses?.[0]?.verified, "needs-sign-in");
});

void test("a harness row with an unknown verdict or field fails naming the KPI", () => {
  const naming = { message: /^provider-connect: /u };
  assert.throws(
    () =>
      decodeKpiResult({
        ...BASE,
        harnesses: [{ ...row(), verified: "maybe" }],
      }),
    naming,
  );
  assert.throws(
    () =>
      decodeKpiResult({ ...BASE, harnesses: [{ ...row(), token: "fake" }] }),
    naming,
  );
});
