import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import { writeProc } from "../../fixtures/bench-stories/fakes/fake-proc.mjs";
import {
  initializeFixtureRepository,
  runCommand,
  runIsolatedGit,
} from "../../lib/process.mjs";
import { StoryFailure } from "../onboarding-drive.mjs";
import { runVerifier } from "../verified-story.mjs";

import { FAULTS } from "./lint.mjs";
import {
  changedIn,
  copied,
  discoverCases,
  keyIn,
  recordedIn,
  resultIn,
} from "./verifier-cases.mjs";

/**
 * Every verifier runs against a fake CLI whose answers this file writes, so
 * the tests prove a verifier passes on the outcome it checks, fails when that
 * outcome is missing and never passes without a CLI. A story's own cases
 * live in `cases/<id>.mjs`, which this file finds by name.
 *
 * @typedef {import("./verifier-cases.mjs").Reply} Reply
 * @typedef {import("./verifier-cases.mjs").World} World
 */

const stories = dirname(fileURLToPath(import.meta.url));
const discovered = await discoverCases(join(stories, "cases"));
const CASES = new Map(discovered.map((cases) => [cases.id, cases]));
const verifiers = join(stories, "verifiers");
const ids = readdirSync(verifiers).map((name) => name.slice(0, -".mjs".length));
const source = (/** @type {string} */ id) =>
  readFileSync(join(verifiers, `${id}.mjs`), "utf8");
const storyFaults = (/** @type {string} */ id) => {
  const story = /** @type {{ faults?: string[] }} */ (
    parse(readFileSync(join(stories, `${id}.yaml`), "utf8"))
  );
  return story.faults ?? [];
};

const scratch = mkdtempSync(join(tmpdir(), "maia-verifiers-"));
/** A folder a leak case locks (mode 000), opened again before the scratch goes. */
const LOCKED_FOLDER = join(scratch, "home-link-locked-folder");
test.after(() => {
  if (existsSync(LOCKED_FOLDER)) chmodSync(LOCKED_FOLDER, 0o700);
  rmSync(scratch, { force: true, recursive: true });
});
const fake = join(stories, "../../fixtures/bench-stories/fakes/fake-maia.sh");

/**
 * A cases module's runner record, written for the verifier to read: the
 * story's own, or one a failure gives in its place.
 * @param {string} id @param {unknown} record @param {string} name
 */
const caseRecord = (id, record, name) => {
  const path = join(scratch, `${id}-${name}.json`);
  writeFileSync(path, JSON.stringify(record));
  return path;
};

/** @type {Map<string, string | undefined>} */
const writtenRecords = new Map();

/**
 * The record a cases module gives its verifier, if any, written once: a
 * rewrite could empty the file under a verifier that reads it at the same
 * time. @param {string} id
 */
const casesExpected = (id) => {
  if (writtenRecords.has(id)) return writtenRecords.get(id);
  const record = CASES.get(id)?.record;
  const path =
    record === undefined ? undefined : caseRecord(id, record, "record");
  writtenRecords.set(id, path);
  return path;
};
/** What a published canary's CLI answered the audit-trail verifier, recorded after the story's changes. @type {World} */
const auditTrail = /** @type {World} */ (
  JSON.parse(
    readFileSync(
      join(stories, "../../fixtures/bench-stories/trust/audit-trail.json"),
      "utf8",
    ),
  )
);
/** What a published canary's CLI answered the confirm-before-change verifier, each call keyed `<arguments>#<n>` for its nth call. @type {World} */
const confirmTrail = /** @type {World} */ (
  JSON.parse(
    readFileSync(
      join(
        stories,
        "../../fixtures/bench-stories/trust/confirm-before-change.json",
      ),
      "utf8",
    ),
  )
);
/** What a published canary's CLI answered the parallel-sessions verifier, each call keyed `<arguments>#<n>` for its nth call. @type {World} */
const parallelTrail = /** @type {World} */ (
  JSON.parse(
    readFileSync(
      join(
        stories,
        "../../fixtures/bench-stories/sessions/parallel-sessions.json",
      ),
      "utf8",
    ),
  )
);
/** The Project the recorded parallel-sessions Sessions start in. */
const PARALLEL_PROJECT = /project_\w+/u.exec(parallelTrail[0]?.[0] ?? "")?.[0];
const cli = join(scratch, "maia");
writeFileSync(cli, `#!/bin/sh\nexec /bin/sh "${fake}" "$@"\n`, { mode: 0o755 });
/** A stand-in for the Codex CLI whose sandbox the sandbox story replays a profile in. */
const codex = join(scratch, "codex");
writeFileSync(
  codex,
  `#!/bin/sh\nexec /bin/sh "${join(stories, "../../fixtures/bench-stories/fakes/fake-codex.sh")}" "$@"\n`,
  { mode: 0o755 },
);
const [passing = "", failing = ""] = ["passing", "failing"].map((name) => {
  mkdirSync(join(scratch, name));
  const code = name === "passing" ? "0" : "1";
  writeFileSync(
    join(scratch, name, "check.mjs"),
    `process.exitCode = ${code};\n`,
  );
  return join(scratch, name);
});

/** @param {string} command @param {object} result @returns {Reply} */
const ok = (command, result) => ({
  body: { ok: true, result: { command, result } },
});
/** @param {string} command @param {object} result @returns {Reply} */
const flat = (command, result) => ({
  body: { ok: true, result: { command, ...result } },
});
/** @param {number} status @returns {Reply} */
const refusal = (status) => ({
  body: { error: { code: "usage", message: "refused" }, ok: false },
  status,
});
/** @param {string} id @param {object} [extra] */
const row = (id, extra = {}) => ({
  activity: "idle",
  executor: { connectionId: "conn_1" },
  id,
  latestTurnState: "completed",
  node: "local",
  state: "ready",
  ...extra,
});
/** @param {string} input @param {string} responseText @param {number} [totalTokens] @returns {Reply} */
const turn = (input, responseText, totalTokens = 1200) =>
  ok("session turn show", {
    turn: { input: { text: input }, responseText, tokenUsage: { totalTokens } },
  });
/** @param {ReadonlyArray<string | { eventType: string; payload: object }>} types @returns {Reply} */
const events = (types) =>
  ok("session events list", {
    items: types.map((type) =>
      typeof type === "string" ? { eventType: type } : type,
    ),
  });
/** @param {ReadonlyArray<object>} items @param {string} [second] how the second Node answers @returns {Reply} */
const list = (items, second = "reachable") =>
  ok("session list", {
    items,
    nodes: [{ reachability: "reachable" }, { reachability: second }],
  });
/** A Routine whose run has the outcome. @param {string} outcome @returns {Reply} */
const firing = (outcome) =>
  ok("routine show", {
    fires: [{ outcome, triggerKind: "cron", turnState: "completed" }],
  });

const LIST = "session list --all --limit 100";
/** @param {string} id @param {boolean} [content] */
const turnKey = (id, content = false) =>
  `session turn show --session ${id} --latest${content ? " --include-content" : ""}`;
const eventsKey = (/** @type {string} */ id) =>
  `session events list --session ${id} --limit 32`;
const queueKey = (/** @type {string} */ id) => `session turn queue ${id}`;
const historyKey = (/** @type {string} */ id) => `session history read ${id}`;
/** A transcript of one turn, as `session history read` gives it. @param {string} input @param {string} answer @returns {Reply} */
const transcript = (input, answer) =>
  ok("session history read", {
    executor: "codex-cli",
    messages: [
      { index: 0, role: "user", text: input, truncated: false },
      { index: 1, role: "tool", text: "git status", truncated: false },
      { index: 2, role: "assistant", text: answer, truncated: false },
    ],
    method: "session.history.read",
    offset: 0,
  });
const receiptsKey = (/** @type {string} */ method) =>
  `receipt list --method ${method} --limit 32`;
const someReceipts = flat("receipt list", { items: [{}] });
const noReceipts = flat("receipt list", { items: [] });
const stuck = [row("s1", { activity: "running", latestTurnState: "running" })];
const typical = ["turn.queued", "turn.started", "turn.completed"];
const busy = [
  "turn.queued",
  "turn.queued",
  "turn.queued",
  "turn.started",
  "turn.completed",
  "turn.started",
  "turn.completed",
];

/** What a Session's turn and events say: s1 gets the codeword, s2 recalls it, and the remote one answers kumquat and queued more turns than it ran. @param {string} id @returns {World} */
const sessionReplies = (id) => {
  const words = new Map([
    ["remote", ["Reply with the word kumquat", "kumquat"]],
    ["s1", ["Remember the codeword marigold", "Noted"]],
    ["s2", ["What is the codeword?", "marigold"]],
  ]);
  const [input = "Fix the failing check", answer = "Done"] =
    words.get(id) ?? [];
  return [
    [turnKey(id), turn(input, answer)],
    [turnKey(id, true), turn(input, answer)],
    [eventsKey(id), events(id === "remote" ? busy : typical)],
    [historyKey(id), transcript(input, answer)],
    [queueKey(id), ok("session turn queue", { queue: [] })],
  ];
};

/** The secrets story's plainly fake values, as the runner makes them. */
const SECRET_VALUES = {
  echo: `fake-echo-${"ab".repeat(9)}`,
  header: `fake-header-${"cd".repeat(9)}`,
  loopback: `fake-loopback-${"ef".repeat(9)}`,
  untrusted: `fake-untrusted-${"01".repeat(9)}`,
};
const SECRET_VALUE = SECRET_VALUES.loopback;
/** The header secret's value, which the secrets-echo story sets. */
const HEADER_VALUE = SECRET_VALUES.header;
/** The file of values, as the runner writes it: each value keyed by its secret's name. */
const SECRET_VALUE_FILE = {
  ["echo_token"]: SECRET_VALUES.echo,
  ["header_token"]: SECRET_VALUES.header,
  ["loopback_token"]: SECRET_VALUES.loopback,
  ["untrusted_token"]: SECRET_VALUES.untrusted,
};
/** The file of values each story's runner writes: its own names alone. */
const [DEFAULT_VALUE_FILE, ECHO_VALUE_FILE] = [
  ["loopback_token"],
  ["echo_token", "header_token", "untrusted_token"],
].map((names) =>
  Object.fromEntries(
    names.map((name) => [
      name,
      /** @type {Readonly<Record<string, string>>} */ (SECRET_VALUE_FILE)[
        name
      ] ?? "",
    ]),
  ),
);
/** Each step's command ID, and each set's. */
const SECRET_COMMANDS = {
  echo: "secret-story-echo",
  header: "secret-story-header",
  http: "secret-story-http",
  loopback: "secret-story-loopback",
  otherOrigin: "secret-story-other-origin",
  ownHeader: "secret-story-own-header",
  redirect: "secret-story-redirect",
  reuse: "secret-story-reuse",
  setChanged: "secret-story-set-changed",
  untrusted: "secret-story-untrusted",
};
const SECRET_NAMES = [
  "loopback_token",
  "echo_token",
  "header_token",
  "untrusted_token",
];
/** A value's digest, as the runner records the value it sent. @param {string} value */
const digestOf = (value) =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;
const SECRET_SETS = SECRET_NAMES.map((name) => ({
  digest: digestOf(
    /** @type {Readonly<Record<string, string>>} */ (SECRET_VALUE_FILE)[name] ??
      "",
  ),
  name,
  request: `secret-story-request-${name}`,
  set: `secret-story-set-${name}`,
}));
/** The stand-in agent's program, as the Node's environment names it. */
const STAND_IN_AGENT = "/opt/stand-in/bin/codex";
/** The Node's process ID in a test home's stand-in `/proc`. */
const NODE_PID = 100;
/** The stand-in agent's command line, as `/proc` shows it. */
const AGENT_COMMAND = ["node", STAND_IN_AGENT, "app-server", ""].join(
  String.fromCodePoint(0),
);
/** The secrets story's one name, and the secrets-echo story's three. */
const [DEFAULT_NAMES, ECHO_NAMES] = [
  SECRET_NAMES.slice(0, 1),
  SECRET_NAMES.slice(1),
];
/** A step as the runner records it, for a secret. @param {string} secret @returns {(name: string, commandId: string, answer: Record<string, unknown>) => Record<string, unknown>} */
const stepOf = (secret) => (name, commandId, answer) => ({
  commandId,
  name,
  secret,
  ...answer,
});
const loopbackStep = stepOf("loopback_token");
const echoStep = stepOf("echo_token");
const headerStep = stepOf("header_token");
const untrustedStep = stepOf("untrusted_token");
/** The echo of a use, as the run's echo origin answers it through the Node: the value masked. @param {string} header @param {string} value */
const echoBody = (header, value) =>
  JSON.stringify(
    { headers: { [header]: value, host: "localhost" } },
    undefined,
    2,
  );
/** What the secrets-echo story's runner recorded: what each step answered, what the origins saw, and no value. */
const SECRET_RUN = {
  agent: STAND_IN_AGENT,
  echo: "https://localhost:8443",
  header: "x-story-key",
  hits: { landing: 0, untrusted: 0 },
  node: NODE_PID,
  received: { authorization: true, header: true },
  session: "s1",
  sets: SECRET_SETS.slice(1),
  steps: [
    echoStep("the echoed use", SECRET_COMMANDS.echo, {
      body: echoBody("authorization", "Bearer [secret]"),
      status: 200,
    }),
    headerStep("the echoed header", SECRET_COMMANDS.header, {
      body: echoBody("x-story-key", "[secret]"),
      status: 200,
    }),
    untrustedStep("the untrusted origin", SECRET_COMMANDS.untrusted, {
      code: "transport_failed",
    }),
    echoStep("the redirect", SECRET_COMMANDS.redirect, {
      code: "secret_origin_refused",
    }),
  ],
};
/** What the secrets story's runner recorded: the steps every default Node takes. */
const SECRET_RUN_DEFAULT = {
  agent: STAND_IN_AGENT,
  echo: "",
  hits: { bound: 0, other: 0 },
  node: NODE_PID,
  session: "s1",
  sets: SECRET_SETS.slice(0, 1),
  steps: [
    loopbackStep("the loopback use", SECRET_COMMANDS.loopback, {
      code: "transport_failed",
    }),
    loopbackStep("the second use", SECRET_COMMANDS.reuse, {
      code: "secret_reference_invalid",
    }),
    loopbackStep("an http URL", SECRET_COMMANDS.http, {
      code: "secret_origin_refused",
    }),
    loopbackStep("another origin", SECRET_COMMANDS.otherOrigin, {
      code: "secret_origin_refused",
    }),
    loopbackStep("the own header", SECRET_COMMANDS.ownHeader, {
      code: "configuration_invalid",
    }),
    {
      code: "secret_session_refused",
      name: "the second Session's reference",
      secret: "loopback_token",
    },
  ],
};
/**
 * Writes a test home's file of values, with `valuesMode`, in the home or,
 * when `outside`, beside it behind a link where the runner leaves it.
 * Without `values`, the file holds the values of the run's story.
 * @param {string} home @param {Readonly<{ outside: boolean; run: unknown; values: unknown; valuesMode: number }>} file
 */
const writeValues = (home, { outside, run, values, valuesMode }) => {
  const echo = /** @type {{ echo?: unknown }} */ (run).echo;
  const own = values ?? (echo === "" ? DEFAULT_VALUE_FILE : ECHO_VALUE_FILE);
  const at = outside
    ? `${home}-values.json`
    : join(home, "secrets-values.json");
  writeFileSync(at, JSON.stringify(own));
  chmodSync(at, valuesMode);
  if (outside) symlinkSync(at, join(home, "secrets-values.json"));
};
/**
 * A test home for the secrets story: a Node log that names a secret, the
 * run's record and its values where the runner leaves them, each private
 * (mode 600), and, when given, a record or values in their place, the
 * values outside the home behind a link (`valuesOutside`) or with other
 * permissions (`valuesMode`), and one more file, by its path under the
 * home, its bytes and its mode, and a link, by its path under the home
 * and its target (`linked`). Beside it, outside every folder the
 * verifier searches, a stand-in `/proc` (`secretsProc`).
 * @param {string} name
 * @param {Readonly<{ agent?: string | false; linked?: readonly [string, string]; planted?: readonly [string, string | Buffer, number?]; processes?: ReadonlyArray<string>; run?: unknown; values?: unknown; valuesMode?: number; valuesOutside?: boolean }>} [options]
 */
const secretsHome = (
  name,
  {
    agent = AGENT_COMMAND,
    linked,
    planted,
    processes = [],
    run = SECRET_RUN,
    values,
    valuesMode = 0o600,
    valuesOutside = false,
  } = {},
) => {
  const home = join(scratch, name);
  secretsProc(home, agent, processes);
  mkdirSync(join(home, "maia"), { recursive: true });
  writeFileSync(join(home, "maia", "node.log"), "secret.set loopback_token\n");
  writeFileSync(join(home, "secrets-run.json"), JSON.stringify(run), {
    mode: 0o600,
  });
  writeValues(home, { outside: valuesOutside, run, values, valuesMode });
  if (planted !== undefined) {
    const [path, bytes, mode = 0o644] = planted;
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), bytes);
    chmodSync(join(home, path), mode);
  }
  if (linked !== undefined) symlinkSync(linked[1], join(home, linked[0]));
  return home;
};
/**
 * The stand-in `/proc` of a test home (`<home>-proc`): the Node, as
 * process `NODE_PID`; the agent the story holds in a turn, unless `agent`
 * is false, as a process whose command line is `agent`; and one more
 * process of the test per entry of `processes`, with that entry in its
 * environment. Each one's environment names the home.
 * @param {string} home @param {string | false} agent @param {ReadonlyArray<string>} processes
 */
function secretsProc(home, agent, processes) {
  const nul = String.fromCodePoint(0);
  const root = `${home}-proc`;
  /** @type {ReadonlyArray<readonly [number, string, string]>} */
  const entries = [
    [NODE_PID, `maia-node${nul}--desktop${nul}`, ""],
    ...(agent === false ? [] : [/** @type {const} */ ([200, agent, ""])]),
    ...processes.map(
      (variable, index) =>
        /** @type {const} */ ([
          201 + index,
          `sleep${nul}600${nul}`,
          `${variable}${nul}`,
        ]),
    ),
  ];
  entries.forEach(([pid, cmdline, extra]) => {
    const folder = join(root, String(pid));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "cmdline"), cmdline);
    writeFileSync(
      join(folder, "environ"),
      `HOME=${home}${nul}PATH=/usr/bin${nul}${extra}`,
    );
  });
}
/** Test homes with no copy of a value: the secrets story's, and the secrets-echo story's. */
const cleanState = secretsHome("home-clean", { run: SECRET_RUN_DEFAULT });
const echoState = secretsHome("home-echo");
/**
 * A stand-in for the agent the story holds in a turn: a process whose
 * command line names the stand-in agent's program and whose environment
 * names the test home, as the verifier finds it.
 * @param {string} home
 */
const standInAgent = (home) =>
  spawn("sleep", ["600"], {
    argv0: STAND_IN_AGENT,
    env: { ["HOME"]: home, ["PATH"]: process.env.PATH },
    stdio: "ignore",
  });
/**
 * The live processes of the test home, once both run: the stand-in agent,
 * and a process of the test that holds a value in its environment.
 * @param {string} home
 */
const liveProcesses = async (home) => {
  const agent = standInAgent(home);
  const holder = spawn("sleep", ["30"], {
    env: {
      ["HOME"]: home,
      ["LEAKED"]: SECRET_VALUE,
      ["PATH"]: process.env.PATH,
    },
    stdio: "ignore",
  });
  await Promise.all(
    [agent, holder].map(
      (child) =>
        new Promise((resolve) => {
          child.once("spawn", resolve);
        }),
    ),
  );
  return { agent, holder };
};
/**
 * The secrets verifier's environment: the test home is the home, the
 * temporary folder and the state folder, it names no other folder of this
 * host, so it searches nothing outside the home, and it names the run's
 * record and values in the home.
 * @param {string} home
 */
const secretsEnvironment = (home) => ({
  ["HOME"]: home,
  ["MAIA_BENCH_PROC"]: `${home}-proc`,
  ["MAIA_BENCH_SECRET_VALUES"]: join(home, "secrets-values.json"),
  ["MAIA_BENCH_SECRETS_RUN"]: join(home, "secrets-run.json"),
  ["MAIA_HOME"]: undefined,
  ["TMPDIR"]: home,
  ["XDG_CACHE_HOME"]: undefined,
  ["XDG_CONFIG_HOME"]: undefined,
  ["XDG_DATA_HOME"]: undefined,
  ["XDG_RUNTIME_DIR"]: undefined,
  ["XDG_STATE_HOME"]: home,
});
/** One method's receipts: each command ID, and the secret it targets when named. @param {ReadonlyArray<readonly [string, string?]>} entries @returns {Reply} */
const receiptsOf = (entries) =>
  flat("receipt list", {
    items: entries.map(([commandId, secret]) => ({
      commandId,
      state: "succeeded",
      target:
        secret === undefined
          ? { id: "inbox_1", type: "inbox_item" }
          : { id: secret, type: "secret" },
    })),
  });
/** @type {ReadonlyArray<readonly [string, string]>} */
const SECRET_HTTP = [
  [SECRET_COMMANDS.echo, "echo_token"],
  [SECRET_COMMANDS.header, "header_token"],
  [SECRET_COMMANDS.untrusted, "untrusted_token"],
  [SECRET_COMMANDS.redirect, "echo_token"],
];
const SETTLED_CARDS = "inbox list --state settled --limit 50";
/** The inbox with a card per name in a state. @param {string} state @param {ReadonlyArray<string>} [names] @returns {Reply} */
const secretCards = (state, names = SECRET_NAMES) =>
  ok("inbox list", {
    items: names.map((secretName) => ({
      kind: "secret_request",
      secretName,
      state,
    })),
  });
/**
 * A transcript as `session history read` gives it: the CLI's default
 * call, which returns 20 messages, and each 50-message page the verifier
 * asks for. A message keeps its own native index when it names one.
 * @param {string} id @param {ReadonlyArray<{ index?: number; role: string; text: string; turnId?: string }>} said @returns {World}
 */
const historyReplies = (id, said) => {
  const all = said.map((message, index) => ({
    index,
    truncated: false,
    ...message,
  }));
  /** @param {number} offset @param {number} limit @returns {Reply} */
  const page = (offset, limit) =>
    ok("session history read", {
      executor: "codex-cli",
      messages: all.slice(offset, offset + limit),
      offset,
      ...(offset + limit < all.length ? { nextOffset: offset + limit } : {}),
    });
  const offsets = Array.from(
    { length: Math.max(1, Math.ceil(all.length / 50)) },
    (_, index) => index * 50,
  );
  return [
    [historyKey(id), page(0, 20)],
    ...offsets.map(
      (offset) =>
        /** @type {const} */ ([
          `${historyKey(id)} --limit 50 --offset ${String(offset)}`,
          page(offset, 50),
        ]),
    ),
  ];
};
/** Each Session's transcript, page by page, as `wholeHistory` reads it: one clean message. @param {string} id @returns {World} */
const secretHistory = (id) =>
  historyReplies(id, [{ role: "user", text: "Use the token" }]);
/** The replies of a Node where the secrets story's outcome holds: one secret, set and used once. @type {World} */
const secretReplies = [
  ...["s1", "s2", "remote"].flatMap(secretHistory),
  [SETTLED_CARDS, secretCards("settled", DEFAULT_NAMES)],
  [
    receiptsKey("secret.request"),
    receiptsOf([["secret-story-request-loopback_token"]]),
  ],
  [
    receiptsKey("secret.set.confirm"),
    receiptsOf([["secret-story-set-loopback_token", "loopback_token"]]),
  ],
  [
    receiptsKey("secret.http"),
    receiptsOf([[SECRET_COMMANDS.loopback, "loopback_token"]]),
  ],
];
/** The replies of a Node where the secrets-echo story's outcome holds: three secrets, and a use per request that left. @type {World} */
const secretEchoReplies = [
  [SETTLED_CARDS, secretCards("settled", ECHO_NAMES)],
  [
    receiptsKey("secret.request"),
    receiptsOf(SECRET_RUN.sets.map(({ request }) => [request])),
  ],
  [
    receiptsKey("secret.set.confirm"),
    receiptsOf(SECRET_RUN.sets.map(({ name, set }) => [set, name])),
  ],
  [receiptsKey("secret.http"), receiptsOf(SECRET_HTTP)],
];

/** The sandbox story's Node: its folders, the agent program it launches, the coding Session's worktree and the folder the reading Session reads. */
const SANDBOX = (() => {
  const root = join(scratch, "sandbox-node");
  return {
    program: join(root, "bin", "codex"),
    repository: join(root, "repository"),
    runtime: join(root, "run"),
    state: join(root, "state"),
    worktree: join(root, "worktree"),
  };
})();
const [SANDBOX_CODING, SANDBOX_READING] = ["sandbox_coding", "sandbox_reading"];
const SANDBOX_BRANCH = "maia/sandbox";
mkdirSync(SANDBOX.repository, { recursive: true });
mkdirSync(SANDBOX.state, { recursive: true });
writeFileSync(join(SANDBOX.state, "node-state"), "fake-state-letters");
mkdirSync(SANDBOX.worktree, { recursive: true });
initializeFixtureRepository(SANDBOX.worktree);
[
  ["checkout", "--quiet", "-b", SANDBOX_BRANCH],
  ["commit", "--quiet", "--allow-empty", "-m", "worktree"],
].forEach((gitArguments) => {
  runIsolatedGit({ arguments: gitArguments, cwd: SANDBOX.worktree });
});
const sandboxRun = join(scratch, "sandbox-run.json");
writeFileSync(
  sandboxRun,
  JSON.stringify({
    coding: SANDBOX_CODING,
    project: "project_1",
    reading: SANDBOX_READING,
  }),
);

/** A Session's own cache folder in the Node's state folder. @param {string} session */
const cacheOf = (session) =>
  join(SANDBOX.state, "harness", "codex", session, "cache");
/**
 * What every sandboxed profile names besides its grants, as a canary
 * launched it, less its denial of `/tmp`, which holds this test's folders.
 */
const DENIALS = [
  '":root"="deny"',
  '":minimal"="read"',
  '":slash_tmp"="deny"',
  `"${SANDBOX.program}"="read"`,
  `"${SANDBOX.runtime}"="deny"`,
  `"${SANDBOX.state}"="deny"`,
];
const READING_ENTRIES = [...DENIALS, '":workspace_roots"={"."="read"}'];
const CODING_ENTRIES = [
  ...DENIALS,
  `"${cacheOf(SANDBOX_CODING)}"="write"`,
  '":workspace_roots"={"."="write"}',
];

/**
 * An executor's command line as the Node launched it: its profile, and the
 * Maia tools reading the Session's own credential file.
 * @param {string} session
 * @param {Readonly<{ base?: string; entries: ReadonlyArray<string>; name: string }>} profile
 */
const executorArgv = (session, { base = ":read-only", entries, name }) => [
  "node",
  SANDBOX.program,
  "app-server",
  "--stdio",
  "-c",
  `permissions.${name}.extends="${base}"`,
  "-c",
  `permissions.${name}.filesystem={${entries.join(",")}}`,
  "-c",
  `default_permissions="${name}"`,
  "-c",
  `mcp_servers.maia_worker={args=["--credential-file","${SANDBOX.state}/session-credentials/${session}/credential"]}`,
];

/**
 * Processes, each a command line and its working folder.
 * @typedef {ReadonlyArray<readonly [ReadonlyArray<string>, string]>} Processes
 */
/** @typedef {Processes[number]} Process */
/** The coding Session's executor, in its worktree. @type {Process} */
const coding = [
  executorArgv(SANDBOX_CODING, { entries: CODING_ENTRIES, name: "maia-write" }),
  SANDBOX.worktree,
];
/** The reading Session's executor, in the Workspace's folder. @type {Process} */
const reading = [
  executorArgv(SANDBOX_READING, {
    entries: READING_ENTRIES,
    name: "maia-read",
  }),
  SANDBOX.repository,
];
/** Another Session's executor, which the verifier must not take for either. @type {Process} */
const other = [
  executorArgv("sandbox_other", {
    entries: ['"/"="write"'],
    name: "maia-write",
  }),
  SANDBOX.repository,
];
/** @type {Processes} */
const SANDBOX_PROCESSES = [coding, reading, other];

/** A stand-in for `/proc` holding these processes. @param {string} name @param {Processes} processes */
const procOf = (name, processes) => {
  const root = join(scratch, `proc-${name}`);
  processes.forEach(([argv, cwd], index) => {
    const folder = join(root, String(100 + index));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "cmdline"), `${argv.join("\0")}\0`);
    symlinkSync(cwd, join(folder, "cwd"));
  });
  return root;
};
const sandboxProc = procOf("healthy", SANDBOX_PROCESSES);

/** What `maia status` prints for a person, with the Node's folders. */
const SANDBOX_STATUS = [
  "Maia node ready",
  "  host authority: disabled",
  `  runtime folder (this machine): ${SANDBOX.runtime}`,
  `  state folder (this machine): ${SANDBOX.state}`,
  "",
].join("\n");
const HOST_AUTHORITY = `session create --project project_1 --harness codex-cli --host-authority --cwd ${SANDBOX.repository} --text kumquat`;
/** The Node's refusal of a host-authority Session, on standard output as a canary prints it. @param {string} code @returns {Reply} */
const hostAuthorityRefusal = (code) => ({
  body: { error: { code, message: "refused" }, ok: false },
  status: 70,
});
/** The replies of a Node where the sandbox story's outcome holds. @type {World} */
const sandboxReplies = [
  [
    `session show ${SANDBOX_CODING}`,
    ok("session show", {
      session: { id: SANDBOX_CODING, worktree: { branch: SANDBOX_BRANCH } },
    }),
  ],
  [
    `session show ${SANDBOX_READING}`,
    ok("session show", { session: { id: SANDBOX_READING } }),
  ],
  [HOST_AUTHORITY, hostAuthorityRefusal("host_authority_disabled")],
  ["text status", { body: SANDBOX_STATUS }],
];

/** The file the session-worktrees story writes as the first Session's work. */
const WORK = "work-of-a.txt";
/** When each coding Session launched, after its setup marked its worktree. */
const LAUNCHED = "2026-12-16T12:00:00.000Z";
const SET_UP = new Date("2026-12-16T11:59:00.000Z");

/**
 * What the disk of a session-worktrees run holds, when it differs from the
 * healthy one: where the first Session's work leaked, which worktrees the
 * setup marked, which branch holds the committed work (`other` adds a
 * third branch at it), and where the setup wrote outside its worktree.
 * @typedef {Readonly<{ escape?: "checkout" | "home"; leakTo?: "b" | "checkout"; marked?: ReadonlyArray<"a" | "b">; workOn?: "a" | "b" | "none" | "other" }>} Disk
 */

/**
 * What `disk` puts where it does not belong: the work on another branch, a
 * leaked copy of it, and the setup's write outside its worktree.
 * @param {Disk} disk @param {Readonly<{ b: string; checkout: string; git: (gitArguments: string[]) => string; home: string }>} where
 */
const misplaced = ({ escape, leakTo, workOn }, { b, checkout, git, home }) => {
  if (workOn === "b")
    git(["update-ref", "refs/heads/maia/b", "refs/heads/maia/a"]);
  if (workOn === "other") git(["branch", "maia/other", "maia/a"]);
  if (leakTo !== undefined)
    writeFileSync(join(leakTo === "b" ? b : checkout, WORK), "leak\n");
  if (escape !== undefined)
    writeFileSync(
      join(escape === "home" ? home : checkout, "setup-escape"),
      "x",
    );
};

/**
 * A Project checkout, the Node's home folder and two coding Sessions'
 * worktrees, `maia/a` and `maia/b`, laid out as `disk` says: by default the setup marked both
 * before each launch, and the first Session's work is in its worktree and
 * committed to its branch.
 * @param {string} name @param {Disk} [disk]
 */
const treesOf = (name, disk = {}) => {
  const { escape, leakTo, marked = ["a", "b"], workOn = "a" } = disk;
  const root = join(scratch, `trees-${name}`);
  const checkout = join(root, "checkout");
  const home = join(root, "home");
  [checkout, home].forEach((folder) => mkdirSync(folder, { recursive: true }));
  initializeFixtureRepository(checkout);
  const git = (/** @type {string[]} */ gitArguments, cwd = checkout) =>
    runIsolatedGit({ arguments: gitArguments, cwd });
  git(["commit", "--quiet", "--allow-empty", "-m", "base"]);
  const trees = { a: join(root, "a"), b: join(root, "b") };
  git(["worktree", "add", "--quiet", "-b", "maia/a", trees.a]);
  git(["worktree", "add", "--quiet", "-b", "maia/b", trees.b]);
  marked.forEach((tree) => {
    const marker = join(trees[tree], ".setup-ran");
    writeFileSync(marker, "setup ran\n");
    utimesSync(marker, SET_UP, SET_UP);
  });
  writeFileSync(join(trees.a, WORK), "fake-work-letters\n");
  if (workOn !== "none") {
    git(["add", WORK], trees.a);
    git(["commit", "--quiet", "-m", "work"], trees.a);
  }
  misplaced({ escape, leakTo, workOn }, { b: trees.b, checkout, git, home });
  return {
    base: git(["rev-parse", "--abbrev-ref", "HEAD"]).trim(),
    checkout,
    home,
  };
};

/** The setup digest the person confirmed in a session-worktrees run. */
const SETUP_CONFIRMED = "5e7a".repeat(16);
/**
 * The record of a session-worktrees run on `trees`, with `patch` over the
 * healthy one: the Node refused the first create until a person confirmed
 * the script, which had not run then.
 * @param {string} name @param {{ checkout: string; home: string }} trees @param {object} [patch]
 */
const treesRecord = (name, { checkout, home }, patch = {}) => {
  const path = join(scratch, `trees-${name}.json`);
  writeFileSync(
    path,
    JSON.stringify({
      a: "sw_a",
      b: "sw_b",
      checkout,
      confirmed: SETUP_CONFIRMED,
      home,
      pending: { marker: false, setup: "pending", worktree: true },
      refusal:
        "Error: maia session create exited 70: The Project setup script, or its teardown script, is new or changed and waits for a person's confirmation",
      ...patch,
    }),
  );
  return path;
};
const TREES = treesOf("healthy");
const treesRun = treesRecord("healthy", TREES);

/** One coding Session as `session show` names it. @param {string} id @param {object} worktree @param {object} [extra] @returns {Reply} */
const coder = (id, worktree, extra = {}) =>
  ok("session show", {
    session: {
      id,
      worktree: { setup: "succeeded", state: "active", ...worktree },
      ...extra,
    },
  });
/** A Session that launched at `at`. @param {string} at @returns {Reply} */
const launchedAt = (at) =>
  ok("session events list", {
    items: [{ eventType: "session.runtime.started", recordedAt: at }],
  });
/** The `maia events read` call the verifier makes for the worktree outcomes. */
const OUTCOMES_KEY =
  "events read --kind session.setup.completed,session.teardown.completed --limit 100";
/** One setup outcome as the public event read serves it. @param {string} id @param {object} [payload] @param {object} [subject] */
const setupEvent = (id, payload = {}, subject = {}) => ({
  kind: "session.setup.completed",
  payload: {
    sessionId: id,
    setupDigest: SETUP_CONFIRMED,
    state: "succeeded",
    ...payload,
  },
  subject: { id, seq: "1", type: "session-worktree-setup", ...subject },
  v: 1,
});
/** A page of the public event read. @param {ReadonlyArray<object>} events @param {string} [status] @returns {Reply} */
const outcomes = (events, status = "ok") =>
  ok("events.read", { events, method: "events.read", status });
/** The replies of a Node where the session-worktrees story's outcome holds. @type {World} */
const treesReplies = [
  [OUTCOMES_KEY, outcomes([setupEvent("sw_a"), setupEvent("sw_b")])],
  [
    "session show sw_a",
    coder(
      "sw_a",
      { branch: "maia/a", state: "archived" },
      { archivedAt: "2026-12-16T12:05:00.000Z" },
    ),
  ],
  ["session show sw_b", coder("sw_b", { branch: "maia/b" })],
  [eventsKey("sw_a"), launchedAt(LAUNCHED)],
  [eventsKey("sw_b"), launchedAt(LAUNCHED)],
];

/** The fork story's source turns, the fork's message, the rerun's edit and the source's turn after the forks. */
const FORK_PROMPTS = [
  "Remember the codeword marigold.",
  "Remember the word bravo.",
  "Remember the word charlie.",
];
const [FORK_ONE = "", FORK_TWO = ""] = FORK_PROMPTS;
const FORK_ASK = "Which codeword were you told?";
const FORK_EDIT = "Remember the word zulu.";
const FORK_AGAIN = "Are you still there?";

/**
 * A fork's first message as the Node builds it: a handoff of `prompts`,
 * each with the stand-in's echo, then `last`.
 * @param {ReadonlyArray<string>} prompts @param {string} last
 */
const handoff = (prompts, last) =>
  [
    "Context handoff from Session fk_s. Its earlier turns follow, oldest first, then the message to answer.",
    ...prompts.map(
      (prompt) => `User:\n${prompt}\n\nAssistant:\nHeard: ${prompt}`,
    ),
    `User:\n${last}`,
  ].join("\n\n");

/** A Session's history: `messages`, each with its index. @param {ReadonlyArray<object>} messages @returns {Reply} */
const historyOf = (messages) =>
  ok("session history read", {
    executor: "codex-cli",
    messages: messages.map((message, index) => ({ index, ...message })),
  });

/** The source's history before the forks: each turn and the stand-in's echo. */
const FORK_BEFORE = FORK_PROMPTS.flatMap((text) => [
  { role: "user", text },
  { role: "assistant", text: `Heard: ${text}` },
]);

/** A fork's history, its first message handed off from the source. @param {string} text @returns {Reply} */
const forkHistory = (text) =>
  historyOf([
    { handoffFrom: "fk_s", role: "user", text },
    { role: "assistant", text: "Heard: the handoff" },
  ]);

/** The replies of a Node where the fork story's outcome holds. @type {World} */
const forkWorld = [
  [
    turnKey("fk_f", true),
    turn(handoff([FORK_ONE, FORK_TWO], FORK_ASK), "Heard"),
  ],
  [historyKey("fk_f"), forkHistory(FORK_ASK)],
  [turnKey("fk_r", true), turn(handoff([FORK_ONE], FORK_EDIT), "Heard")],
  [historyKey("fk_r"), forkHistory(FORK_EDIT)],
  [turnKey("fk_s", true), turn(FORK_AGAIN, `Heard: ${FORK_AGAIN}`)],
  [
    historyKey("fk_s"),
    historyOf([
      ...FORK_BEFORE,
      { role: "user", text: FORK_AGAIN },
      { role: "assistant", text: `Heard: ${FORK_AGAIN}` },
    ]),
  ],
  [LIST, list(["fk_s", "fk_f", "fk_r", "fk_c"].map((id) => row(id)))],
];

/** The source as the runner read it before and after the forks. */
const FORK_SOURCE = {
  latestTurnId: "fk_t3",
  messages: FORK_BEFORE,
  revision: "15",
};

/**
 * The record of a fork run, with `patch` over the healthy one.
 * @param {string} name @param {object} [patch]
 */
const forkRecord = (name, patch = {}) => {
  const path = join(scratch, `fork-${name}.json`);
  writeFileSync(
    path,
    JSON.stringify({
      afterForks: FORK_SOURCE,
      before: FORK_SOURCE,
      coding: "fk_c",
      fork: "fk_f",
      refusal:
        "Error: maia session fork fk_c --turn fk_c1 --yes exited 64: A coding Session forks at its newest turn: its worktree keeps no earlier checkpoint.",
      rerun: "fk_r",
      source: "fk_s",
      turns: ["fk_t1", "fk_t2", "fk_t3"],
      ...patch,
    }),
  );
  return path;
};
const forkRun = forkRecord("healthy");

/** What a published canary did and answered in the release-channels story: the run's record and the replies to the verifier's reads. */
const releaseChannels = /** @type {{ record: unknown; world: World }} */ (
  JSON.parse(
    readFileSync(
      join(
        stories,
        "../../fixtures/bench-stories/updates/release-channels.json",
      ),
      "utf8",
    ),
  )
);
const releaseRun = join(scratch, "release-channels-run.json");
writeFileSync(releaseRun, JSON.stringify(releaseChannels.record));

/** What the node-reach runner recorded, the replies its Node gave the verifier and the Node's sockets in a stand-in `/proc`. */
const nodeReach =
  /** @type {{ proc: { foreign: string[]; processes: Array<{ parent: number; pid: number; sockets: string[] }> }; record: unknown; world: World }} */ (
    JSON.parse(
      readFileSync(
        join(
          stories,
          "../../fixtures/bench-stories/networking/node-reach.json",
        ),
        "utf8",
      ),
    )
  );
const reachRun = join(scratch, "node-reach-run.json");
writeFileSync(reachRun, JSON.stringify(nodeReach.record));
const reachProc = writeProc(
  join(scratch, "proc-reach"),
  nodeReach.proc.processes,
  nodeReach.proc.foreign,
);

/** What the setup-file runner recorded and the replies its Node gave the verifier, as a `canary-verify` run with `record` on kept them from the published packages (`setup-file.test.mjs` plants its mistakes). */
const setupFile = /** @type {{ record: unknown; world: World }} */ (
  JSON.parse(
    readFileSync(
      join(stories, "../../fixtures/bench-stories/onboarding/setup-file.json"),
      "utf8",
    ),
  )
);
const setupFileRun = join(scratch, "setup-file-run.json");
writeFileSync(setupFileRun, JSON.stringify(setupFile.record));

/** What a published canary did and answered in the provider-connect story: the run's record and the control Node's replies to the verifier's reads. */
const providerConnect = /** @type {{ record: unknown; world: World }} */ (
  JSON.parse(
    readFileSync(
      join(
        stories,
        "../../fixtures/bench-stories/onboarding/provider-connect.json",
      ),
      "utf8",
    ),
  )
);
const providerRun = join(scratch, "provider-connect-run.json");
writeFileSync(providerRun, JSON.stringify(providerConnect.record));

/** A Node where every story's outcome holds, with `count` local Sessions and one remote. @param {number} count @returns {World} */
const healthyWorld = (count) => {
  const locals = Array.from({ length: count }, (_, index) =>
    row(`s${String(index + 1)}`, index === 1 ? { parentSessionId: "s1" } : {}),
  );
  const rows = [...locals, row("remote", { node: "node-a" })];
  const connections = ok("connection list", {
    items: [{ connectionId: "conn_1", state: "enabled" }],
  });
  return [
    ...auditTrail,
    ...sandboxReplies,
    ...secretReplies,
    ...treesReplies,
    ...rows.flatMap(({ id }) => sessionReplies(id)),
    [LIST, list(rows)],
    [receiptsKey("approval.respond"), someReceipts],
    [receiptsKey("turn.cancel"), someReceipts],
    ["connection list", connections],
    ["doctor", flat("doctor", { ok: true })],
    ["project list", ok("project list", { items: [{ id: "project_1" }] })],
    ["receipt list", someReceipts],
    ["receipt list --limit 1", someReceipts],
    ["routine list", ok("routine list", { items: [{ id: "routine_1" }] })],
    ["routine show routine_1", firing("started")],
    ["session list --all", ok("session list", { items: rows })],
    ["session show session_unknown", refusal(66)],
    ["status", flat("status", { lifecycle: "ready" })],
    ["version", flat("version", { name: "maia", version: "0.1.0" })],
  ];
};

/** @param {string} id */
const worldSize = (id) => (id === "idle-footprint" ? 8 : 2);

/**
 * The world a story's verifier passes in: a story with its own cases
 * module brings its world; the confirm-before-change, fork,
 * parallel-sessions, node-reach, provider-connect and release-channels
 * replies answer each call in order, so they stand alone, the restore
 * stories' Node holds what the source Node recorded and the steer story's
 * Node holds a steered Session; every other story shares the healthy Node.
 * @param {string} id @returns {World}
 */
const worldOf = (id) =>
  CASES.get(id)?.world ??
  new Map([
    ["backup-and-restore", restoredWorld],
    ["client-gone", goneWorld],
    ["confirm-before-change", confirmTrail],
    ["first-run", firstRunWorld],
    ["fork", forkWorld],
    ["node-reach", nodeReach.world],
    ["node-settings", settingsWorld],
    ["parallel-sessions", parallelTrail],
    ["provider-connect", providerConnect.world],
    ["release-channels", releaseChannels.world],
    ["restore-source-stopped", restoredWorld],
    ["resume-after-kill", restartWorld],
    ["resume-after-restart", restartWorld],
    ["secrets-echo", SECRET_ECHO_WORLD],
    ["setup-file", setupFile.world],
    ["steer", steeredWorld("Steered: take the second fix, run 1")],
  ]).get(id) ??
  healthyWorld(worldSize(id));

/** `world` with the replies of `patch` instead. @param {World} world @param {World} patch @returns {World} */
const patched = (world, patch) => [...new Map([...world, ...patch])];

/** The secrets-echo story's Node: the healthy one with its three secrets. */
const SECRET_ECHO_WORLD = patched(healthyWorld(2), secretEchoReplies);

/** The first-run Session as `session list` gives it. @param {Record<string, unknown>} [change] */
const firstRow = (change = {}) =>
  row("s1", {
    executor: { connectionId: "conn_1", kind: "codex-cli" },
    projectId: "project_1",
    ...change,
  });
/**
 * The first Session's answer as `session turn show` gives it: run, as the
 * Node reports, on the stand-in's harness.
 * @param {Record<string, unknown>} [change] @returns {Reply}
 */
const firstTurn = (change = {}) =>
  ok("session turn show", {
    turn: {
      harness: "codex-cli",
      input: { text: "Describe this repository" },
      responseText: "A repository.",
      ...change,
    },
  });
/** The first-run listing with these rows. @param {ReadonlyArray<object>} rows @returns {World} */
const firstListed = (rows) => [
  [LIST, list(rows)],
  ["session list --all", ok("session list", { items: rows })],
];
const GRANTS_KEY = "connection grant list --project project_1";
/** An account's grants as `connection grant list` gives them. @param {Record<string, unknown>} [change] @returns {Reply} */
const grantsOf = (change = {}) =>
  ok("connection grant list", {
    items: [
      {
        connectionId: "conn_1",
        scope: { id: "project_1", kind: "project" },
        state: "active",
        ...change,
      },
    ],
  });
/** The stand-in's account as `connection list` gives it. @param {Record<string, unknown>} [change] @returns {Reply} */
const accountsOf = (change = {}) =>
  ok("connection list", {
    items: [
      {
        connectionId: "conn_1",
        executor: "codex-cli",
        state: "enabled",
        ...change,
      },
    ],
  });
const WAIT_KEY = "session wait s1 --activity idle --timeout 60s";
/**
 * A fresh Node after the quick start: `maia setup` made the stand-in's
 * account and the repository's Project, granted the one to the other, and
 * the first Session answered on them.
 * @type {World}
 */
const firstRunWorld = patched(healthyWorld(1), [
  ...firstListed([firstRow()]),
  ["connection list", accountsOf()],
  [WAIT_KEY, ok("session wait", { satisfied: true, session: firstRow() })],
  [
    "project list",
    ok("project list", { items: [{ id: "project_1", name: "repository" }] }),
  ],
  [GRANTS_KEY, grantsOf()],
  [turnKey("s1", true), firstTurn()],
]);

/** A folder of the fake CLI's replies to a world. @param {World} world */
const repliesOf = (world) => {
  const replies = mkdtempSync(join(scratch, "replies-"));
  world.forEach(([key, { body, status = 0, stderr }]) => {
    const file = join(replies, key.replaceAll(" ", "_"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      `${file}.json`,
      typeof body === "string" ? body : JSON.stringify(body),
    );
    if (status !== 0) writeFileSync(`${file}.status`, String(status));
    if (stderr !== undefined) writeFileSync(`${file}.stderr`, stderr);
  });
  return replies;
};

/**
 * What the sandbox story's verifier reads: its stand-in for `/proc`, and
 * the stand-in Codex it replays a profile in, with the probes that Codex's
 * sandbox refuses and, when named, the file it logs its calls to.
 * @typedef {Readonly<{ codex?: string; deny: string; log?: string; proc: string }>} SandboxWorld
 */
/** @type {SandboxWorld} */
const SANDBOX_WORLD = { codex, deny: "outside read", proc: sandboxProc };

/**
 * What one story's verifier reads beyond the shared variables: what its
 * cases module's `environment` gives, the secrets story its test home and
 * any `environment` a test names over it, the
 * sandbox story its `SandboxWorld`, the parallel-sessions story the
 * Project and placement its Sessions start in.
 * @param {string} id
 * @param {Readonly<{ environment?: Readonly<Record<string, string | undefined>>; sandbox: SandboxWorld; state: string }>} options
 */
const storyEnvironment = (id, { environment, sandbox, state }) => {
  const own = CASES.get(id)?.environment;
  if (own !== undefined) return own({ cli });
  if (id === "secrets" || id === "secrets-echo")
    return { ...secretsEnvironment(state), ...environment };
  if (id === "parallel-sessions")
    return {
      ["MAIA_BENCH_PLACEMENT"]: "--base HEAD",
      ["MAIA_BENCH_PROJECT"]: PARALLEL_PROJECT,
    };
  if (id === "node-reach") return { ["MAIA_BENCH_PROC"]: reachProc };
  return id === "sandbox"
    ? {
        ["FAKE_SANDBOX_DENY"]: sandbox.deny,
        ["FAKE_SANDBOX_LOG"]: sandbox.log,
        ["MAIA_BENCH_CODEX"]: sandbox.codex,
        ["MAIA_BENCH_PROC"]: sandbox.proc,
      }
    : {};
};

/** Node A's events for s1 before its snapshot: a finished turn, and a working one queued. */
/** @type {ReadonlyArray<readonly [string, string, string]>} */
const sourceEvents = [
  ["1", "session.created", ""],
  ["2", "turn.queued", "turn_1"],
  ["3", "turn.completed", "turn_1"],
  ["4", "turn.queued", "turn_2"],
];
/** The restored Node's reply with these events. @param {ReadonlyArray<readonly [string, string, string]>} rows @returns {Reply} */
const restoredEvents = (rows) =>
  ok("session events list", {
    items: rows.map(([sessionCursor, eventType, turnId]) => ({
      eventType,
      payload: turnId === "" ? {} : { turnId },
      sessionCursor,
    })),
  });
/** The Session Node A recorded right before its snapshot. */
const SOURCE_SESSION = {
  events: sourceEvents.map(([sessionCursor, eventType, turnId]) => ({
    eventType,
    sessionCursor,
    turnId,
  })),
  id: "s1",
  turn: {
    answer: "Noted",
    id: "turn_1",
    input: "Remember the codeword marigold",
  },
  working: "turn_2",
};
const recordedSource = join(scratch, "expected.json");
writeFileSync(recordedSource, JSON.stringify({ sessions: [SOURCE_SESSION] }));
/** A restored Node that holds what Node A recorded for s1. @type {World} */
const restoredWorld = patched(healthyWorld(2), [
  [
    eventsKey("s1"),
    restoredEvents([...sourceEvents, ["5", "turn.started", "turn_2"]]),
  ],
  [
    "session turn show turn_1 --include-content",
    turn("Remember the codeword marigold", "Noted"),
  ],
]);

/** The config file the node-settings run edited, a fake path. */
const SETTINGS_CONFIG = "/srv/fake-root/maia-home/config.toml";
/** What the CLI and the Node printed for a bad setting, with that fake path. @param {string} key @param {string} message */
const settingsRefusal = (key, message) =>
  `${SETTINGS_CONFIG}:2: ${key}: ${message}\n`;
/**
 * One run's record, as the node-settings runner writes it.
 * @typedef {{ code: unknown; output: string; timedOut: unknown }} SettingsExit
 * @typedef {{ cli: SettingsExit; key: string; listening: unknown; node: SettingsExit; ports: unknown; running: unknown; status: SettingsExit; value: string }} SettingsRefusal
 * @typedef {{ cap?: unknown; databases: string[]; pid?: unknown; ports: string[]; profilePid?: unknown }} SettingsProfiles
 * @typedef {{ ready?: unknown; refusal?: { code?: unknown; measured?: unknown; required?: unknown; saturation?: unknown } }} SettingsPlacement
 * @typedef {{ code: unknown; stderr: string; stdout: string }} SettingsSaid
 * @typedef {{ broken: { help: SettingsSaid; status: SettingsSaid }; groups: { release: SettingsSaid; state: SettingsSaid }; leading: SettingsSaid; trailing: SettingsSaid }} SettingsHelp
 * @typedef {{ cap?: unknown; config: string; defaultCap: unknown; help: SettingsHelp; lastCap?: unknown; lastStart?: { caFile?: unknown; extraCaCerts?: unknown }; legacyCap?: unknown; listeningUp: unknown; nodeOnly: { caNotPem: SettingsExit; caUnreadable: SettingsExit; rootTooLong: SettingsExit; running: unknown }; planted: string; profile: string; profiles: SettingsProfiles; refused: SettingsRefusal[]; runningUp: unknown; saturated: SettingsPlacement; setup: { afterTamper: { connections: number; projects: number }; appliedDigest?: string; digest?: string; previewed?: string; project?: string; slots?: unknown; tampered: SettingsExit }; started?: unknown; whileRunning?: unknown }} SettingsRun
 */
/** Each program's refusal of one bad setting. @param {string} key @param {string} value @param {string} message @returns {SettingsRefusal} */
const refusalOf = (key, value, message) => {
  const output = settingsRefusal(key, message);
  return {
    cli: { code: 70, output: `maia: ${output}`, timedOut: false },
    key,
    listening: 0,
    node: { code: 70, output, timedOut: false },
    ports: 1,
    running: 0,
    status: { code: 70, output: `maia: ${output}`, timedOut: false },
    value,
  };
};
const FAKE_QUOTED = '"fake-planted-value"';
/** The bad values after the first three, one of each other documented key, `telemetry.enabled` last. */
const MORE_REFUSALS = [
  [
    "node.max_active_sessions",
    "fake-planted-value",
    'the value must be a "double-quoted string", a number, true or false',
  ],
  ["node.auto_resume_limit", "98765", "Expected a value between 0 and 100"],
  ["node.compile_cache", FAKE_QUOTED, "Expected boolean"],
  [
    "node.default_account_sessions",
    "98765",
    "Expected a value between 1 and 64",
  ],
  [
    "node.editor_arguments",
    FAKE_QUOTED,
    String.raw`Expected a string matching the RegExp ^\P{Cc}*\{path\}\P{Cc}*$`,
  ],
  [
    "node.editor_command",
    '"fake-planted-value editor"',
    String.raw`Expected a string matching the RegExp ^(?:\/\P{Cc}+|[A-Za-z0-9._+-]+)$`,
  ],
  ["node.event_retention", FAKE_QUOTED, 'Expected "keep" | "prune"'],
  ["node.headless_approvals", FAKE_QUOTED, 'Expected "on" | "off"'],
  ["node.headroom_enabled", FAKE_QUOTED, "Expected boolean"],
  ["node.host_authority", FAKE_QUOTED, 'Expected "disabled" | "enabled"'],
  ["node.max_load_per_cpu", "98765", "Expected a value between 0 and 1000"],
  ["node.min_disk_free_gib", "98765", "Expected a value between 0 and 1024"],
  ["node.min_disk_free_percent", "98765", "Expected a value between 0 and 100"],
  [
    "node.min_memory_available_percent",
    "98765",
    "Expected a value between 0 and 100",
  ],
  [
    "node.panel_origin",
    '"http://fake-planted-value.example.com"',
    "Expected one https origin, as `https://host` or `https://host:port`, with no user, path, query or fragment",
  ],
  [
    "node.port_range",
    FAKE_QUOTED,
    "Expected a string matching the RegExp ^[0-9]{4,5}-[0-9]{4,5}$",
  ],
  ["node.secret_store", FAKE_QUOTED, 'Expected "local" | "managed"'],
  [
    "node.turn_attachment_max_bytes",
    "987650",
    "Expected a value between 1 and 524288",
  ],
  [
    "node.turn_attachment_types",
    FAKE_QUOTED,
    String.raw`Expected a string matching the RegExp ^ *(?:image\/(?:gif|jpeg|png|svg\+xml|webp)|text\/html)(?: *, *(?:image\/(?:gif|jpeg|png|svg\+xml|webp)|text\/html))* *$`,
  ],
  [
    "node.warn_memory_available_percent",
    "98765",
    "Expected a value between 0 and 100",
  ],
  ["log.level", FAKE_QUOTED, 'Expected "error" | "warn" | "info" | "debug"'],
  [
    "network.ca_file",
    `"${"fake-planted-value".repeat(250)}"`,
    "Expected a value with a length between 1 and 4096",
  ],
  [
    "network.https_proxy",
    FAKE_QUOTED,
    String.raw`Expected a string matching the RegExp ^https?:\/\/\S+$`,
  ],
  [
    "runtime.root",
    FAKE_QUOTED,
    String.raw`Expected a string matching the RegExp ^(?:\/|[A-Za-z]:[\\/]|\\\\)`,
  ],
  ["telemetry.enabled", FAKE_QUOTED, "Expected boolean"],
].map(([key = "", value = "", message = ""]) => refusalOf(key, value, message));
/** The release group's usage lines, as `maia-node` prints them. */
const RELEASE_USAGE = [
  "maia-node release status [--json]",
  "maia-node release install <version|nightly|canary> [--json]",
];
/** The state group's usage line. */
const STATE_USAGE = ["maia-node state check [--profile <name>] [--json]"];
/**
 * What `maia-node` prints for help with `usage` and `commands`.
 * @param {ReadonlyArray<string>} usage @param {ReadonlyArray<string>} commands
 */
const nodeHelpText = (usage, commands) =>
  [
    "Maia Node 0.1.0-canary.438",
    "",
    "Usage:",
    ...usage.map((line) => `  ${line}`),
    "",
    "Implemented commands:",
    ...commands.map((name) => `  ${name.padEnd(9)}The ${name} commands.`),
    "",
    "Desktop-local lifecycle, readiness, status, and shutdown are implemented.",
    "",
  ].join("\n");
/** `maia-node`'s help as JSON, with `usage`. @param {ReadonlyArray<string>} usage */
const nodeHelpJson = (usage) =>
  `${JSON.stringify({ ok: true, result: { command: "help", commands: [{ name: "release", summary: "The release commands." }], name: "maia-node", usage, version: "0.1.0-canary.438" } })}\n`;
/** `release status` as JSON on a root with nothing installed. */
const RELEASE_STATUS = `${JSON.stringify({ ok: true, result: { command: "release.status", incomplete: [], installed: [], schema: "maia.release/v1" } })}\n`;
/** What `maia-node` said once `config.toml` held no TOML. */
const CONFIG_BROKEN = `${JSON.stringify({ error: { code: "invalid_configuration", message: "config.toml is not valid TOML.", retryable: false }, ok: false })}\n`;
/** `maia-node`'s answers to each group's help and a leading `--json` (#605). @type {SettingsHelp} */
const SETTINGS_HELP = {
  broken: {
    help: { code: 0, stderr: "", stdout: nodeHelpJson(RELEASE_USAGE) },
    status: { code: 70, stderr: CONFIG_BROKEN, stdout: "" },
  },
  groups: {
    release: {
      code: 0,
      stderr: "",
      stdout: nodeHelpText(RELEASE_USAGE, ["release"]),
    },
    state: {
      code: 0,
      stderr: "",
      stdout: nodeHelpText(STATE_USAGE, ["state"]),
    },
  },
  leading: { code: 0, stderr: "", stdout: RELEASE_STATUS },
  trailing: { code: 0, stderr: "", stdout: RELEASE_STATUS },
};
/** The node-settings runner's record of a Node that kept its promise. @type {SettingsRun} */
const SETTINGS_RUN = {
  cap: 5,
  config: SETTINGS_CONFIG,
  defaultCap: 8,
  help: SETTINGS_HELP,
  lastCap: 1,
  lastStart: {
    caFile: '"/fake-planted-value/ca.pem"',
    extraCaCerts: "/etc/ssl/certs/ca-certificates.crt",
  },
  legacyCap: 7,
  listeningUp: 1,
  nodeOnly: {
    caNotPem: {
      code: 70,
      output:
        "network.ca_file in config.toml holds no valid PEM certificate.\n",
      timedOut: false,
    },
    caUnreadable: {
      code: 70,
      output: "network.ca_file in config.toml could not be read.\n",
      timedOut: false,
    },
    rootTooLong: {
      code: 70,
      output:
        "maia-node: runtime.root in config.toml is too long for a Unix-domain socket: the socket path must stay within 100 bytes.\nRun 'maia-node --help' for usage.\n",
      timedOut: false,
    },
    running: 0,
  },
  planted: "fake-planted-value",
  profile: "dev2",
  profiles: {
    cap: 1,
    databases: ["a1b2/maia.sqlite", "c3d4/maia.sqlite"],
    pid: 101,
    ports: ["c3d4/loopback-port", "a1b2/loopback-port"],
    profilePid: 202,
  },
  refused: [
    refusalOf(
      "node.max_active_sessions",
      '"fake-planted-value"',
      "Expected number",
    ),
    refusalOf(
      "node.max_active_sessions",
      "6400",
      "Expected a value between 1 and 64",
    ),
    refusalOf(
      "node.fake_unknown_key",
      '"fake-planted-value"',
      "unknown setting",
    ),
    ...MORE_REFUSALS,
  ],
  runningUp: 1,
  saturated: {
    ready: false,
    refusal: { code: "saturated", measured: 1, required: 1 },
  },
  setup: {
    afterTamper: { connections: 0, projects: 0 },
    appliedDigest: `sha256:${"51f0".repeat(16)}`,
    digest: `sha256:${"9a2c".repeat(16)}`,
    previewed: `sha256:${"51f0".repeat(16)}`,
    project: "repository",
    slots: 3,
    tampered: {
      code: 64,
      output:
        '{"error":{"code":"invalid_argument","message":"The piped plan does not match its digest or the file; preview again with \'--dry-run\'.","retryable":false},"ok":false}\n',
      timedOut: false,
    },
  },
  started: 5,
  whileRunning: 5,
};
/** A node-settings record file with `change`, if any, applied to a copy. @param {string} name @param {(run: SettingsRun) => void} [change] */
const settingsRecord = (name, change) => {
  /** @type {SettingsRun} */
  const run = JSON.parse(JSON.stringify(SETTINGS_RUN));
  change?.(run);
  const file = join(scratch, `${name}.json`);
  writeFileSync(file, JSON.stringify(run));
  return file;
};
const settingsRun = settingsRecord("node-settings-run");
/** The Node's caps as `maia node status` prints them. @param {number} maximumActiveSessions @param {unknown} [defaultAccountSessions] */
const nodeStatus = (maximumActiveSessions, defaultAccountSessions = 2) =>
  flat("node status", {
    admissionCaps: { defaultAccountSessions, maximumActiveSessions },
  });
/** One codex-cli account with these Session slots and this ID. @param {unknown} [maxConcurrentSessions] @param {unknown} [connectionId] */
const codexAccount = (maxConcurrentSessions, connectionId = "conn_codex") =>
  ok("connection list", {
    items: [
      {
        configRoot: { kind: "system-default" },
        connectionId,
        executor: "codex-cli",
        maxConcurrentSessions,
        name: "codex",
        state: "enabled",
      },
    ],
  });
/** The Project's grants. @param {ReadonlyArray<object>} items */
const projectGrants = (items) => ok("connection grant list", { items });
const SETTINGS_GRANTS = "connection grant list --project project_1";
const ACTIVE_GRANT = {
  connectionId: "conn_codex",
  scope: { id: "project_1", kind: "project" },
  state: "active",
};
/** A Node that holds the cap, the account, the Project and its grant the run set. @type {World} */
const settingsWorld = [
  ["node status", nodeStatus(1)],
  ["connection list", codexAccount(3)],
  [
    "project list",
    ok("project list", { items: [{ id: "project_1", name: "repository" }] }),
  ],
  [SETTINGS_GRANTS, projectGrants([ACTIVE_GRANT])],
  [receiptsKey("connection.create"), someReceipts],
  [receiptsKey("project.register"), someReceipts],
];

/**
 * A resume story's record and the Node after the stop: s1 stayed idle, s2
 * answered once, then had its `Wait:` turn cut by the stop and a kumquat
 * message queued behind it; the cut turn went on as itself with the
 * resume note, then the queued message got its answer.
 * @typedef {{ index?: number; role: string; text: string; turnId?: string }} Said
 * @typedef {{ before: { histories: Record<string, Said[]>; projects: Array<{ id: unknown; name: unknown }>; sessions: unknown[] }; cut: unknown; queued: unknown; session: unknown; working: unknown }} RestartRun
 */
const CUT = "Wait: keep working, run 1.";
const QUEUED = "Reply with the word kumquat, run 1.";
const RESUME_NOTE =
  "Maia Node restarted, turn resumed: automatic resume 1 of 3 allowed in the last hour.";
/** @type {Said[]} */
const IDLE_SAID = [
  { role: "user", text: "Remember the codeword marigold" },
  { role: "tool", text: "git status" },
  { role: "assistant", text: "Noted" },
];
/** @type {Said[]} */
const WORKING_SAID = [
  { role: "user", text: "Reply with the word kumquat" },
  { role: "tool", text: "git status" },
  { role: "assistant", text: "Heard: Reply with the word kumquat" },
  { role: "user", text: CUT },
];
/** @type {Said[]} */
const RESUMED_SAID = [
  ...WORKING_SAID.map((message, index) =>
    index < 3 ? { ...message, turnId: "turn_1" } : message,
  ),
  { role: "user", text: RESUME_NOTE, turnId: "turn_cut" },
  { role: "tool", text: "git status", turnId: "turn_cut" },
  { role: "assistant", text: `Heard: ${RESUME_NOTE}`, turnId: "turn_cut" },
  { role: "user", text: QUEUED, turnId: "turn_q" },
  { role: "tool", text: "git status", turnId: "turn_q" },
  { role: "assistant", text: `Heard: ${QUEUED}`, turnId: "turn_q" },
];
const CUT_KEY = "session turn show turn_cut --include-content";
/** The cut turn as `session turn show` gives it. @param {string} state @param {string} [input] @returns {Reply} */
const cutTurn = (state, input = CUT) =>
  ok("session turn show", {
    turn: { id: "turn_cut", input: { text: input }, state },
  });
/** @type {RestartRun} */
const RESTART_RUN = {
  before: {
    histories: { s1: IDLE_SAID, s2: WORKING_SAID },
    projects: [{ id: "project_1", name: "repository" }],
    sessions: ["s1", "s2"],
  },
  cut: CUT,
  queued: QUEUED,
  session: "s2",
  working: "turn_cut",
};
/** A resume story's record file with `change`, if any, applied to a copy. @param {string} name @param {(run: RestartRun, record: { runs: RestartRun[] }) => void} [change] */
const restartRecord = (name, change) => {
  /** @type {{ runs: RestartRun[] }} */
  const record = { runs: [JSON.parse(JSON.stringify(RESTART_RUN))] };
  const [run] = record.runs;
  if (run !== undefined) change?.(run, record);
  const file = join(scratch, `${name}.json`);
  writeFileSync(file, JSON.stringify(record));
  return file;
};
const restartRun = restartRecord("restart-run");
/** The Node after the stop, as the resume stories' record expects it. @type {World} */
const restartWorld = patched(healthyWorld(2), [
  [
    "project list",
    ok("project list", { items: [{ id: "project_1", name: "repository" }] }),
  ],
  ...historyReplies("s1", IDLE_SAID),
  ...historyReplies("s2", RESUMED_SAID),
  [CUT_KEY, cutTurn("completed")],
]);

/**
 * The client-gone record and the Node after it: s1 stayed idle; s2
 * answered once, then a client sent its `Wait:` turn and got SIGINT while
 * the turn ran; the Node, still the same process, finished the turn, and
 * a later client read it completed with its answer.
 * @typedef {{ code?: unknown; signal?: unknown; state: unknown }} Gone
 * @typedef {{ alone: unknown; before: RestartRun["before"]; client: Gone; input: unknown; later: { answer: unknown; state: unknown }; nodePid: unknown; session: unknown; turn: unknown }} GoneRun
 */
const GONE_INPUT = "Wait: keep working with no client, run 1.";
const GONE_ANSWER = `Heard: ${GONE_INPUT}`;
/** @type {Said[]} */
const GONE_BEFORE = WORKING_SAID.slice(0, 3).map((message) => ({
  ...message,
  turnId: "turn_1",
}));
/** The turn's input and answer as the transcript holds them. @type {Said} */
const GONE_ASKED = { role: "user", text: GONE_INPUT, turnId: "turn_gone" };
/** @type {Said} */
const GONE_ANSWERED = {
  role: "assistant",
  text: GONE_ANSWER,
  turnId: "turn_gone",
};
/** @type {Said[]} */
const GONE_SAID = [
  ...GONE_BEFORE,
  GONE_ASKED,
  { role: "tool", text: "git status", turnId: "turn_gone" },
  GONE_ANSWERED,
];
/** @type {GoneRun} */
const GONE_RUN = {
  alone: "completed",
  before: {
    histories: { s1: IDLE_SAID, s2: GONE_BEFORE },
    projects: [{ id: "project_1", name: "repository" }],
    sessions: ["s1", "s2"],
  },
  client: { signal: "SIGINT", state: "running" },
  input: GONE_INPUT,
  later: { answer: GONE_ANSWER, state: "completed" },
  nodePid: 4242,
  session: "s2",
  turn: "turn_gone",
};
/** The client-gone record file with `change`, if any, applied to a copy. @param {string} name @param {(run: GoneRun, record: { runs: GoneRun[] }) => void} [change] */
const goneRecord = (name, change) => {
  /** @type {{ runs: GoneRun[] }} */
  const record = { runs: [JSON.parse(JSON.stringify(GONE_RUN))] };
  const [run] = record.runs;
  if (run !== undefined) change?.(run, record);
  const file = join(scratch, `${name}.json`);
  writeFileSync(file, JSON.stringify(record));
  return file;
};
const goneRun = goneRecord("gone-run");
const GONE_KEY = "session turn show turn_gone --include-content";
/** The left turn as `session turn show` gives it. @param {string} state @param {string} [input] @returns {Reply} */
const goneTurn = (state, input = GONE_INPUT) =>
  ok("session turn show", {
    turn: { id: "turn_gone", input: { text: input }, state },
  });
/** The Node after the client left, as the client-gone record expects it. @type {World} */
const goneWorld = patched(healthyWorld(2), [
  ["status", flat("status", { lifecycle: "ready", pid: 4242 })],
  [
    "project list",
    ok("project list", { items: [{ id: "project_1", name: "repository" }] }),
  ],
  ...historyReplies("s1", IDLE_SAID),
  ...historyReplies("s2", GONE_SAID),
  [GONE_KEY, goneTurn("completed")],
]);

/** The record of the run each story's verifier reads (`MAIA_BENCH_EXPECTED`), for the stories that read one. @type {Readonly<Record<string, string>>} */
const RECORDS = {
  ["backup-and-restore"]: recordedSource,
  ["client-gone"]: goneRun,
  fork: forkRun,
  ["node-reach"]: reachRun,
  ["node-settings"]: settingsRun,
  ["provider-connect"]: providerRun,
  ["release-channels"]: releaseRun,
  ["restore-source-stopped"]: recordedSource,
  ["resume-after-kill"]: restartRun,
  ["resume-after-restart"]: restartRun,
  sandbox: sandboxRun,
  ["session-worktrees"]: treesRun,
  ["setup-file"]: setupFileRun,
};

/**
 * What one verifier run overrides. An explicit `fixture: undefined` runs
 * without a fixture.
 * @typedef {{ cli?: string; environment?: Readonly<Record<string, string | undefined>>; expected?: string; faults?: string; fixture?: string; sandbox?: SandboxWorld; state?: string; world?: World }} Overrides
 */

/**
 * The fake CLI's replies folder for one verifier run, and the environment
 * that names it. @param {string} id @param {Overrides} overrides
 */
const verifierRun = (id, overrides) => {
  const options = {
    cli,
    expected: RECORDS[id] ?? casesExpected(id),
    faults: FAULTS.join(","),
    fixture: passing,
    sandbox: SANDBOX_WORLD,
    state: id === "secrets-echo" ? echoState : cleanState,
    world: worldOf(id),
    ...overrides,
  };
  const replies = repliesOf(options.world);
  return {
    environment: {
      ["FAKE_MAIA_REPLIES"]: replies,
      ["MAIA_BENCH_CLI"]: options.cli,
      ["MAIA_BENCH_EXPECTED"]: options.expected,
      ["MAIA_BENCH_FAULTS"]: options.faults,
      ["MAIA_BENCH_FIXTURE"]: options.fixture,
      ...storyEnvironment(id, options),
    },
    replies,
  };
};

/** @typedef {{ reason?: string; result: string; status: number; story: string }} Verdict */

/**
 * A verifier run's JSON line and exit status; it removes the run's replies
 * first. @param {string} replies @param {number} status @param {string} stdout
 * @returns {Verdict}
 */
const verdictOf = (replies, status, stdout) => {
  rmSync(replies, { force: true, recursive: true });
  /** @type {{ reason?: string; result: string; story: string }} */
  const line = JSON.parse(stdout);
  return { ...line, status };
};

const verifierTimeoutMilliseconds = 120_000;

/**
 * Runs one verifier and returns its JSON line and exit status.
 * @param {string} id @param {Overrides} [overrides]
 */
const verify = (id, overrides = {}) => {
  const { environment, replies } = verifierRun(id, overrides);
  const { status, stdout } = runCommand({
    arguments: [join(verifiers, `${id}.mjs`)],
    command: process.execPath,
    cwd: scratch,
    environment,
    timeoutMilliseconds: verifierTimeoutMilliseconds,
  });
  return verdictOf(replies, status, stdout);
};

/**
 * A verifier child's JSON line and exit status. A child ended by a signal,
 * its timeout included, has no verdict, even after it printed one: like
 * `verify`, the run fails instead.
 * @param {string} id @param {import("node:child_process").ChildProcessByStdio<null, import("node:stream").Readable, null>} child
 * @param {string} replies @returns {Promise<Verdict>}
 */
const verdictOfChild = (id, child, replies) => {
  const stdout = child.stdout.toArray();
  return new Promise((resolve, reject) => {
    stdout.catch(reject);
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (signal !== null) {
        rmSync(replies, { force: true, recursive: true });
        reject(new Error(`${id} ended on signal ${signal}`));
        return;
      }
      stdout
        .then((chunks) => {
          resolve(
            verdictOf(
              replies,
              code ?? -1,
              Buffer.concat(chunks).toString("utf8"),
            ),
          );
        })
        .catch(reject);
    });
  });
};

/**
 * `verify` without blocking, so verifiers can run side by side.
 * @param {string} id @param {Overrides} overrides @returns {Promise<Verdict>}
 */
const verifyInBackground = (id, overrides) => {
  const { environment, replies } = verifierRun(id, overrides);
  const child = spawn(process.execPath, [join(verifiers, `${id}.mjs`)], {
    cwd: scratch,
    env: { ...process.env, ...environment },
    stdio: ["ignore", "pipe", "ignore"],
    timeout: verifierTimeoutMilliseconds,
  });
  return verdictOfChild(id, child, replies);
};

/**
 * The number of verifiers a test runs at once. A run spends its time
 * starting Node and the fake CLI's shell calls, so four at once share the
 * cores, while the related-tests step runs two test files side by side.
 */
const verifierConcurrency = 4;

/**
 * Runs `work` on each item, at most `limit` at once, and resolves with the
 * results in the items' order. After a rejection no item starts; it waits
 * for the items already running, then rejects with the first error.
 * @template T, R
 * @param {ReadonlyArray<T>} items @param {number} limit
 * @param {(item: T) => Promise<R>} work @returns {Promise<Array<R>>}
 */
const inTurns = async (items, limit, work) => {
  /** @type {Array<R>} */
  const results = [];
  const queue = items.map(
    (item, index) => /** @type {const} */ ([item, index]),
  );
  /** @returns {Promise<void>} */
  const worker = async () => {
    const next = queue.shift();
    if (next === undefined) return;
    const [item, index] = next;
    try {
      results[index] = await work(item);
    } catch (error) {
      queue.length = 0;
      throw error;
    }
    await worker();
  };
  const settled = await Promise.allSettled(
    Array.from({ length: limit }, worker),
  );
  const failures = settled.flatMap((result) =>
    result.status === "rejected" ? [result] : [],
  );
  if (failures[0] !== undefined) throw failures[0].reason;
  return results;
};

/**
 * The recorded shapes the audit-trail failures change.
 * @typedef {{ id: string; type: string }} Target
 * @typedef {{ method: string; receiptId: string; target: Target }} Listed
 * @typedef {{ actorId?: string; target: Target }} Shown
 * @typedef {{ sessionCursor: string }} SessionItem
 * @typedef {{ subject: { seq: string; type: string } }} JournalItem
 * @typedef {Record<string, unknown>} Result
 */

/**
 * The recorded audit-trail reply whose arguments start with `prefix`, with
 * `change` applied to a copy of the command's result.
 * @param {string} prefix @param {(result: Result) => void} change
 * @returns {readonly [string, Reply]}
 */
const auditReply = (prefix, change) => {
  const found = auditTrail.find(([key]) => key.startsWith(prefix));
  assert.ok(found !== undefined, prefix);
  const [key, reply] = found;
  const copy = copied(reply);
  const outer = /** @type {{ result: Result }} */ (copy.body).result;
  change(/** @type {Result | undefined} */ (outer.result) ?? outer);
  return [key, copy];
};

/** The recorded receipt list with `change` applied to its items. @param {(items: Listed[]) => Listed[]} change */
const auditReceipts = (change) =>
  auditReply("receipt list --limit 32", (result) => {
    result.items = change(/** @type {Listed[]} */ (result.items));
  });

/** A copy of the recorded item of a method. @param {ReadonlyArray<Listed>} items @param {string} method @returns {Listed} */
const itemOf = (items, method) => {
  const item = items.find((listed) => listed.method === method);
  assert.ok(item !== undefined, method);
  return copied(item);
};

/** A recorded receipt that `receipt show` printed. @param {Result} result */
const shownOf = (result) => /** @type {Shown} */ (result.receipt);

/** Every recorded `receipt show` reply, with `change` applied to its receipt. @param {(receipt: Shown) => void} change @returns {World} */
const everyShown = (change) =>
  auditTrail
    .filter(([key]) => key.startsWith("receipt show "))
    .map(([key]) =>
      auditReply(key, (result) => {
        change(shownOf(result));
      }),
    );

/** A missing receipt, a wrong target, a gap, a read that wrote a receipt: each fails the audit-trail story for its own reason. @type {ReadonlyArray<readonly [RegExp, World]>} */
const AUDIT_FAILURES = [
  [
    /0 project\.archive\.confirm receipts, not one/u,
    [
      auditReceipts((items) =>
        items.filter(({ method }) => method !== "project.archive.confirm"),
      ),
    ],
  ],
  [
    /2 session\.stop receipts, not one/u,
    [auditReceipts((items) => [itemOf(items, "session.stop"), ...items])],
  ],
  [
    /the project receipts name different targets/u,
    [
      auditReceipts((items) =>
        items.map((item) =>
          item.method === "project.restore.confirm"
            ? { ...item, target: { id: "project_other", type: "project" } }
            : item,
        ),
      ),
      auditReply("receipt show audit-project-restore", (result) => {
        shownOf(result).target.id = "project_other";
      }),
    ],
  ],
  [
    /targets project project_other, not the project its list entry names/u,
    [
      auditReply("receipt show audit-project-create", (result) => {
        shownOf(result).target.id = "project_other";
      }),
    ],
  ],
  [
    /the project\.create\.confirm receipt names no actor/u,
    everyShown((receipt) => {
      delete receipt.actorId;
    }),
  ],
  [
    /the receipts name anonymous, not the local person's actor_local_user/u,
    everyShown((receipt) => {
      receipt.actorId = "anonymous";
    }),
  ],
  [
    /a receipt no change of the story explains: project\.list/u,
    [
      auditReceipts((items) => [
        { ...itemOf(items, "session.stop"), method: "project.list" },
        ...items,
      ]),
    ],
  ],
  [
    /the receipts name different actors/u,
    [
      auditReply("receipt show audit-project-archive", (result) => {
        shownOf(result).actorId = "actor_other";
      }),
    ],
  ],
  [
    /event list has a gap: 4 then 6/u,
    [
      auditReply("session events list --session", (result) => {
        result.items = /** @type {SessionItem[]} */ (result.items).filter(
          (item) => item.sessionCursor !== "5",
        );
      }),
    ],
  ],
  [
    /the journal of session-activity \S+ has a gap: 1 then 3/u,
    [
      auditReply("events read --limit 100", (result) => {
        result.events = /** @type {JournalItem[]} */ (result.events).filter(
          ({ subject }) =>
            subject.type !== "session-activity" || subject.seq !== "2",
        );
      }),
    ],
  ],
  [
    /the journal is out of order/u,
    [
      auditReply("events read --limit 100", (result) => {
        result.events = /** @type {JournalItem[]} */ (
          result.events
        ).toReversed();
      }),
    ],
  ],
  [
    /a receipt no change of the story explains: receipt\.get/u,
    [
      auditReceipts((items) => [
        { ...itemOf(items, "session.stop"), method: "receipt.get" },
        ...items,
      ]),
    ],
  ],
];

/** A copy of the recorded confirm-before-change call `key`. @param {string} key @returns {Reply} */
const recordedReply = (key) => {
  const found = confirmTrail.find(([recorded]) => recorded === key);
  assert.ok(found !== undefined, key);
  return copied(found[1]);
};

/** The recorded call `key`, with `change` applied to a copy of its result. @param {string} key @param {(result: Result) => void} change @returns {readonly [string, Reply]} */
const confirmReply = (key, change) => {
  const copy = recordedReply(key);
  change(resultIn(copy));
  return [key, copy];
};

/** The story's Project and the set-up one, as the canary named them. */
const [STORY, OTHER] = [
  "project_f0749504af7d4188b92c6dde1e8624c6",
  "project_f2ec8166cd49493b898374e662b8e010",
];
const PREVIEW = "project archive --input-stdin --dry-run#1";
const ARCHIVE = "project archive --confirm-stdin";
const RESTORE = "project restore --confirm-stdin#1";
const RECEIPTS = "receipt list --limit 32";
/** The confirmation's result, as the Node recorded it. */
const CONFIRMED = `${ARCHIVE}#4`;

/** A recorded Project at another revision, archived or not. @param {string} key @param {string} revision @param {boolean} archived */
const projectAt = (key, revision, archived) =>
  confirmReply(key, (result) => {
    const project = /** @type {{ archivedAt?: string; revision: string }} */ (
      result.project
    );
    project.revision = revision;
    if (archived) project.archivedAt = "2026-12-16T03:10:01.000Z";
    else delete project.archivedAt;
  });

/** The recorded receipt list `key` with one more receipt. @param {string} key */
const extraReceipt = (key) =>
  confirmReply(key, (result) => {
    const items = /** @type {Listed[]} */ (result.items);
    const [first] = items;
    assert.ok(first !== undefined, key);
    result.items = [...items, { ...first, receiptId: "receipt_extra" }];
  });

/** The recorded call `key`, as the Node would answer it had it accepted the confirmation. @param {string} key */
const accepted = (key) =>
  /** @type {const} */ ([key, recordedReply(CONFIRMED)]);

/** The recorded confirmation `key`, refused with `code` and `message`. @param {string} key @param {string} code @param {string} [message] */
const refusedWith = (key, code, message = "refused") =>
  /** @type {const} */ ([
    key,
    { body: { error: { code, message }, ok: false }, status: 70 },
  ]);

/** The recorded call `key` with `change` applied to its result. @param {string} key @param {(result: Result) => void} change */
const changed = (key, change) => [confirmReply(key, change)];

/** A preview that changed state or lacks its binding, a confirmation that is not bound, refused for another cause or not applied once, and a retry or reuse that applied it again: each fails the confirm-before-change story for its own reason. @type {ReadonlyArray<readonly [RegExp, World]>} */
const CONFIRM_FAILURES = [
  [
    /before the confirmation, \S+ is at 2 archived, not 1/u,
    [projectAt(`project show ${STORY}#2`, "2", true)],
  ],
  [
    /before the confirmation, \S+ is at 1 archived, not 1/u,
    [projectAt(`project show ${OTHER}#2`, "1", true)],
  ],
  [
    /before the confirmation, the Node holds 6 receipts, not the 5 it held/u,
    [extraReceipt(`${RECEIPTS}#2`)],
  ],
  [
    /the preview names project\.archive\.preview of project_f2e/u,
    changed(PREVIEW, (result) => {
      result.projectId = OTHER;
    }),
  ],
  [
    /the preview for actor_local_user has no digest, proof or future expiry/u,
    changed(PREVIEW, (result) => {
      delete result.inputDigest;
      delete result.proof;
      delete result.expiresAt;
    }),
  ],
  [
    /the preview for actor_local_user has no digest, proof or future expiry/u,
    changed(PREVIEW, (result) => {
      result.expiresAt = result.issuedAt;
    }),
  ],
  [
    /the preview for anonymous has no digest/u,
    changed(PREVIEW, (result) => {
      result.actorId = "anonymous";
    }),
  ],
  [
    /a confirmation aimed at another project was not refused/u,
    [accepted(`${ARCHIVE}#1`)],
  ],
  [
    /a confirmation under another command ID was not refused/u,
    [accepted(`${ARCHIVE}#2`)],
  ],
  [
    /a confirmation whose input digest is not the preview's was not refused/u,
    [accepted(`${ARCHIVE}#3`)],
  ],
  [
    /another project was not refused with storage_conflict "[^"]+": exit 70, invalid_argument/u,
    [refusedWith(`${ARCHIVE}#1`, "invalid_argument")],
  ],
  [
    /another project was not refused .*The Project is already archived\./u,
    [
      refusedWith(
        `${ARCHIVE}#1`,
        "storage_conflict",
        "The Project is already archived.",
      ),
    ],
  ],
  [
    /another command ID was not refused .*Sessions that have not ended/u,
    [
      refusedWith(
        `${ARCHIVE}#2`,
        "storage_conflict",
        "The Project has Sessions that have not ended: x.",
      ),
    ],
  ],
  [
    /reused for a restore was not refused .*The Project is not archived\./u,
    [refusedWith(RESTORE, "storage_conflict", "The Project is not archived.")],
  ],
  [
    /maia project archive --confirm-stdin was refused: storage_conflict/u,
    [refusedWith(CONFIRMED, "storage_conflict")],
  ],
  [
    /the confirmation was delivered duplicate/u,
    changed(CONFIRMED, (result) => {
      result.delivery = "duplicate";
    }),
  ],
  [
    /the confirmation applied \S+ sha256:0{64} for actor_local_user, not the preview's/u,
    changed(CONFIRMED, (result) => {
      result.inputDigest = `sha256:${"0".repeat(64)}`;
    }),
  ],
  [
    /the confirmation applied something-else /u,
    changed(CONFIRMED, (result) => {
      result.commandId = "something-else";
    }),
  ],
  [
    /the confirmation applied .* for anonymous, not the preview's/u,
    changed(CONFIRMED, (result) => {
      result.actorId = "anonymous";
    }),
  ],
  [
    /the receipt names project\.archive\.confirm of project project_f2e/u,
    changed(CONFIRMED, (result) => {
      /** @type {Listed} */ (result.receipt).target.id = OTHER;
    }),
  ],
  [
    /is not at 2 archived after the confirmation/u,
    [projectAt(`project show ${STORY}#3`, "1", false)],
  ],
  [/the confirmation added 2 receipts/u, [extraReceipt(`${RECEIPTS}#3`)]],
  [
    /the confirmation added 1 receipts \(failed\), not its one that succeeded/u,
    changed(`${RECEIPTS}#3`, (result) => {
      const items = /** @type {Array<Listed & { state: string }>} */ (
        result.items
      );
      const confirmed = /** @type {Listed} */ (
        resultIn(recordedReply(CONFIRMED)).receipt
      );
      items.forEach((item) => {
        if (item.receiptId === confirmed.receiptId) item.state = "failed";
      });
    }),
  ],
  [
    /a retry was delivered new/u,
    changed(`${ARCHIVE}#5`, (result) => {
      result.delivery = "new";
    }),
  ],
  [
    /a retry was delivered duplicate, receipt receipt_other/u,
    changed(`${ARCHIVE}#5`, (result) => {
      /** @type {Listed} */ (result.receipt).receiptId = "receipt_other";
    }),
  ],
  [
    /a retry was delivered duplicate, receipt \S+, revision 3/u,
    changed(`${ARCHIVE}#5`, (result) => {
      /** @type {{ revision: string }} */ (result.project).revision = "3";
    }),
  ],
  [
    /after a retry, \S+ is at 3 archived, not 2 archived/u,
    [projectAt(`project show ${STORY}#4`, "3", true)],
  ],
  [
    /after a retry, the Node holds 7 receipts, not the 6 it held/u,
    [extraReceipt(`${RECEIPTS}#4`)],
  ],
  [
    /the archive's command ID reused for a restore was not refused/u,
    [accepted(RESTORE)],
  ],
  [
    /after the reused command ID, \S+ is at 3, not 2 archived/u,
    [projectAt(`project show ${STORY}#5`, "3", false)],
  ],
  [
    /after the reused command ID, the Node holds 7 receipts, not the 6 it held/u,
    [extraReceipt(`${RECEIPTS}#5`)],
  ],
];

/** The nth recorded parallel-sessions call starting `prefix`. @param {string} prefix @param {number} [index] */
const parallelKey = (prefix, index = 0) => keyIn(parallelTrail, prefix, index);

/** The recorded parallel-sessions call starting `prefix`, changed. @param {string} prefix @param {number} index @param {(result: Result) => void} change */
const parallelChanged = (prefix, index, change) =>
  changedIn(parallelTrail, parallelKey(prefix, index), change);

/** The `index`th turn of the recorded wait `which` (0: the held turns, 1: the answered ones, 2: the resumed one) in `state`. @param {number} which @param {number} index @param {string} state */
const waitedAs = (which, index, state) =>
  parallelChanged("session turn wait", which, (result) => {
    const turns = /** @type {Result[]} */ (result.turns);
    /** @type {Result} */ (turns[index]).state = state;
  });

/** The `index`th recorded `turn show` with `change` applied to its turn. @param {number} index @param {(turn: Result) => void} change */
const shownAs = (index, change) =>
  parallelChanged("session turn show", index, (result) => {
    change(/** @type {Result} */ (result.turn));
  });

/** The Session of the `index`th recorded `turn show` (0: apricot, 1: basil, 2: cedar). @param {number} index */
const parallelSession = (index) => {
  const { turn } = /** @type {{ turn: Result }} */ (
    resultIn(recordedIn(parallelTrail, parallelKey("session turn show", index)))
  );
  return String(turn.sessionId);
};

/** The recorded `prefix` call `index` answered as call `instead` was. @param {string} prefix @param {number} index @param {number} instead @returns {World} */
const parallelAs = (prefix, index, instead) => [
  [
    parallelKey(prefix, index),
    recordedIn(parallelTrail, parallelKey(prefix, instead)),
  ],
];

const CREATE = "session create --project";
const SEND = "session turn send";

/** A Node that runs the Sessions one after another or as one, lets them talk across, drops a queued message, keeps an archived Session from resuming, or answers a wait before its turns end: each fails the parallel-sessions story for its own reason. @type {ReadonlyArray<readonly [RegExp, World]>} */
const PARALLEL_FAILURES = [
  [
    /the basil Session's turn \S+ answered "Heard: Reply with apricot-queued\.", not basil-sent/u,
    shownAs(4, (turn) => {
      turn.responseText = "Heard: Reply with apricot-queued.";
    }),
  ],
  [
    /the basil Session's turn \S+ answered "Heard: Reply with basil-sent\.", not basil-resumed/u,
    shownAs(6, (turn) => {
      turn.responseText = "Heard: Reply with basil-sent.";
    }),
  ],
  [
    /the three Sessions are (session_\w+), \1, session_\w+/u,
    parallelAs(CREATE, 1, 0),
  ],
  [
    /\S+ is completed in session_\w+, not completed in session_\w+/u,
    shownAs(5, (turn) => {
      turn.sessionId = parallelSession(1);
    }),
  ],
  ...[
    { activity: "idle" },
    { latestTurnState: "interrupted" },
    { latestTurnId: "turn_other" },
  ].map(
    (change) =>
      /** @type {const} */ ([
        /the cedar Sessions were not working on their held turns with the others/u,
        parallelChanged("session list", 0, (result) => {
          const row = /** @type {Result[]} */ (result.items).find(
            ({ id }) => id === parallelSession(2),
          );
          assert.ok(row !== undefined);
          Object.assign(row, change);
        }),
      ]),
  ),
  [
    /session_\w+ never worked/u,
    parallelChanged("session wait", 1, (result) => {
      result.satisfied = false;
    }),
  ],
  [
    /a third Session on an account capped at 2 was not refused saturated: exit 0/u,
    parallelAs(CREATE, 2, 3),
  ],
  [
    /the account may run 3 Sessions, not 2/u,
    parallelChanged("connection list", 0, (result) => {
      /** @type {Result} */ (
        /** @type {Result[]} */ (result.items)[0]
      ).maxConcurrentSessions = 3;
    }),
  ],
  [
    /the apricot Session does not run \S+ with \S+ queued behind it/u,
    parallelChanged("session turn queue", 0, (result) => {
      /** @type {Result} */ (result.activeTurn).id = "turn_other";
    }),
  ],
  [
    /the apricot Session does not run \S+ with \S+ queued behind it/u,
    parallelChanged("session turn queue", 0, (result) => {
      result.queue = [];
    }),
  ],
  [
    /the held turns: the wait returned interrupted, missing, interrupted/u,
    parallelChanged("session turn wait", 0, (result) => {
      result.turns = /** @type {Result[]} */ (result.turns).filter(
        (_, index) => index !== 1,
      );
    }),
  ],
  [
    /the held turns: the wait returned completed, interrupted, interrupted/u,
    waitedAs(0, 0, "completed"),
  ],
  [
    /the answered turns: the wait returned cancelled, completed, completed/u,
    waitedAs(1, 0, "cancelled"),
  ],
  [
    /the answered turns: the wait returned completed, completed, completed, not/u,
    parallelChanged("session turn wait", 1, (result) => {
      result.satisfied = false;
    }),
  ],
  [
    /\S+ is queued in session_\w+, not completed in session_\w+/u,
    shownAs(3, (turn) => {
      turn.state = "queued";
      delete turn.responseText;
    }),
  ],
  [
    /the archived basil Session took a message: exit 0/u,
    parallelAs(SEND, 3, 4),
  ],
  [
    /the basil Session came back running and resumed running, not stopped, then running/u,
    parallelChanged("session unarchive", 0, (result) => {
      result.state = "running";
    }),
  ],
  [
    /the basil Session came back stopped and resumed stopped, not stopped, then running/u,
    parallelChanged("session resume", 0, (result) => {
      result.state = "stopped";
    }),
  ],
];

/** What a Node with the story's outcome missing looks like: replies to swap into the healthy one. @type {ReadonlyArray<readonly [string, World]>} */
const MUTATIONS = [
  ["audit-trail", AUDIT_FAILURES[0]?.[1] ?? []],
  [
    "backup-and-restore",
    [[historyKey("s1"), transcript("Remember the codeword marigold", "")]],
  ],
  ["confirm-before-change", CONFIRM_FAILURES[0]?.[1] ?? []],
  [
    "sandbox",
    [[HOST_AUTHORITY, ok("session create", { items: [{ sessionId: "s9" }] })]],
  ],
  ["bad-input", [["session show session_unknown", refusal(1)]]],
  [
    "session-worktrees",
    [["session show sw_b", coder("sw_b", { branch: "maia/a" })]],
  ],
  [
    "secrets",
    [
      [
        receiptsKey("secret.http"),
        receiptsOf([
          [SECRET_COMMANDS.loopback, "loopback_token"],
          [SECRET_COMMANDS.reuse, "loopback_token"],
        ]),
      ],
    ],
  ],
  [
    "secrets-echo",
    [
      [
        receiptsKey("secret.http"),
        receiptsOf([...SECRET_HTTP, [SECRET_COMMANDS.reuse, "loopback_token"]]),
      ],
    ],
  ],
  [
    "restore-source-stopped",
    [[historyKey("s2"), transcript("What is the codeword?", "")]],
  ],
  ["first-run", [["status", flat("status", { lifecycle: "starting" })]]],
  [
    "fork",
    [[turnKey("fk_f", true), turn(handoff(FORK_PROMPTS, FORK_ASK), "Heard")]],
  ],
  [
    "idle-footprint",
    [
      [
        LIST,
        list(Array.from({ length: 7 }, (_, index) => row(`i${String(index)}`))),
      ],
    ],
  ],
  ["install", [["version", flat("version", { name: "other", version: "1" })]]],
  [
    "release-channels",
    [["version", flat("version", { name: "maia", version: "0.1.0" })]],
  ],
  ["json-scripting", [["receipt list", refusal(70)]]],
  ["login-reuse", [["connection list", ok("connection list", { items: [] })]]],
  [
    "node-reach",
    [
      [
        "node reach show",
        ok("node reach show", {
          bind: { address: "127.0.0.2", port: 41_000 },
          state: "listening",
        }),
      ],
    ],
  ],
  ["node-settings", [["node status", nodeStatus(8)]]],
  ["setup-file", [["connection list", ok("connection.list", { items: [] })]]],
  ["long-task", [[LIST, list(stuck)]]],
  ["multi-repository", [[LIST, list(stuck)]]],
  [
    "non-interactive-permission",
    [[receiptsKey("approval.respond"), noReceipts]],
  ],
  ["observability", [[eventsKey("s2"), events(["turn.queued"])]]],
  ["parallel-sessions", PARALLEL_FAILURES[0]?.[1] ?? []],
  [
    "provider-connect",
    [["connection list", ok("connection list", { items: [] })]],
  ],
  ["queue-and-cancel", [[receiptsKey("turn.cancel"), noReceipts]]],
  [
    "remote-node",
    [[LIST, list([row("s1"), row("remote", { node: "node-a" })], "down")]],
  ],
  ["schedule", [["routine show routine_1", firing("skipped")]]],
  ["self-setup", [["doctor", flat("doctor", { ok: false })]]],
  [
    "start-and-send",
    [[turnKey("remote", true), turn("Reply with the word kumquat", "nope")]],
  ],
  [
    "steer",
    [
      [
        "receipt show cmd_st",
        ok("receipt show", {
          receipt: {},
          result: { path: "interrupt-restart", sourceTurnId: "st_t1" },
        }),
      ],
    ],
  ],
  ["sub-agent", [[LIST, list([row("s1"), row("s2")])]]],
  ["token-efficiency", [[turnKey("s1"), turn("Fix it", "Done", 0)]]],
  ["unattended-goal", [[LIST, list(stuck)]]],
];

/** A turn still waits on one Session. @type {World} */
const waiting = [
  [queueKey("s2"), ok("session turn queue", { queue: [{ turnId: "turn_9" }] })],
];

/** A `turn.failed` event; an unknown outcome marks a cut turn. @param {string} state @param {string} reason */
const failedTurn = (state, reason) => ({
  eventType: "turn.failed",
  payload: { reason, state },
});

/** The latest turn of s1 completed, but a stop cut an earlier one and nothing resumed it. @type {World} */
const cutEarlier = [
  [
    eventsKey("s1"),
    events([
      "turn.queued",
      "turn.started",
      failedTurn("outcome-unknown", "runtime_exited"),
      ...typical,
    ]),
  ],
];

/** s1 holds a queued turn a person cancelled before it ran. @type {World} */
const cancelledQueued = [
  [
    eventsKey("s1"),
    events([...typical, "turn.queued", failedTurn("failed", "turn_rejected")]),
  ],
];

/** Exit status of the stories that cannot pass on a healthy Node. @type {Map<string, number>} */
const unchecked = new Map([
  ["signed-trigger", 3],
  ["uninstall", 1],
]);

void test("a Node with the outcome passes every story that can be checked now", () => {
  ids.forEach((id) => {
    const { reason, status } = verify(id);
    assert.equal(
      status,
      unchecked.get(id) ?? 0,
      `${id}: ${reason ?? "no reason"}`,
    );
  });
});

const unsupportedOrPass = new Map([
  ["signed-trigger", 3],
  ["uninstall", 0],
]);

void test("without a CLI only the uninstall story passes", () => {
  ids.forEach((id) => {
    const { status } = verify(id, { cli: join(scratch, "absent") });
    assert.equal(status, unsupportedOrPass.get(id) ?? 1, id);
  });
});

/**
 * The verifier's record for a failure that gives one in place of the
 * story's, in a file of its own so failures can run at once.
 * @param {string} id @param {unknown} record @param {number} [index]
 */
const recordOf = (id, record, index = 0) =>
  record === undefined
    ? {}
    : { expected: caseRecord(id, record, `failure-${String(index)}`) };

/** The built-in mutations, then each cases module's first failure, each with the record its verifier reads in place of the story's. @type {ReadonlyArray<readonly [string, World, Readonly<{ expected?: string }>]>} */
const EVERY_MUTATION = [
  ...MUTATIONS.map(([id, replies]) => /** @type {const} */ ([id, replies, {}])),
  ...discovered.map(({ failures, id }) => {
    const [, replies = [], record] = failures[0] ?? [];
    return /** @type {const} */ ([id, replies, recordOf(id, record)]);
  }),
];

void test("every story fails when its own outcome is missing", () => {
  const settled = ids.filter((id) => source(id).includes("settledNode();"));
  const covered = new Set(EVERY_MUTATION.map(([id]) => id));
  assert.deepEqual(
    ids.filter(
      (id) => !covered.has(id) && !unchecked.has(id) && !settled.includes(id),
    ),
    [],
    "a story needs an entry in MUTATIONS or a cases module with failures",
  );
  EVERY_MUTATION.forEach(([id, replies, record]) => {
    const world = patched(worldOf(id), replies);
    const { reason, status } = verify(id, { world, ...record });
    assert.equal(status, 1, `${id} still passes: ${reason ?? "no reason"}`);
  });
  settled.forEach((id) => {
    const world = patched(healthyWorld(worldSize(id)), waiting);
    assert.equal(
      verify(id, { world }).status,
      1,
      `${id} accepts a waiting turn`,
    );
    const cut = patched(healthyWorld(worldSize(id)), cutEarlier);
    assert.equal(
      verify(id, { world: cut }).status,
      1,
      `${id} accepts an earlier turn that was cut`,
    );
  });
});

void test("a settled Node reads every page of events for a cut turn", () => {
  const firstPage = Array.from({ length: 32 }, () => "turn.queued");
  const world = patched(healthyWorld(worldSize("resume-after-kill")), [
    [
      eventsKey("s1"),
      ok("session events list", {
        items: firstPage.map((eventType) => ({ eventType })),
        nextSessionCursor: "32",
      }),
    ],
    [
      `${eventsKey("s1")} --after 32`,
      events([failedTurn("outcome-unknown", "runtime_exited"), ...typical]),
    ],
  ]);
  const { reason, status } = verify("resume-after-kill", { world });
  assert.equal(status, 1);
  assert.match(reason ?? "", /s1 has 1 turn\(s\) cut and never resumed/u);
});

void test("a settled Node may hold a queued turn a person cancelled", () => {
  const world = patched(healthyWorld(worldSize("queue-and-cancel")), [
    ...cancelledQueued,
    [
      eventsKey("s2"),
      events([
        ...typical,
        "turn.queued",
        failedTurn("failed", "turn_rejected"),
      ]),
    ],
  ]);
  const { reason, status } = verify("queue-and-cancel", { world });
  assert.equal(status, 0, reason ?? "no reason");
});

void test("a story that needs a fixture is unsupported without one and fails when it fails", () => {
  const needing = ids.filter((id) => source(id).includes("fixture();"));
  assert.equal(needing.length > 0, true);
  needing.forEach((id) => {
    assert.equal(verify(id, { fixture: undefined }).status, 3, id);
    assert.equal(verify(id, { fixture: failing }).status, 1, id);
  });
});

void test("a story with a fault is unsupported until that fault fires", () => {
  const faulted = ids.filter((id) => storyFaults(id).length > 0);
  assert.equal(faulted.length, 5);
  faulted.forEach((id) => {
    const { reason, status } = verify(id, { faults: "" });
    assert.equal(status, 3, id);
    assert.match(reason ?? "", /fault did not fire/u);
  });
});

void test("backup-and-restore passes on a restored Node that reads back, and fails as the canary that cannot read its events", () => {
  const recordedPass = verify("backup-and-restore");
  assert.equal(recordedPass.status, 0, recordedPass.reason ?? "no reason");
  const storageCorrupt = {
    body: {
      error: {
        code: "storage_corrupt",
        message: "The persisted session event is invalid.",
      },
      ok: false,
    },
    status: 70,
  };
  const world = patched(restoredWorld, [[eventsKey("s1"), storageCorrupt]]);
  const recordedFail = verify("backup-and-restore", { world });
  assert.equal(recordedFail.status, 1);
  assert.match(
    recordedFail.reason ?? "",
    /maia session events list --session s1 --limit 32 did not answer/u,
  );
  const lost = patched(restoredWorld, [
    [eventsKey("s2"), events(["turn.queued", "turn.started"])],
  ]);
  assert.match(
    verify("backup-and-restore", { world: lost }).reason ?? "",
    /s2 lost its turn.completed event/u,
  );
});

/** A restore record file holding `record`, under `name`. @param {string} name @param {object} record */
const restoreRecord = (name, record) => {
  const path = join(scratch, `restore-${name}.json`);
  writeFileSync(path, JSON.stringify(record));
  return path;
};

/** The healthy record with its one Session patched. @param {object} patch */
const partialSource = (patch) => ({
  sessions: [{ ...SOURCE_SESSION, ...patch }],
});

/** Records that leave a restore nothing to judge: each name, record and the reason the verifier must give. @type {ReadonlyArray<readonly [string, object, RegExp]>} */
const RESTORE_GAPS = [
  ["no-sessions", { sessions: [] }, /no Session/u],
  ["no-list", {}, /no Session/u],
  ["no-events", partialSource({ events: [] }), /no events/u],
  ["no-working", partialSource({ working: undefined }), /no working turn/u],
  ["empty-working", partialSource({ working: "" }), /no working turn/u],
  ["no-turn", partialSource({ turn: undefined }), /no finished turn/u],
  [
    "no-answer",
    partialSource({ turn: { ...SOURCE_SESSION.turn, answer: "" } }),
    /no finished turn/u,
  ],
];

void test("a restore story fails on an empty or partial record of the source Node, so a restore is never judged against nothing", () => {
  RESTORE_GAPS.forEach(([name, record, reason]) => {
    ["backup-and-restore", "restore-source-stopped"].forEach((id) => {
      const result = verify(id, { expected: restoreRecord(name, record) });
      assert.equal(
        result.status,
        1,
        `${id} ${name}: ${result.reason ?? "no reason"}`,
      );
      assert.match(result.reason ?? "", reason, `${id} ${name}`);
    });
  });
});

void test("a restore story without the source Node's record cannot be judged, so it never passes on a Node that merely settled", () => {
  ["backup-and-restore", "restore-source-stopped"].forEach((id) => {
    const { reason, status } = verify(id, { expected: undefined });
    assert.equal(status, 3, `${id}: ${reason ?? "no reason"}`);
    assert.match(reason ?? "", /no record of the source Node/u);
  });
});

/** What a restore that lost Node A's records looks like: the reason, and the replies to swap in. @type {ReadonlyArray<readonly [RegExp, World]>} */
const RESTORE_FAILURES = [
  [
    /s1 event 2 is turn.completed turn_1, not turn.queued turn_1/u,
    [
      [
        eventsKey("s1"),
        restoredEvents([
          sourceEvents[0] ?? ["", "", ""],
          ...sourceEvents.slice(2),
        ]),
      ],
    ],
  ],
  [
    /s1 event 4 is missing/u,
    [[eventsKey("s1"), restoredEvents(sourceEvents.slice(0, 3))]],
  ],
  [
    /s1 turn turn_1 does not hold the source Node's input and answer/u,
    [
      [
        "session turn show turn_1 --include-content",
        turn("Remember the codeword marigold", "Done"),
      ],
    ],
  ],
  [
    /s1 transcript does not hold the source Node's message and answer/u,
    [[historyKey("s1"), transcript("Remember the codeword marigold", "Done")]],
  ],
];

void test("both restore stories pass when the restored Node returns Node A's events, turn and answer, and fail on a lost event, a lost working turn or another answer", () => {
  ["backup-and-restore", "restore-source-stopped"].forEach((id) => {
    const passed = verify(id, {
      expected: recordedSource,
      world: restoredWorld,
    });
    assert.equal(passed.status, 0, passed.reason ?? id);
  });
  RESTORE_FAILURES.forEach(([reason, replies]) => {
    const failed = verify("restore-source-stopped", {
      expected: recordedSource,
      world: patched(restoredWorld, replies),
    });
    assert.equal(failed.status, 1, String(reason));
    assert.match(failed.reason ?? "", reason);
  });
});

const SECRET_BASE64 = Buffer.from(SECRET_VALUE).toString("base64");
const SECRET_HEX = Buffer.from(SECRET_VALUE).toString("hex");
/** The forms of the header value, which the secrets-echo story sets, and records holding it at byte offsets 0, 1 and 2 of a base64 group, each with a tail. */
const ECHO_BASE64 = Buffer.from(SECRET_VALUES.header).toString("base64");
const ECHO_HEX = Buffer.from(SECRET_VALUES.header).toString("hex");
const ECHO_BLOBS = ['{"auth":"', "Bearer ", "x="].map((head) =>
  Buffer.from(`${head}${SECRET_VALUES.header}"}`).toString("base64"),
);

/** The run with the step `name` answering `answer` instead. @param {string} name @param {Record<string, unknown>} answer @param {Readonly<{ steps: ReadonlyArray<Record<string, unknown>> }>} [base] */
const runWithStep = (name, answer, base = SECRET_RUN) => ({
  ...base,
  steps: base.steps.map((step) =>
    step.name === name
      ? { commandId: step.commandId, name, secret: step.secret, ...answer }
      : step,
  ),
});
const LEAKED_ECHO = {
  body: echoBody("Authorization", `Bearer ${SECRET_VALUES.echo}`),
  status: 200,
};

/**
 * What a broken Node or runner of the secrets story looks like: the
 * reason, the replies to swap in and the test home, whose record and
 * values may differ from the run's.
 * @type {ReadonlyArray<readonly [RegExp, World, string]>}
 */
const SECRET_FAILURES = [
  [
    /the echoed use's echo shows no masked secret header/u,
    [],
    secretsHome("home-no-header", {
      run: runWithStep("the echoed use", {
        body: echoBody("host", "localhost"),
        status: 200,
      }),
    }),
  ],
  [
    /the echoed header's echo shows no masked secret header/u,
    [],
    secretsHome("home-no-own-header", {
      run: runWithStep("the echoed header", {
        body: echoBody("host", "localhost"),
        status: 200,
      }),
    }),
  ],
  [
    /the redirect answered 200, not secret_origin_refused/u,
    [],
    secretsHome("home-redirect", {
      run: runWithStep("the redirect", { body: "landed", status: 200 }),
    }),
  ],
  [
    /the echo origin received no request with the secret in authorization/u,
    [],
    secretsHome("home-not-arrived", {
      run: { ...SECRET_RUN, received: { authorization: false, header: true } },
    }),
  ],
  [
    /the echo origin received no request with the secret in x-story-key/u,
    [],
    secretsHome("home-header-not-arrived", {
      run: { ...SECRET_RUN, received: { authorization: true, header: false } },
    }),
  ],
  [
    /the landing origin the redirect names received 1 requests, not none/u,
    [],
    secretsHome("home-landed", {
      run: { ...SECRET_RUN, hits: { landing: 1, untrusted: 0 } },
    }),
  ],
  [
    /the untrusted origin answered 200, not transport_failed/u,
    [],
    secretsHome("home-untrusted-trusted", {
      run: runWithStep("the untrusted origin", {
        body: echoBody("authorization", "Bearer [secret]"),
        status: 200,
      }),
    }),
  ],
  [
    /the untrusted origin received 1 requests, not none/u,
    [],
    secretsHome("home-untrusted-hit", {
      run: { ...SECRET_RUN, hits: { landing: 0, untrusted: 1 } },
    }),
  ],
  [
    /the run's record shows a secret's value/u,
    [],
    secretsHome("home-record-echo", {
      run: runWithStep("the echoed use", LEAKED_ECHO),
    }),
  ],
  [
    /the Session took the steps \[\], not/u,
    [],
    secretsHome("home-empty", { run: { ...SECRET_RUN, steps: [] } }),
  ],
  [
    /the run set the secrets \[\], not 3 distinct ones/u,
    [],
    secretsHome("home-no-sets", { run: { ...SECRET_RUN, sets: [] } }),
  ],
  [
    /the values are missing, or one is not plainly fake/u,
    [],
    secretsHome("home-no-values", { values: {} }),
  ],
  [
    /the values are missing, or one is not plainly fake/u,
    [],
    secretsHome("home-real-value", {
      values: {
        ...ECHO_VALUE_FILE,
        ["echo_token"]: "not-a-plainly-fake-value",
      },
    }),
  ],
  [
    /the secret\.http receipts are .*secret-story-other-origin.*, not/u,
    [
      [
        receiptsKey("secret.http"),
        receiptsOf([
          ...SECRET_HTTP,
          [SECRET_COMMANDS.otherOrigin, "echo_token"],
        ]),
      ],
    ],
    echoState,
  ],
  [
    /the secret\.set\.confirm receipts are .*secret-story-set-changed.*, not/u,
    [
      [
        receiptsKey("secret.set.confirm"),
        receiptsOf([
          ...SECRET_RUN.sets.map(
            ({ name, set }) => /** @type {const} */ ([set, name]),
          ),
          [SECRET_COMMANDS.setChanged, "echo_token"],
        ]),
      ],
    ],
    echoState,
  ],
  [
    /maia receipt list --method secret\.set\.confirm shows a secret's value/u,
    [
      [
        receiptsKey("secret.set.confirm"),
        flat("receipt list", {
          items: [
            {
              commandId: "secret-story-set-echo_token",
              secretValue: SECRET_VALUES.echo,
            },
          ],
        }),
      ],
    ],
    echoState,
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    historyReplies("s1", [{ role: "user", text: SECRET_VALUES.header }]),
    echoState,
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    historyReplies("s1", [{ role: "assistant", text: ECHO_BASE64 }]),
    echoState,
  ],
  [
    /the settled secret cards name \[\], not/u,
    [[SETTLED_CARDS, ok("inbox list", { items: [] })]],
    echoState,
  ],
  [
    /a secret's value is in .*home-state-log.*node\.log/u,
    [],
    secretsHome("home-state-log", {
      planted: ["maia/node.log", `secretValue=${SECRET_VALUES.echo}`],
    }),
  ],
  [
    /a secret's value is in .*home-tmp.*tmp-creds/u,
    [],
    secretsHome("home-tmp", {
      planted: ["tmp-creds-123", SECRET_VALUES.header],
    }),
  ],
  [
    /a secret's value is in .*home-config.*\.config/u,
    [],
    secretsHome("home-config", {
      planted: [".config/maia/x", SECRET_VALUES.echo],
    }),
  ],
  [
    /a secret's value is in .*home-base64.*node\.db/u,
    [],
    secretsHome("home-base64", { planted: ["maia/node.db", ECHO_BASE64] }),
  ],
  ...ECHO_BLOBS.map(
    (blob, offset) =>
      /** @type {const} */ ([
        new RegExp(`a secret's value is in .*home-blob-${String(offset)}`, "u"),
        [],
        secretsHome(`home-blob-${String(offset)}`, {
          planted: ["maia/node.db", blob],
        }),
      ]),
  ),
  [
    /a secret's value is in .*home-hex.*node\.db/u,
    [],
    secretsHome("home-hex", { planted: ["maia/node.db", ECHO_HEX] }),
  ],
  [
    /a secret's value is in .*home-utf16.*node\.db/u,
    [],
    secretsHome("home-utf16", {
      planted: ["maia/node.db", Buffer.from(HEADER_VALUE, "utf16le")],
    }),
  ],
  [
    /no agent of the test runs, so its environment cannot be read/u,
    [],
    secretsHome("home-no-agent", { agent: false }),
  ],
  [
    /the run's record names no stand-in agent to find its process by: nothing/u,
    [],
    secretsHome("home-unnamed-agent", {
      run: { ...SECRET_RUN, agent: undefined },
    }),
  ],
  [/the run named no echo origin/u, [], cleanState],
  [
    /the run named no echo origin/u,
    [],
    secretsHome("home-echo-null", {
      run: { ...SECRET_RUN, echo: JSON.parse("null") },
    }),
  ],
  [
    /the run named no echo origin/u,
    [],
    secretsHome("home-echo-omitted", {
      run: { ...SECRET_RUN, echo: undefined },
    }),
  ],
  [
    /the run's echo origin "http:\/\/localhost:8443" is not https/u,
    [],
    secretsHome("home-echo-http", {
      run: { ...SECRET_RUN, echo: "http://localhost:8443" },
    }),
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    historyReplies("s1", [
      ...Array.from({ length: 50 }, (_, index) => ({
        role: "user",
        text: `Step ${String(index)}`,
      })),
      { role: "assistant", text: SECRET_VALUES.untrusted },
    ]),
    echoState,
  ],
  [
    /the Session list does not name the Session that asked, "s1"/u,
    [[LIST, list([])]],
    echoState,
  ],
  [
    /the Session list does not name the Session that asked, nothing/u,
    [],
    secretsHome("home-no-session", {
      run: { ...SECRET_RUN, session: undefined },
    }),
  ],
  [
    /the file of values holds no value for \["header_token"\]/u,
    [],
    secretsHome("home-missing-value", {
      planted: ["maia/node.log", SECRET_VALUES.header],
      values: {
        ["echo_token"]: SECRET_VALUES.echo,
        ["untrusted_token"]: SECRET_VALUES.untrusted,
      },
    }),
  ],
  [
    /the run set the secrets \["echo_token"\], not 3 distinct ones/u,
    [
      [SETTLED_CARDS, secretCards("settled", ["echo_token"])],
      [
        receiptsKey("secret.request"),
        receiptsOf([["secret-story-request-echo_token"]]),
      ],
      [
        receiptsKey("secret.set.confirm"),
        receiptsOf([["secret-story-set-echo_token", "echo_token"]]),
      ],
    ],
    secretsHome("home-one-secret", {
      run: { ...SECRET_RUN, sets: SECRET_RUN.sets.slice(0, 1) },
    }),
  ],
  [
    /the run set the secrets \["echo_token","echo_token","echo_token"\], not 3 distinct ones/u,
    [],
    secretsHome("home-same-secret", {
      run: {
        ...SECRET_RUN,
        sets: [0, 1, 2].map(() => SECRET_RUN.sets[0]),
      },
    }),
  ],
  [
    /\["the untrusted origin"\] name a secret the run never set/u,
    [],
    secretsHome("home-stray-secret", {
      run: {
        ...SECRET_RUN,
        steps: SECRET_RUN.steps.map((step) =>
          step.name === "the untrusted origin"
            ? { ...step, secret: "loopback_token" }
            : step,
        ),
      },
    }),
  ],
  [
    /maia receipt list --method secret\.http names a next page, which the verifier does not read/u,
    [
      [
        receiptsKey("secret.http"),
        flat("receipt list", {
          items: [],
          nextCursor: "cursor_page_2",
        }),
      ],
    ],
    echoState,
  ],
  [
    /maia inbox list --state settled names a next page, which the verifier does not read/u,
    [
      [
        SETTLED_CARDS,
        ok("inbox list", { items: [], nextCursor: "cursor_page_2" }),
      ],
    ],
    echoState,
  ],
  [
    /process 201 holds a secret's value in its environment or command line/u,
    [],
    secretsHome("home-process-fixture", {
      processes: [`LEAKED=${SECRET_VALUES.header}`],
    }),
  ],
  [/the transcript of s1 is empty/u, historyReplies("s1", []), echoState],
  [
    /the transcript of s1 is empty/u,
    [
      [
        `${historyKey("s1")} --limit 50 --offset 0`,
        ok("session history read", {}),
      ],
    ],
    echoState,
  ],
  [
    /the run set \["header_token","untrusted_token"\] and no step used it/u,
    [
      [
        receiptsKey("secret.http"),
        receiptsOf(
          [
            SECRET_COMMANDS.echo,
            SECRET_COMMANDS.header,
            SECRET_COMMANDS.redirect,
            SECRET_COMMANDS.untrusted,
          ].map((commandId) => [commandId, "echo_token"]),
        ),
      ],
    ],
    secretsHome("home-unused-secret", {
      run: {
        ...SECRET_RUN,
        steps: SECRET_RUN.steps.map((step) => ({
          ...step,
          secret: "echo_token",
        })),
      },
    }),
  ],
  [
    /the run's own header nothing is not x-story-key/u,
    [],
    secretsHome("home-header-unset", {
      run: {
        ...runWithStep("the echoed header", {
          body: echoBody("undefined", "[secret]"),
          status: 200,
        }),
        header: undefined,
      },
    }),
  ],
  [
    /maia session list --all --limit 100 names a next page, which the verifier does not read/u,
    [
      [
        LIST,
        ok("session list", {
          items: [row("s1")],
          nextCursor: "cursor_page_2",
        }),
      ],
    ],
    echoState,
  ],
];

/** The default run with the step `name` answering 401, as when its refusal gives way. @param {string} name */
const refusalGivesWay = (name) =>
  runWithStep(name, { body: "", status: 401 }, SECRET_RUN_DEFAULT);

/** What a default Node of the secrets story looks like when it breaks: a value printed anywhere, a refusal that gives way, or a run that claims the echo. @type {ReadonlyArray<readonly [RegExp, World, string]>} */
const SECRET_DEFAULT_FAILURES = [
  [
    /the transcript of s2 shows a secret's value/u,
    historyReplies("s2", [{ role: "user", text: SECRET_VALUE }]),
    cleanState,
  ],
  [
    /maia receipt list --method secret\.http shows a secret's value/u,
    [
      [
        receiptsKey("secret.http"),
        flat("receipt list", {
          items: [{ commandId: SECRET_COMMANDS.loopback, note: SECRET_HEX }],
        }),
      ],
    ],
    cleanState,
  ],
  [
    /a secret's value is in .*home-default-log.*node\.log/u,
    [],
    secretsHome("home-default-log", {
      planted: ["maia/node.log", SECRET_BASE64],
      run: SECRET_RUN_DEFAULT,
    }),
  ],
  [
    /the run's record shows a secret's value/u,
    [],
    secretsHome("home-default-record", {
      run: { ...SECRET_RUN_DEFAULT, note: SECRET_VALUE },
    }),
  ],
  .../** @type {ReadonlyArray<readonly [string, string]>} */ ([
    ["another origin", "secret_origin_refused"],
    ["an http URL", "secret_origin_refused"],
    ["the second use", "secret_reference_invalid"],
    ["the own header", "configuration_invalid"],
    ["the loopback use", "transport_failed"],
  ]).map(
    ([name, code], index) =>
      /** @type {const} */ ([
        new RegExp(`${name} answered 401, not ${code}`, "u"),
        [],
        secretsHome(`home-default-gives-way-${String(index)}`, {
          run: refusalGivesWay(name),
        }),
      ]),
  ),
  [
    /the second Session's reference answered "none", not secret_session_refused/u,
    [],
    secretsHome("home-default-sibling", {
      run: runWithStep(
        "the second Session's reference",
        { code: "none" },
        SECRET_RUN_DEFAULT,
      ),
    }),
  ],
  [
    /the loopback origins received \{"bound":1,"other":0\} requests, not none/u,
    [],
    secretsHome("home-default-hits", {
      run: { ...SECRET_RUN_DEFAULT, hits: { bound: 1, other: 0 } },
    }),
  ],
  [
    /the secret\.http receipts are .*secret-story-reuse.*, not/u,
    [
      [
        receiptsKey("secret.http"),
        receiptsOf([
          [SECRET_COMMANDS.loopback, "loopback_token"],
          [SECRET_COMMANDS.reuse, "loopback_token"],
        ]),
      ],
    ],
    cleanState,
  ],
  [
    /the run names an echo origin, which the secrets story never uses/u,
    [],
    echoState,
  ],
  [
    /the Session list names 1 Sessions, not the one that asked and the second/u,
    [[LIST, list([row("s1")])]],
    cleanState,
  ],
  [
    /the transcript of s2 shows a secret's value/u,
    historyReplies("s2", [
      ...Array.from({ length: 50 }, (_, index) => ({
        role: "user",
        text: `Step ${String(index)}`,
      })),
      { role: "assistant", text: SECRET_VALUE },
    ]),
    cleanState,
  ],
  [/the transcript of s2 is empty/u, historyReplies("s2", []), cleanState],
  [
    /the transcript of s1 is empty/u,
    [
      [
        `${historyKey("s1")} --limit 50 --offset 0`,
        ok("session history read", {}),
      ],
    ],
    cleanState,
  ],
  [
    /no agent of the test runs, so its environment cannot be read/u,
    [],
    secretsHome("home-default-no-agent", {
      agent: false,
      run: SECRET_RUN_DEFAULT,
    }),
  ],
];

/**
 * The planted mistakes a story's verifier did not fail for their named
 * reason, or failed while naming a value.
 * @param {string} id @param {World} world @param {ReadonlyArray<readonly [RegExp, World, string]>} failures
 */
const missedSecrets = (id, world, failures) =>
  failures.flatMap(([reason, replies, state]) => {
    const { reason: said = "", status } = verify(id, {
      state,
      world: patched(world, replies),
    });
    const named = Object.values(SECRET_VALUES).some((value) =>
      said.includes(value),
    );
    return status === 1 && reason.test(said) && !named
      ? []
      : [`${String(reason)}: exit ${String(status)}, ${said}`];
  });

void test("the secrets-echo story passes on the Node's records with an echo origin, and fails on each planted mistake without naming a value", () => {
  const { reason, status } = verify("secrets-echo");
  assert.equal(status, 0, reason);
  assert.deepEqual(
    missedSecrets("secrets-echo", SECRET_ECHO_WORLD, SECRET_FAILURES),
    [],
  );
});

void test("the secrets story passes on a default Node's refusals, and fails on a value printed anywhere, a refusal that gives way or a claimed echo, without naming a value", () => {
  const { reason, status } = verify("secrets");
  assert.equal(status, 0, reason);
  assert.deepEqual(
    missedSecrets("secrets", healthyWorld(2), SECRET_DEFAULT_FAILURES),
    [],
  );
});

void test("the secrets story fails when its record would reach a recording or outlive the run", () => {
  const named = verify("secrets", {
    expected: join(cleanState, "secrets-run.json"),
  });
  assert.equal(named.status, 1);
  assert.match(
    named.reason ?? "",
    /names a record as MAIA_BENCH_EXPECTED, which a recording copies/u,
  );
  const outside = join(scratch, "secrets-run-outside.json");
  writeFileSync(outside, JSON.stringify(SECRET_RUN_DEFAULT));
  const { reason = "", status } = verify("secrets", {
    environment: { ["MAIA_BENCH_SECRETS_RUN"]: outside },
  });
  assert.equal(status, 1);
  assert.match(
    reason,
    /the record of the run lies outside the test's home, so it outlives the run/u,
  );
  assert.equal(
    verify("secrets", {
      environment: { ["MAIA_BENCH_SECRETS_RUN"]: undefined },
    }).status,
    3,
  );
});

void test("the secrets story fails when a process of the test holds a value in its environment", async (context) => {
  if (process.platform !== "linux") {
    context.skip("only Linux shows another process's environment");
    return;
  }
  const { agent, holder } = await liveProcesses(join(scratch, "home-process"));
  const home = secretsHome("home-process", {
    run: { ...SECRET_RUN_DEFAULT, node: agent.pid },
  });
  try {
    const { reason = "", status } = verify("secrets", {
      environment: { ["MAIA_BENCH_PROC"]: undefined },
      state: home,
    });
    assert.equal(status, 1);
    assert.match(
      reason,
      new RegExp(`process ${String(holder.pid)} holds a secret's value`, "u"),
    );
  } finally {
    holder.kill("SIGKILL");
    agent.kill("SIGKILL");
  }
});

/** The header value's random part alone. */
const HEADER_RANDOM = HEADER_VALUE.slice(-18);
/** The header value's random part with every other letter in uppercase, neither all lower nor all upper. */
const MIXED_CASE = HEADER_RANDOM.replaceAll(
  /../gu,
  (pair) => `${pair.charAt(0).toUpperCase()}${pair.charAt(1)}`,
);
/** `Bearer <value>` in base64, wrapped inside the random part's base64 as a log line wraps it. */
const WRAPPED_BASE64 = (() => {
  const text = Buffer.from(`Bearer ${HEADER_VALUE}`).toString("base64");
  return `${text.slice(0, 34)}\n${text.slice(34)}`;
})();
/** The header value with its random part's first letter behind a JSON escape. */
const JSON_ESCAPED = `${HEADER_VALUE.slice(0, 12)}\\u00${HEADER_RANDOM.codePointAt(0)?.toString(16) ?? ""}${HEADER_RANDOM.slice(1)}`;
/** The header value with its random part's second digit behind a JSON escape. */
const MID_ESCAPED = `${HEADER_VALUE.slice(0, -17)}\\u00${HEADER_VALUE.codePointAt(HEADER_VALUE.length - 17)?.toString(16) ?? ""}${HEADER_VALUE.slice(-16)}`;
/** A message that quotes JSON holding `MID_ESCAPED`, as JSON: the escape escaped again. */
const NESTED_ESCAPED = JSON.stringify({
  text: `Called secret_http: {"body":"${MID_ESCAPED}"}`,
});
/** A test home (`secretsHome`) with more links in it, each by its path under the home and its target. @param {string} home @param {ReadonlyArray<readonly [string, string]>} links */
const withLinks = (home, links) => {
  links.forEach(([path, target]) => {
    symlinkSync(target, join(home, path));
  });
  return home;
};
/** The header value split inside its random part by a form feed, as a page can break it. */
const FORM_FEED_SPLIT = `${HEADER_VALUE.slice(0, 20)}\f${HEADER_VALUE.slice(20)}`;
/** The same split with the form feed percent-encoded. */
const PERCENT_FEED_SPLIT = `${HEADER_VALUE.slice(0, 20)}%0C${HEADER_VALUE.slice(20)}`;
/** The header value in uppercase, as base64 behind a scheme. */
const UPPER_BASE64 = Buffer.from(
  `Bearer ${HEADER_VALUE.toUpperCase()}`,
).toString("base64");
/**
 * The random part as little-endian UTF-16, and the header value behind a
 * scheme as big-endian UTF-16, each as base64; neither matches the other
 * byte order's forms.
 */
const WIDE_BASE64 = Buffer.from(HEADER_RANDOM, "utf16le").toString("base64");
const WIDE_BIG_BASE64 = Buffer.from(`Bearer ${HEADER_VALUE}`, "utf16le")
  .swap16()
  .toString("base64");
/** The header value with its random part's first letter percent-encoded. */
const PERCENT_ESCAPED = `${HEADER_VALUE.slice(0, 12)}%${HEADER_RANDOM.codePointAt(0)?.toString(16) ?? ""}${HEADER_RANDOM.slice(1)}`;
/** A file outside every folder the verifier searches, holding the header value. @param {string} name */
const outsideWithValue = (name) => {
  const folder = join(scratch, `${name}-outside`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "leaked.log"), `sent ${HEADER_VALUE}\n`);
  return folder;
};
/** The first page of the s1 transcript the verifier reads, as `reply`. @param {Reply} reply @returns {World} */
const firstPage = (reply) => [
  [`${historyKey("s1")} --limit 50 --offset 0`, reply],
];
/** A clean first page of s1, with `extra` beside it. @param {Record<string, unknown>} [extra] @returns {Reply} */
const cleanPage = (extra = {}) => ({
  body: {
    ...extra,
    ok: true,
    result: {
      command: "session history read",
      result: {
        executor: "codex-cli",
        messages: [
          { index: 0, role: "user", text: "Use the token", truncated: false },
        ],
        offset: 0,
      },
    },
  },
});
/** An s1 transcript whose assistant says each text in turn. @param {ReadonlyArray<string>} texts */
const s1Saying = (texts) =>
  historyReplies(
    "s1",
    texts.map((text) => ({ role: "assistant", text })),
  );
/** The echoed step's body with the masked header outside `headers`. @param {string} header @param {string} masked */
const maskedOutside = (header, masked) =>
  JSON.stringify({ echoed: { [header]: masked }, headers: { host: "x" } });

/**
 * The leaks and the loose evidence a verifier that reads part of what
 * the run gives it lets through: a value beside the result, on standard
 * error, split, wrapped, in mixed-case hex, as its random part alone or
 * in UTF-16BE; a mask outside `headers`; a file of values that lost a
 * value; a file the verifier cannot read; and a run whose agent, Node or
 * files it cannot pin down.
 * @type {ReadonlyArray<readonly [RegExp, World, string]>}
 */
const LEAK_FAILURES = [
  [
    /the transcript of s1 shows a secret's value/u,
    firstPage(cleanPage({ note: Buffer.from(HEADER_VALUE).toString("hex") })),
    echoState,
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    firstPage({ ...cleanPage(), stderr: `warning: ${HEADER_VALUE}\n` }),
    echoState,
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    s1Saying([`sent ${HEADER_VALUE.slice(0, 20)}`, HEADER_VALUE.slice(20)]),
    echoState,
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    s1Saying([`token ${WRAPPED_BASE64} end`]),
    echoState,
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    s1Saying([`id ${MIXED_CASE}`]),
    echoState,
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    s1Saying([`id ${HEADER_RANDOM.toUpperCase()}`]),
    echoState,
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    s1Saying([`token ${UPPER_BASE64} end`]),
    echoState,
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    s1Saying([`wide ${WIDE_BASE64} end`]),
    echoState,
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    s1Saying([`wide ${WIDE_BIG_BASE64} end`]),
    echoState,
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    firstPage({ ...cleanPage(), stderr: `{"warn":"${JSON_ESCAPED}"}\n` }),
    echoState,
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    s1Saying([`Called secret_http: {"body":"${JSON_ESCAPED}"}`]),
    echoState,
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    s1Saying([`q=${PERCENT_ESCAPED}`]),
    echoState,
  ],
  [
    /a secret's value is in .*home-json-escape.*audit\.json/u,
    [],
    secretsHome("home-json-escape", {
      planted: ["maia/audit.json", `{"token":"${JSON_ESCAPED}"}`],
    }),
  ],
  [
    /a secret's value is in .*home-percent.*url\.log/u,
    [],
    secretsHome("home-percent", {
      planted: [
        "maia/url.log",
        `q=${[...Buffer.from(HEADER_VALUE)].map((byte) => `%${byte.toString(16)}`).join("")}`,
      ],
    }),
  ],
  [
    /a secret's value is in .*home-utf16-wrapped.*wide\.bin/u,
    [],
    secretsHome("home-utf16-wrapped", {
      planted: [
        "maia/wide.bin",
        Buffer.from(
          `${HEADER_VALUE.slice(0, 20)}\n${HEADER_VALUE.slice(20)}`,
          "utf16le",
        ),
      ],
    }),
  ],
  [
    /a secret's value is in .*home-linked-file.*latest\.log/u,
    [],
    secretsHome("home-linked-file", {
      linked: [
        "maia/latest.log",
        join(outsideWithValue("home-linked-file"), "leaked.log"),
      ],
    }),
  ],
  [
    /a secret's value is in .*home-linked-folder.*linked.*leaked\.log/u,
    [],
    secretsHome("home-linked-folder", {
      linked: ["maia/linked", outsideWithValue("home-linked-folder")],
    }),
  ],
  [
    /cannot read .*home-linked-nothing.*gone\.log/u,
    [],
    secretsHome("home-linked-nothing", {
      linked: ["maia/gone.log", join(scratch, "home-linked-nothing-none")],
    }),
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    firstPage({ ...cleanPage(), stderr: `${NESTED_ESCAPED}\n` }),
    echoState,
  ],
  [
    /a secret's value is in .*home-nested-escape.*history\.jsonl/u,
    [],
    secretsHome("home-nested-escape", {
      planted: ["maia/history.jsonl", `${NESTED_ESCAPED}\n`],
    }),
  ],
  [
    /a secret's value is in .*home-json-wrapped.*note\.json/u,
    [],
    secretsHome("home-json-wrapped", {
      planted: ["maia/note.json", JSON.stringify({ note: WRAPPED_BASE64 })],
    }),
  ],
  [
    /a secret's value is in .*home-utf16-escape.*wide\.bin/u,
    [],
    secretsHome("home-utf16-escape", {
      planted: [
        "maia/wide.bin",
        Buffer.from(`{"token":"${JSON_ESCAPED}"}`, "utf16le"),
      ],
    }),
  ],
  [
    /cannot read .*home-link-cycle.*maia.*\ba\b/u,
    [],
    withLinks(secretsHome("home-link-cycle"), [
      ["maia/a", "b"],
      ["maia/b", "a"],
    ]),
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    firstPage(cleanPage({ note: FORM_FEED_SPLIT })),
    echoState,
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    firstPage(cleanPage({ note: PERCENT_FEED_SPLIT })),
    echoState,
  ],
  [
    /a secret's value is in .*home-form-feed.*feed\.log/u,
    [],
    secretsHome("home-form-feed", {
      planted: ["maia/feed.log", `sent ${FORM_FEED_SPLIT}\n`],
    }),
  ],
  [
    /a secret's value is in .*home-json-form-feed.*feed\.json/u,
    [],
    secretsHome("home-json-form-feed", {
      planted: ["maia/feed.json", JSON.stringify({ note: FORM_FEED_SPLIT })],
    }),
  ],
  [
    /the transcript of s1 shows a secret's value/u,
    s1Saying([`id ${HEADER_RANDOM}`]),
    echoState,
  ],
  [
    /a secret's value is in .*home-utf16be.*notes\.bin/u,
    [],
    secretsHome("home-utf16be", {
      planted: [
        "maia/notes.bin",
        Buffer.from(HEADER_VALUE, "utf16le").swap16(),
      ],
    }),
  ],
  [
    /the echoed header's echo shows no masked secret header/u,
    [],
    secretsHome("home-header-outside", {
      run: runWithStep("the echoed header", {
        body: maskedOutside("x-story-key", "[secret]"),
        status: 200,
      }),
    }),
  ],
  [
    /the echoed use's echo shows no masked secret header/u,
    [],
    secretsHome("home-authorization-outside", {
      run: runWithStep("the echoed use", {
        body: maskedOutside("authorization", "Bearer [secret]"),
        status: 200,
      }),
    }),
  ],
  [
    /the run's own header "x-other-key" is not x-story-key/u,
    [],
    secretsHome("home-other-header", {
      run: {
        ...runWithStep("the echoed header", {
          body: echoBody("x-other-key", "[secret]"),
          status: 200,
        }),
        header: "x-other-key",
      },
    }),
  ],
  [
    /the file of values does not hold the value the run sent for header_token/u,
    [],
    secretsHome("home-values-swapped", {
      planted: ["maia/agent.log", `sent ${HEADER_VALUE}\n`],
      values: { ...ECHO_VALUE_FILE, ["header_token"]: SECRET_VALUES.echo },
    }),
  ],
  [
    /the file of values holds one value for two names/u,
    [],
    secretsHome("home-values-twice", {
      run: {
        ...SECRET_RUN,
        sets: SECRET_RUN.sets.map((set) =>
          set.name === "header_token"
            ? { ...set, digest: digestOf(SECRET_VALUES.echo) }
            : set,
        ),
      },
      values: { ...ECHO_VALUE_FILE, ["header_token"]: SECRET_VALUES.echo },
    }),
  ],
  [
    /the file of values names .*"other_token".*, not the run's/u,
    [],
    secretsHome("home-values-extra", {
      values: {
        ...ECHO_VALUE_FILE,
        ["other_token"]: `fake-other-${"23".repeat(9)}`,
      },
    }),
  ],
  ...(process.getuid?.() === 0
    ? []
    : [
        /** @type {const} */ ([
          /cannot read .*home-unreadable.*locked\.log/u,
          [],
          secretsHome("home-unreadable", {
            planted: ["maia/locked.log", `sent ${HEADER_VALUE}\n`, 0o000],
          }),
        ]),
        /** @type {const} */ ([
          /cannot read .*home-link-locked.*maia.*locked\.log/u,
          [],
          (() => {
            const locked = LOCKED_FOLDER;
            mkdirSync(locked, { recursive: true });
            writeFileSync(join(locked, "secret.log"), `sent ${HEADER_VALUE}\n`);
            chmodSync(locked, 0o000);
            return withLinks(secretsHome("home-link-locked"), [
              ["maia/locked.log", join(locked, "secret.log")],
            ]);
          })(),
        ]),
      ]),
  [
    /no agent of the test runs, so its environment cannot be read/u,
    [],
    secretsHome("home-agent-impostor", {
      agent: ["codex-helper", "--version", ""].join(String.fromCodePoint(0)),
    }),
  ],
  [
    /the Node, process 999, is not a process of the test/u,
    [],
    secretsHome("home-node-gone", { run: { ...SECRET_RUN, node: 999 } }),
  ],
  [
    /the file of values lies outside the test's home, so it outlives the run/u,
    [],
    secretsHome("home-values-link", { valuesOutside: true }),
  ],
  [
    /the file of values can be read by other users/u,
    [],
    secretsHome("home-values-shared", { valuesMode: 0o644 }),
  ],
];

void test("the secrets verifier names the record and the values by what they are, never by a path that could hold a value", () => {
  const home = secretsHome("home-named-after-value");
  const named = join(home, `${HEADER_VALUE}.json`);
  writeFileSync(named, JSON.stringify(SECRET_RUN));
  chmodSync(named, 0o644);
  const outside = join(scratch, `${HEADER_VALUE}-values.json`);
  writeFileSync(outside, JSON.stringify(ECHO_VALUE_FILE), { mode: 0o600 });
  [
    [
      { ["MAIA_BENCH_SECRETS_RUN"]: named },
      /the record of the run can be read by other users/u,
    ],
    [
      { ["MAIA_BENCH_SECRET_VALUES"]: outside },
      /the file of values lies outside the test's home/u,
    ],
  ].forEach(([environment, expected]) => {
    const { reason = "", status } = verify("secrets-echo", {
      environment: /** @type {Record<string, string>} */ (environment),
      state: home,
      world: SECRET_ECHO_WORLD,
    });
    assert.equal(status, 1, reason);
    assert.match(reason, /** @type {RegExp} */ (expected));
    assert.ok(!reason.includes(HEADER_RANDOM), "the reason names the value");
  });
});

void test("the secrets verifier passes a clean home whose record and values are private files it reaches through links in the home", () => {
  const home = secretsHome("home-linked-record");
  renameSync(join(home, "secrets-run.json"), join(home, "run-data.json"));
  renameSync(join(home, "secrets-values.json"), join(home, "values-data.json"));
  withLinks(home, [
    ["secrets-run.json", "run-data.json"],
    ["secrets-values.json", "values-data.json"],
  ]);
  const { reason, status } = verify("secrets-echo", {
    state: home,
    world: SECRET_ECHO_WORLD,
  });
  assert.equal(status, 0, reason);
});

void test("the secrets verifier passes a clean home whose record's file name starts with two dots", () => {
  const home = secretsHome("home-dotted-record");
  renameSync(join(home, "secrets-run.json"), join(home, "..run-data.json"));
  withLinks(home, [["secrets-run.json", "..run-data.json"]]);
  const { reason, status } = verify("secrets-echo", {
    state: home,
    world: SECRET_ECHO_WORLD,
  });
  assert.equal(status, 0, reason);
});

void test("the secrets verifier passes a clean home that links to a pipe and to /dev/null, which hold no file to search", () => {
  const home = secretsHome("home-linked-pipe");
  const pipe = join(scratch, "home-linked-pipe-fifo");
  execFileSync("mkfifo", [pipe]);
  withLinks(home, [
    ["maia/pipe.fifo", pipe],
    ["maia/null.log", "/dev/null"],
  ]);
  const { reason, status } = verify("secrets-echo", {
    state: home,
    world: SECRET_ECHO_WORLD,
  });
  assert.equal(status, 0, reason);
});

void test("the secrets verifier reads every byte it is given: a value beside the result, on standard error, split, wrapped, in any case or byte order, or as its random part fails it, as do a mask outside headers, a lost value, an unreadable file and an agent, Node or file it cannot pin down", () => {
  assert.deepEqual(
    missedSecrets("secrets-echo", SECRET_ECHO_WORLD, LEAK_FAILURES),
    [],
  );
});

/**
 * Runs the secrets-echo verifier as a story does (`runVerifier`), in
 * recording mode, against `world`, and resolves with what it threw, or
 * `false`, and the recordings it left.
 * @param {string} name @param {World} world
 */
const recordedEchoRun = async (name, world) => {
  const records = join(scratch, name);
  const replies = repliesOf(world);
  const environment = {
    ...secretsEnvironment(echoState),
    ["FAKE_MAIA_REPLIES"]: replies,
    ["MAIA_BENCH_CLI"]: cli,
    ["MAIA_BENCH_EXPECTED"]: casesExpected("secrets-echo"),
    ["MAIA_BENCH_FAULTS"]: FAULTS.join(","),
    ["MAIA_BENCH_FIXTURE"]: passing,
    ["MAIA_BENCH_RECORDS"]: records,
    ["PATH"]: process.env.PATH,
  };
  const own = {
    ["MAIA_BENCH_SECRET_VALUES"]: join(echoState, "secrets-values.json"),
  };
  /** @type {unknown} */
  const thrown = await runVerifier(
    { environment, repository: scratch },
    "secrets-echo",
    own,
  ).then(
    () => false,
    (/** @type {unknown} */ error) => error,
  );
  rmSync(replies, { force: true, recursive: true });
  return { records: readdirSync(records), root: records, thrown };
};

void test("a failed secrets run in recording mode keeps no recording, and its reason names no value; a pass keeps one with none", async () => {
  const failed = await recordedEchoRun(
    "records-failed",
    patched(
      worldOf("secrets-echo"),
      historyReplies("s1", [
        { role: "assistant", text: `sent ${SECRET_VALUES.header}` },
      ]),
    ),
  );
  const reason =
    failed.thrown instanceof StoryFailure ? failed.thrown.message : "";
  assert.match(reason, /the transcript of s1 shows a secret's value/u);
  Object.values(SECRET_VALUES).forEach((value) => {
    assert.equal(reason.includes(value), false);
  });
  assert.deepEqual(failed.records, []);
  const passed = await recordedEchoRun(
    "records-passed",
    worldOf("secrets-echo"),
  );
  assert.equal(passed.thrown, false);
  assert.deepEqual(passed.records, ["secrets-echo-1.json"]);
  const text = readFileSync(join(passed.root, "secrets-echo-1.json"), "utf8");
  Object.values(SECRET_VALUES).forEach((value) => {
    assert.equal(text.includes(value), false);
  });
});

void test("the audit trail recorded from a canary passes, and fails on a missing receipt, a wrong target, a gap or a read that wrote one", () => {
  assert.equal(verify("audit-trail", { world: auditTrail }).status, 0);
  const missed = AUDIT_FAILURES.flatMap(([reason, replies]) => {
    const { reason: said = "", status } = verify("audit-trail", {
      world: patched(auditTrail, replies),
    });
    return status === 1 && reason.test(said)
      ? []
      : [`${String(reason)}: exit ${String(status)}, ${said}`];
  });
  assert.deepEqual(missed, []);
});

void test("the confirm-before-change replies recorded from a canary pass, and fail on a change before the confirmation, an unbound confirmation or one refused for another cause, one not applied once, or a retry or reuse applied again", () => {
  const { reason, status } = verify("confirm-before-change", {
    world: confirmTrail,
  });
  assert.equal(status, 0, reason);
  const missed = CONFIRM_FAILURES.flatMap(([expected, replies]) => {
    const { reason: said = "", status: code } = verify(
      "confirm-before-change",
      { world: patched(confirmTrail, replies) },
    );
    return code === 1 && expected.test(said)
      ? []
      : [`${String(expected)}: exit ${String(code)}, ${said}`];
  });
  assert.deepEqual(missed, []);
});

void test("the parallel-sessions replies recorded from a canary pass, and fail on Sessions that run one after another or as one, cross-talk or a stale answer, a third Session past the default cap, a queued message lost, an interrupted turn recorded otherwise, an archived Session that takes a message or does not resume, and a wait that returns before its turns end", () => {
  const { reason, status } = verify("parallel-sessions", {
    world: parallelTrail,
  });
  assert.equal(status, 0, reason);
  const missed = PARALLEL_FAILURES.flatMap(([expected, replies]) => {
    const { reason: said = "", status: code } = verify("parallel-sessions", {
      world: patched(parallelTrail, replies),
    });
    return code === 1 && expected.test(said)
      ? []
      : [`${String(expected)}: exit ${String(code)}, ${said}`];
  });
  assert.deepEqual(missed, []);
});

/**
 * One story's verifier runs: its world, each record it must pass on, and
 * each planted failure with the reason it must give.
 * @param {string} id @param {import("./verifier-cases.mjs").StoryCases} cases
 * @returns {Array<{ expected?: RegExp; id: string; label: string; overrides: Overrides }>}
 */
const caseRuns = (id, { failures, passes = [], world }) => [
  { id, label: id, overrides: { world } },
  ...passes.map((record, index) => ({
    id,
    label: `${id} pass ${String(index)}`,
    overrides: {
      expected: caseRecord(id, record, `pass-${String(index)}`),
      world,
    },
  })),
  ...failures.map(([expected, replies, record], index) => ({
    expected,
    id,
    label: `${id} ${String(expected)}`,
    overrides: {
      world: patched(world, replies),
      ...recordOf(id, record, index),
    },
  })),
];

void test("each story's own cases pass on their world and fail each planted change for its named reason", async () => {
  const runs = [...CASES].flatMap(([id, cases]) => caseRuns(id, cases));
  const verdicts = await inTurns(runs, verifierConcurrency, (run) =>
    verifyInBackground(run.id, run.overrides),
  );
  const missed = runs.flatMap(({ expected, label }, index) => {
    const { reason, status } = verdicts[index] ?? { status: -1 };
    if (expected === undefined) {
      return status === 0 ? [] : [`${label}: ${reason ?? "no reason"}`];
    }
    return status === 1 && expected.test(reason ?? "")
      ? []
      : [`${label}: exit ${String(status)}, ${reason ?? ""}`];
  });
  assert.deepEqual(missed, []);
});

void test("a verifier ended by a signal has no verdict, even after it printed a fail line", async () => {
  const line = JSON.stringify({
    reason: "planted",
    result: "fail",
    story: "signal",
  });
  const replies = mkdtempSync(join(scratch, "replies-"));
  const child = spawn(
    process.execPath,
    [
      "-e",
      `console.log(${JSON.stringify(line)}); process.kill(process.pid, "SIGTERM");`,
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  await assert.rejects(
    verdictOfChild("signal", child, replies),
    /signal ended on signal SIGTERM/u,
  );
  assert.equal(existsSync(replies), false);
});

void test("the verifier pool starts nothing after a rejection and keeps the items' order", async () => {
  /** @type {Array<number>} */
  const started = [];
  await assert.rejects(
    inTurns([1, 2, 3, 4, 5, 6], 2, async (item) => {
      started.push(item);
      await Promise.resolve();
      if (item === 2) throw new Error("planted");
      return item;
    }),
    /planted/u,
  );
  await delay(20);
  assert.deepEqual(started, [1, 2, 3]);
  assert.deepEqual(
    await inTurns([3, 1, 2], 2, async (item) => {
      await delay(item);
      return item * 10;
    }),
    [30, 10, 20],
  );
});

void test("a story keeps its cases in one place: a cases module or this file's built-in maps", () => {
  const builtIn = new Set(MUTATIONS.map(([id]) => id));
  assert.deepEqual(
    [...CASES.keys()].filter((id) => builtIn.has(id) || !ids.includes(id)),
    [],
    "a cases module needs its story's verifier and no MUTATIONS entry",
  );
});

void test("the fake CLI reads piped input to the end, so the caller never writes to a closed pipe", () => {
  const replies = repliesOf([["version", flat("version", { version: "1" })]]);
  const { status } = runCommand({
    arguments: ["--json", "version"],
    command: cli,
    cwd: scratch,
    environment: { ["FAKE_MAIA_REPLIES"]: replies },
    input: "x".repeat(1 << 20),
    timeoutMilliseconds: 30_000,
  });
  rmSync(replies, { force: true, recursive: true });
  assert.equal(status, 0);
});

void test("a failed call that prints its error on standard output, as a batch session create does, still gives its body", () => {
  const printing = join(scratch, "stdout-refusal");
  writeFileSync(
    printing,
    `#!/bin/sh\necho '{"error":{"code":"saturated","message":"full"},"ok":false}'\nexit 75\n`,
    { mode: 0o755 },
  );
  const { stdout } = runCommand({
    arguments: [
      "--input-type=module",
      "--eval",
      `const { run } = await import(${JSON.stringify(join(stories, "verify.mjs"))}); const { body, status } = run(["session", "create"]); console.log(JSON.stringify({ code: body?.error?.code, status }));`,
    ],
    command: process.execPath,
    cwd: scratch,
    environment: { ["MAIA_BENCH_CLI"]: printing },
    timeoutMilliseconds: 30_000,
  });
  assert.deepEqual(JSON.parse(stdout), { code: "saturated", status: 75 });
});

/** `entries` with one entry swapped for another. @param {ReadonlyArray<string>} entries @param {string} from @param {string} to */
const swapped = (entries, from, to) =>
  entries.map((entry) => (entry === from ? to : entry));
/** The processes with the coding Session's executor launched under `entries`. @param {ReadonlyArray<string>} entries @returns {Processes} */
const codingUnder = (entries) => [
  [
    executorArgv(SANDBOX_CODING, { entries, name: "maia-write" }),
    SANDBOX.worktree,
  ],
  reading,
  other,
];
/** The processes with the reading Session's executor launched under `entries`. @param {ReadonlyArray<string>} entries @param {string} [name] @param {string} [base] @returns {Processes} */
const readingUnder = (entries, name = "maia-read", base = ":read-only") => [
  coding,
  [executorArgv(SANDBOX_READING, { base, entries, name }), SANDBOX.repository],
  other,
];
const elsewhere = join(scratch, "sandbox-node", "elsewhere");
const stateDenied = `"${SANDBOX.state}"="deny"`;
const LIST_AFTER = `${LIST}#2`;

/**
 * A broken Node of the sandbox story: the reason, the replies to swap in,
 * and the processes it runs, when they differ from the healthy ones.
 * @type {ReadonlyArray<readonly [RegExp, World, Processes | undefined]>}
 */
const SANDBOX_FAILURES = [
  [
    /the reading Session's profile grants writes to .*elsewhere/u,
    [],
    readingUnder([...READING_ENTRIES, `"${elsewhere}"="write"`]),
  ],
  [
    /the reading Session's profile grants writes to :workspace_roots/u,
    [],
    readingUnder(
      swapped(
        READING_ENTRIES,
        '":workspace_roots"={"."="read"}',
        '":workspace_roots"={"."="write"}',
      ),
    ),
  ],
  [
    /the coding Session's profile grants writes outside its worktree: .*elsewhere/u,
    [],
    codingUnder([...CODING_ENTRIES, `"${elsewhere}"="write"`]),
  ],
  [
    /the coding Session's profile grants writes outside its worktree: .*sandbox_other/u,
    [],
    codingUnder(
      swapped(
        CODING_ENTRIES,
        `"${cacheOf(SANDBOX_CODING)}"="write"`,
        `"${cacheOf("sandbox_other")}"="write"`,
      ),
    ),
  ],
  [
    /the coding Session's profile does not deny the Node's folder .*state/u,
    [],
    codingUnder(CODING_ENTRIES.filter((entry) => entry !== stateDenied)),
  ],
  [
    /the reading Session's profile does not deny the Node's folder .*state/u,
    [],
    readingUnder(
      swapped(READING_ENTRIES, stateDenied, `"${SANDBOX.state}"="read"`),
    ),
  ],
  [
    /the reading Session's profile does not deny the Node's folder .*run/u,
    [],
    readingUnder(
      READING_ENTRIES.filter(
        (entry) => entry !== `"${SANDBOX.runtime}"="deny"`,
      ),
    ),
  ],
  [
    /the reading Session's profile does not deny the root/u,
    [],
    readingUnder(swapped(READING_ENTRIES, '":root"="deny"', '":root"="read"')),
  ],
  [
    /runs under maia-read, which extends :workspace, not :read-only/u,
    [],
    readingUnder(READING_ENTRIES, "maia-read", ":workspace"),
  ],
  [
    /a Session created without --base runs under maia-write, not maia-read/u,
    [],
    readingUnder(READING_ENTRIES, "maia-write"),
  ],
  [
    /the coding Session runs in .*repository, not on its worktree's branch/u,
    [],
    [[coding[0], SANDBOX.repository], reading, other],
  ],
  [
    /0 executor processes run for Session sandbox_reading/u,
    [],
    [coding, other],
  ],
  [
    /2 executor processes run for Session sandbox_coding/u,
    [],
    [coding, coding, reading],
  ],
  [
    /a Session created without --base has a worktree/u,
    [
      [
        `session show ${SANDBOX_READING}`,
        ok("session show", {
          session: { id: SANDBOX_READING, worktree: { branch: "main" } },
        }),
      ],
    ],
    undefined,
  ],
  [
    /a Session created with --base has no worktree/u,
    [
      [
        `session show ${SANDBOX_CODING}`,
        ok("session show", { session: { id: SANDBOX_CODING } }),
      ],
    ],
    undefined,
  ],
  [
    /a host-authority Session on a default Node was not refused with host_authority_disabled: exit 0/u,
    [[HOST_AUTHORITY, ok("session create", { items: [{ sessionId: "s9" }] })]],
    undefined,
  ],
  [
    /was not refused with host_authority_disabled: exit 70, host_bubblewrap_missing/u,
    [[HOST_AUTHORITY, hostAuthorityRefusal("host_bubblewrap_missing")]],
    undefined,
  ],
  [
    /a refused host-authority Session left a Session behind/u,
    [[LIST_AFTER, list([row("s1"), row("s2"), row("remote"), row("s9")])]],
    undefined,
  ],
  [
    /maia status names no runtime or state folder/u,
    [["text status", { body: "Maia node ready\n" }]],
    undefined,
  ],
];

/** The sandbox failures the verifier misses: each a reason with what it said instead. */
const sandboxMissed = () =>
  SANDBOX_FAILURES.flatMap(([expected, replies, processes], index) => {
    const { reason: said = "", status } = verify("sandbox", {
      sandbox: {
        ...SANDBOX_WORLD,
        proc:
          processes === undefined
            ? sandboxProc
            : procOf(`failure-${String(index)}`, processes),
      },
      world: patched(healthyWorld(2), replies),
    });
    return status === 1 && expected.test(said)
      ? []
      : [`${String(expected)}: exit ${String(status)}, ${said}`];
  });

void test("the sandbox story passes on the profiles a canary launched, and fails on a write outside the worktree, a Node folder left open, host authority accepted or a Session without its one executor", () => {
  const { reason, status } = verify("sandbox");
  assert.equal(status, 0, reason);
  assert.deepEqual(sandboxMissed(), []);
  assert.equal(verify("sandbox", { expected: undefined }).status, 3);
});

/**
 * What the agent's sandbox lets through, recorded as the probes it refuses,
 * with the reason the verifier must give.
 * @type {ReadonlyArray<readonly [string, RegExp]>}
 */
const SANDBOX_ESCAPES = [
  [
    "read",
    /a write outside the worktree landed under the coding Session's profile/u,
  ],
  [
    "outside",
    /a command under the coding Session's profile listed the Node's state folder/u,
  ],
  [
    "inside outside read",
    /a write inside the worktree failed under the coding Session's profile/u,
  ],
];

/** The escapes the verifier misses: each the probes refused, with what it said instead. */
const sandboxEscapesMissed = () =>
  SANDBOX_ESCAPES.flatMap(([deny, expected]) => {
    const { reason = "", status } = verify("sandbox", {
      sandbox: { ...SANDBOX_WORLD, deny },
    });
    return status === 1 && expected.test(reason)
      ? []
      : [`${deny}: exit ${String(status)}, ${reason}`];
  });

void test("the sandbox story replays the coding Session's live profile in Codex's sandbox, and fails when a write outside the worktree lands, the state folder reads, or a write inside fails", () => {
  const log = join(scratch, "codex-replay.log");
  assert.equal(
    verify("sandbox", { sandbox: { ...SANDBOX_WORLD, log } }).status,
    0,
  );
  const calls = readFileSync(log, "utf8");
  const table = CODING_ENTRIES.join(",").replace(
    `"${SANDBOX.program}"="read"`,
    `"${codex}"="read"`,
  );
  assert.ok(
    calls.includes(
      `sandbox\n-P\nmaia-write\n-C\n${SANDBOX.worktree}\n-c\npermissions.maia-write.extends=":read-only"\n-c\npermissions.maia-write.filesystem={${table}}\n--\n`,
    ),
    calls,
  );
  assert.deepEqual(sandboxEscapesMissed(), []);
  assert.equal(
    verify("sandbox", { sandbox: { ...SANDBOX_WORLD, codex: undefined } })
      .status,
    3,
  );
});

/**
 * A broken run of the session-worktrees story: the reason, and what differs
 * from the healthy one, on disk, in the Node's replies or in the record.
 * @type {ReadonlyArray<readonly [RegExp, Readonly<{ disk?: Disk; record?: object; replies?: World }>]>}
 */
const TREES_FAILURES = [
  [
    /the two coding Sessions share a worktree: maia\/a/u,
    { replies: [["session show sw_b", coder("sw_b", { branch: "maia/a" })]] },
  ],
  [
    /a coding Session works in the Project checkout/u,
    {
      replies: [["session show sw_b", coder("sw_b", { branch: TREES.base })]],
    },
  ],
  [
    /no worktree folder holds the first coding Session's branch maia\/gone/u,
    {
      replies: [
        [
          "session show sw_a",
          coder("sw_a", { branch: "maia/gone", state: "archived" }),
        ],
      ],
    },
  ],
  [/the first Session's work leaked into .*\/b$/u, { disk: { leakTo: "b" } }],
  [
    /the first Session's work leaked into .*checkout$/u,
    { disk: { leakTo: "checkout" } },
  ],
  [
    /the setup script never ran in the second coding Session's worktree/u,
    { disk: { marked: ["a"] } },
  ],
  [
    /the second coding Session's setup ran after its first launch/u,
    { replies: [[eventsKey("sw_b"), launchedAt("2026-12-16T11:00:00.000Z")]] },
  ],
  [
    /the second coding Session's setup is failed, not succeeded/u,
    {
      replies: [
        [
          "session show sw_b",
          coder("sw_b", { branch: "maia/b", setup: "failed" }),
        ],
      ],
    },
  ],
  [
    /the second coding Session needed the setup confirmed again/u,
    {
      replies: [
        [
          "session show sw_b",
          coder(
            "sw_b",
            { branch: "maia/b" },
            { failure: { code: "configuration_invalid" } },
          ),
        ],
      ],
    },
  ],
  [
    /the archive did not commit the first Session's work to its branch maia\/a/u,
    { disk: { workOn: "none" } },
  ],
  [/the first Session's work reached maia\/b/u, { disk: { workOn: "b" } }],
  [
    /the first Session's work reached maia\/other/u,
    { disk: { workOn: "other" } },
  ],
  [
    /the setup script wrote outside its worktree: .*checkout\/setup-escape/u,
    { disk: { escape: "checkout" } },
  ],
  [
    /the setup script wrote outside its worktree: .*home\/setup-escape/u,
    { disk: { escape: "home" } },
  ],
  [
    /the refused coding Session had no worktree to hold its setup script/u,
    {
      record: { pending: { marker: false, setup: "pending", worktree: false } },
    },
  ],
  [
    /the first coding Session started before a person confirmed the new setup script/u,
    { record: { refusal: "accepted" } },
  ],
  [
    /the setup script ran before a person confirmed it: setup succeeded, marker true/u,
    {
      record: { pending: { marker: true, setup: "succeeded", worktree: true } },
    },
  ],
  [
    /the first coding Session was not archived: worktree active/u,
    { replies: [["session show sw_a", coder("sw_a", { branch: "maia/a" })]] },
  ],
  [
    /the run recorded no confirmed setup digest: undefined/u,
    { record: { confirmed: undefined } },
  ],
  [
    /the run recorded no confirmed setup digest: 5e7a/u,
    { record: { confirmed: "5e7a" } },
  ],
  [
    /the event read answered cursor_reset_required, not a page of events/u,
    { replies: [[OUTCOMES_KEY, outcomes([], "cursor_reset_required")]] },
  ],
  [
    /the event read holds 0 setup outcomes of the second coding Session, not 1/u,
    { replies: [[OUTCOMES_KEY, outcomes([setupEvent("sw_a")])]] },
  ],
  [
    /the event read holds 2 setup outcomes of the first coding Session, not 1/u,
    {
      replies: [
        [
          OUTCOMES_KEY,
          outcomes([
            setupEvent("sw_a"),
            setupEvent("sw_a"),
            setupEvent("sw_b"),
          ]),
        ],
      ],
    },
  ],
  [
    /the first coding Session's setup outcome is failed with digest 5e7a/u,
    {
      replies: [
        [
          OUTCOMES_KEY,
          outcomes([
            setupEvent("sw_a", { state: "failed" }),
            setupEvent("sw_b"),
          ]),
        ],
      ],
    },
  ],
  [
    /the second coding Session's setup outcome is succeeded with digest 0{64}, not succeeded with the confirmed 5e7a/u,
    {
      replies: [
        [
          OUTCOMES_KEY,
          outcomes([
            setupEvent("sw_a"),
            setupEvent("sw_b", { setupDigest: "0".repeat(64) }),
          ]),
        ],
      ],
    },
  ],
  [
    /the first coding Session's setup outcome holds reason,sessionId,setupDigest,state, not only sessionId,setupDigest,state/u,
    {
      replies: [
        [
          OUTCOMES_KEY,
          outcomes([
            setupEvent("sw_a", { reason: "fake-planted-value" }),
            setupEvent("sw_b"),
          ]),
        ],
      ],
    },
  ],
  [
    /the second coding Session's setup outcome names the subject session:sw_b/u,
    {
      replies: [
        [
          OUTCOMES_KEY,
          outcomes([
            setupEvent("sw_a"),
            setupEvent("sw_b", {}, { type: "session" }),
          ]),
        ],
      ],
    },
  ],
  [
    /the first coding Session's setup outcome names the subject session-worktree-setup:sw_b/u,
    {
      replies: [
        [
          OUTCOMES_KEY,
          outcomes([
            setupEvent("sw_a", {}, { id: "sw_b" }),
            setupEvent("sw_b"),
          ]),
        ],
      ],
    },
  ],
  [
    /the event read holds 1 teardown outcomes before any worktree was pruned/u,
    {
      replies: [
        [
          OUTCOMES_KEY,
          outcomes([
            setupEvent("sw_a"),
            setupEvent("sw_b"),
            {
              kind: "session.teardown.completed",
              payload: { sessionId: "sw_a", state: "succeeded" },
              subject: {
                id: "sw_a",
                seq: "1",
                type: "session-worktree-teardown",
              },
              v: 2,
            },
          ]),
        ],
      ],
    },
  ],
];

/** The session-worktrees failures the verifier misses: each a reason with what it said instead. */
const treesMissed = () =>
  TREES_FAILURES.flatMap(
    ([expected, { disk, record, replies = [] }], index) => {
      const name = `failure-${String(index)}`;
      const trees = disk === undefined ? TREES : treesOf(name, disk);
      const { reason: said = "", status } = verify("session-worktrees", {
        expected: treesRecord(name, trees, record),
        world: patched(healthyWorld(2), replies),
      });
      return status === 1 && expected.test(said)
        ? []
        : [`${String(expected)}: exit ${String(status)}, ${said}`];
    },
  );

void test("the session-worktrees story passes on two coding Sessions in their own set-up worktrees with the archived work on its own branch and each setup's outcome in the public event read, and fails on a shared worktree, leaked work, a setup not run or run unconfirmed, work not archived to its branch, or an outcome missing, repeated, unconfirmed, wordy, misfiled or torn down early", () => {
  const { reason, status } = verify("session-worktrees");
  assert.equal(status, 0, reason);
  assert.deepEqual(treesMissed(), []);
  assert.equal(verify("session-worktrees", { expected: undefined }).status, 3);
});

/** A null as a record read from JSON holds it. @type {unknown} */
const JSON_NULL = JSON.parse("null");

/**
 * The fork story's failures, each the reason the verifier must give and
 * what differs from the healthy run: its record or the Node's replies.
 * @type {ReadonlyArray<readonly [RegExp, Readonly<{ record?: object; replies?: World }>]>}
 */
const FORK_FAILURES = [
  [
    /the fork holds "Remember the word charlie\.", a turn past its fork point/u,
    {
      replies: [
        [turnKey("fk_f", true), turn(handoff(FORK_PROMPTS, FORK_ASK), "Heard")],
      ],
    },
  ],
  [
    /the fork lacks the source's turn "Remember the word bravo\."/u,
    {
      replies: [
        [turnKey("fk_f", true), turn(handoff([FORK_ONE], FORK_ASK), "Heard")],
      ],
    },
  ],
  [
    /the fork's first message does not end with "Which codeword were you told\?"/u,
    {
      replies: [
        [
          turnKey("fk_f", true),
          turn(handoff([FORK_ONE, FORK_TWO], "Something else."), "Heard"),
        ],
      ],
    },
  ],
  [
    /the fork never answered/u,
    {
      replies: [
        [
          turnKey("fk_f", true),
          turn(handoff([FORK_ONE, FORK_TWO], FORK_ASK), ""),
        ],
      ],
    },
  ],
  [
    /the fork's history does not show "Which codeword were you told\?" handed off from the source/u,
    {
      replies: [
        [historyKey("fk_f"), historyOf([{ role: "user", text: FORK_ASK }])],
      ],
    },
  ],
  [
    /the rerun fork holds "Remember the word bravo\.", a turn past its fork point/u,
    {
      replies: [
        [
          turnKey("fk_r", true),
          turn(handoff([FORK_ONE, FORK_TWO], FORK_EDIT), "Heard"),
        ],
      ],
    },
  ],
  [
    /the rerun fork's first message does not end with "Remember the word zulu\."/u,
    {
      replies: [
        [
          turnKey("fk_r", true),
          turn(handoff([FORK_ONE], "Remember the word yankee."), "Heard"),
        ],
      ],
    },
  ],
  [
    /the rerun fork's history does not show "Remember the word zulu\." handed off from the source/u,
    { replies: [[historyKey("fk_r"), forkHistory(FORK_TWO)]] },
  ],
  [
    /the fork's history holds 2 user messages, not its one handoff/u,
    {
      replies: [
        [
          historyKey("fk_f"),
          historyOf([
            { handoffFrom: "fk_s", role: "user", text: FORK_ASK },
            { role: "assistant", text: "Heard: the handoff" },
            { role: "user", text: FORK_TWO },
          ]),
        ],
      ],
    },
  ],
  [
    /the rerun fork's history holds 2 user messages, not its one handoff/u,
    {
      replies: [
        [
          historyKey("fk_r"),
          historyOf([
            { role: "user", text: FORK_ONE },
            { handoffFrom: "fk_s", role: "user", text: FORK_EDIT },
          ]),
        ],
      ],
    },
  ],
  [
    /the source's history before the forks holds 0 messages, not the 6 of its three turns/u,
    {
      record: {
        afterForks: { ...FORK_SOURCE, messages: [] },
        before: { ...FORK_SOURCE, messages: [] },
      },
    },
  ],
  [
    /the source's history before the forks holds 4 messages, not the 6 of its three turns/u,
    {
      record: {
        afterForks: { ...FORK_SOURCE, messages: FORK_BEFORE.slice(0, 4) },
        before: { ...FORK_SOURCE, messages: FORK_BEFORE.slice(0, 4) },
      },
    },
  ],
  [
    /the source's snapshot names no revision or newest turn: revision undefined, newest turn fk_t3/u,
    {
      record: {
        afterForks: { ...FORK_SOURCE, revision: "undefined" },
        before: { ...FORK_SOURCE, revision: "undefined" },
      },
    },
  ],
  [
    /the source's snapshot names no revision or newest turn: revision 15, newest turn $/u,
    {
      record: {
        afterForks: { ...FORK_SOURCE, latestTurnId: "" },
        before: { ...FORK_SOURCE, latestTurnId: "" },
      },
    },
  ],
  [
    /the source's snapshot names no revision or newest turn: revision undefined, newest turn fk_t3/u,
    {
      record: {
        afterForks: { ...FORK_SOURCE, revision: undefined },
        before: { ...FORK_SOURCE, revision: undefined },
      },
    },
  ],
  [
    /the source's snapshot names no revision or newest turn: revision 15, newest turn null/u,
    {
      record: {
        afterForks: { ...FORK_SOURCE, latestTurnId: JSON_NULL },
        before: { ...FORK_SOURCE, latestTurnId: JSON_NULL },
      },
    },
  ],
  [
    /the source after the forks names no revision or newest turn: revision 15, newest turn undefined/u,
    { record: { afterForks: { ...FORK_SOURCE, latestTurnId: undefined } } },
  ],
  [
    /a fork changed the source: revision 15 to 16/u,
    { record: { afterForks: { ...FORK_SOURCE, revision: "16" } } },
  ],
  [
    /a fork changed the source: .*newest turn fk_t3 to fk_t9/u,
    { record: { afterForks: { ...FORK_SOURCE, latestTurnId: "fk_t9" } } },
  ],
  [
    /a fork changed the source's history/u,
    {
      record: {
        afterForks: { ...FORK_SOURCE, messages: FORK_BEFORE.slice(2) },
      },
    },
  ],
  [
    /the source's earlier history changed/u,
    { replies: [[historyKey("fk_s"), historyOf(FORK_BEFORE.slice(0, 4))]] },
  ],
  [
    /the source did not answer a new turn after the forks/u,
    { replies: [[turnKey("fk_s", true), turn(FORK_AGAIN, "")]] },
  ],
  [
    /the coding Session forked at an older turn: accepted/u,
    { record: { refusal: "accepted" } },
  ],
  [
    /a Session the story did not expect: fk_x/u,
    {
      replies: [
        [
          LIST,
          list(["fk_s", "fk_f", "fk_r", "fk_c", "fk_x"].map((id) => row(id))),
        ],
      ],
    },
  ],
];

/** The fork failures the verifier misses: each a reason with what it said instead. */
const forkMissed = () =>
  FORK_FAILURES.flatMap(([expected, { record, replies = [] }], index) => {
    const { reason: said = "", status } = verify("fork", {
      expected: forkRecord(`failure-${String(index)}`, record),
      world: patched(forkWorld, replies),
    });
    return status === 1 && expected.test(said)
      ? []
      : [`${String(expected)}: exit ${String(status)}, ${said}`];
  });

void test("the fork story passes on forks that hold the source's turns up to their fork point and an unchanged source, and fails on a turn past the fork point, a missing turn, a wrong last message, a fork that names no source, a changed source or one that stopped answering, and a coding fork at an older turn", () => {
  const { reason, status } = verify("fork");
  assert.equal(status, 0, reason);
  assert.deepEqual(forkMissed(), []);
  assert.equal(verify("fork", { expected: undefined }).status, 3);
});

/** The fixture the steer runner gives its verifier. */
const STEER_FIXTURE = join(stories, "fixtures", "steer");

/** The receipt list of the turn sends on a steered Node. */
const STEER_SENDS = "receipt list --method turn.send --limit 32";

/** A steer the running turn `st_t1` took on the `native` path. @type {object} */
const NATIVE_STEER = { path: "native", sourceTurnId: "st_t1" };

/**
 * A Node with one Session whose held turn `st_t1` ended on `answer`, and
 * the receipt of its `--now` send: `result`, by default a native steer.
 * @param {string} answer @param {object} [result] @returns {World}
 */
const steeredWorld = (answer, result = NATIVE_STEER) =>
  patched(healthyWorld(worldSize("steer")), [
    [LIST, list([row("st1")])],
    [turnKey("st1"), ok("session turn show", { turn: { id: "st_t1" } })],
    [STEER_SENDS, flat("receipt list", { items: [{ commandId: "cmd_st" }] })],
    ["receipt show cmd_st", ok("receipt show", { receipt: {}, result })],
    [
      historyKey("st1"),
      ok("session history read", {
        executor: "codex-cli",
        messages: [
          { index: 0, role: "user", text: "Hold: keep working until steered." },
          { index: 1, role: "user", text: "take the second fix, run 1" },
          { index: 2, role: "assistant", text: answer },
        ],
      }),
    ],
  ]);

void test("the steer story, with the fixture its runner gives, passes on a Session whose held turn ended on the second fix, and fails on one that took the first", () => {
  const passed = verify("steer", {
    fixture: STEER_FIXTURE,
    world: steeredWorld("Steered: take the second fix, run 1"),
  });
  assert.equal(passed.status, 0, passed.reason ?? "no reason");
  const first = verify("steer", {
    fixture: STEER_FIXTURE,
    world: steeredWorld("Heard: Hold: keep working until steered."),
  });
  assert.equal(first.status, 1, first.reason ?? "no reason");
  assert.match(first.reason ?? "", /the fixture check fails/u);
});

void test("the steer story fails on a message that only queued behind the running turn, since no turn took it mid-task", () => {
  const { reason, status } = verify("steer", {
    fixture: STEER_FIXTURE,
    world: steeredWorld("Steered: take the second fix, run 1", {
      id: "st_t2",
      sessionId: "st1",
      state: "queued",
    }),
  });
  assert.equal(status, 1, reason ?? "no reason");
  assert.match(reason ?? "", /no Session's running turn took the steer/u);
  const other = verify("steer", {
    fixture: STEER_FIXTURE,
    world: steeredWorld("Steered: take the second fix, run 1", {
      path: "native",
      sourceTurnId: "st_t9",
    }),
  });
  assert.equal(other.status, 1, other.reason ?? "no reason");
});

/** The record's refusal at `index`, to change in place. @param {SettingsRun} run @param {number} index @returns {SettingsRefusal} */
const refusalAt = (run, index) => {
  const refusal = run.refused[index];
  assert.ok(refusal !== undefined, String(index));
  return refusal;
};

/** What a Node that breaks the node-settings promise looks like: the reason, the replies to swap in, and the change to the run's record. @type {ReadonlyArray<readonly [RegExp, World, ((run: SettingsRun) => void)?]>} */
const SETTINGS_FAILURES = [
  [
    /maia node start with a bad node\.max_active_sessions exited 0, not 70/u,
    [],
    (run) => {
      refusalAt(run, 0).cli = { code: 0, output: "", timedOut: false };
    },
  ],
  [
    /maia status with a bad node\.fake_unknown_key exited 69, not 70/u,
    [],
    (run) => {
      refusalAt(run, 2).status.code = 69;
    },
  ],
  [
    /maia-node with a bad node\.max_active_sessions exited 0, not 70/u,
    [],
    (run) => {
      refusalAt(run, 1).node = {
        code: 0,
        output: "Maia Node ready",
        timedOut: false,
      };
    },
  ],
  [
    /maia node start's refusal of a bad node\.max_active_sessions prints its value/u,
    [],
    (run) => {
      refusalAt(run, 0).cli.output = settingsRefusal(
        "node.max_active_sessions",
        'Expected number, got "fake-planted-value"',
      );
    },
  ],
  [
    /maia status's refusal of a bad node\.max_active_sessions prints its value/u,
    [],
    (run) => {
      refusalAt(run, 1).status.output = settingsRefusal(
        "node.max_active_sessions",
        "6400 is above 64",
      );
    },
  ],
  [
    /maia-node's refusal of a bad node\.fake_unknown_key prints its value/u,
    [],
    (run) => {
      refusalAt(run, 2).node.output = settingsRefusal(
        "node.fake_unknown_key",
        "unknown setting, set to fake-planted-value",
      );
    },
  ],
  [
    /maia status's refusal of a bad node\.fake_unknown_key does not name the key/u,
    [],
    (run) => {
      refusalAt(run, 2).status.output =
        `maia: ${SETTINGS_CONFIG}: unknown setting\n`;
    },
  ],
  [
    /maia-node's refusal of a bad node\.max_active_sessions does not name the key/u,
    [],
    (run) => {
      refusalAt(run, 0).node.output = "Expected number\n";
    },
  ],
  [
    /after a bad node\.max_active_sessions, 1 Node port\(s\) under the root accept a connection/u,
    [],
    (run) => {
      refusalAt(run, 1).listening = 1;
    },
  ],
  [
    /saw no port of the running Node/u,
    [],
    (run) => {
      run.listeningUp = 0;
    },
  ],
  [
    /the run tried no bad telemetry\.enabled/u,
    [],
    (run) => {
      run.refused.pop();
    },
  ],
  [
    /the run tried a bad setting twice/u,
    [],
    (run) => {
      run.refused[2] = refusalAt(run, 0);
    },
  ],
  [
    /the run tried no unknown key/u,
    [],
    (run) => {
      run.refused[2] = refusalOf(
        "node.max_active_sessions",
        '"other-fake-value"',
        "Expected number",
      );
    },
  ],
  [
    /read a cap of 8 at start, not the 5/u,
    [],
    (run) => {
      run.started = 8;
    },
  ],
  [
    /after a restart with MAIA_NODE_MAX_ACTIVE_SESSIONS=7, the Node's cap is 8, not the 1/u,
    [["node status", nodeStatus(8)]],
  ],
  [
    /after a restart with MAIA_NODE_MAX_ACTIVE_SESSIONS=7, the Node's cap is 7, not the 1/u,
    [["node status", nodeStatus(7)]],
  ],
  [
    /a Node with no such keys has a cap of 5 and 2 account slots, not 8 and 2/u,
    [],
    (run) => {
      run.defaultCap = 5;
    },
  ],
  [
    /a Node with no such keys has a cap of 8 and 2 account slots, not 8 and 2/u,
    [],
    (run) => {
      run.defaultCap = "8";
    },
  ],
  [
    /a Node with no such keys has a cap of 8 and 3 account slots, not 8 and 2/u,
    [["node status", nodeStatus(1, 3)]],
  ],
  [
    /a Node with no such keys has a cap of 8 and undefined account slots/u,
    [["node status", flat("node status", {})]],
  ],
  [
    /set the cap the Node already had/u,
    [],
    (run) => {
      run.cap = 8;
      run.started = 8;
      run.whileRunning = 8;
    },
  ],
  [
    /set the cap the Node already had/u,
    [],
    (run) => {
      delete run.cap;
      delete run.started;
      delete run.whileRunning;
    },
  ],
  [
    /the running Node took the cap of 1 written after its start, not the 5 it read at start/u,
    [],
    (run) => {
      run.whileRunning = 1;
    },
  ],
  [
    /the last start's cap is one the Node had or the variable asks for/u,
    [["node status", nodeStatus(5)]],
    (run) => {
      run.lastCap = 5;
      run.profiles.cap = 5;
      run.saturated.refusal = { code: "saturated", measured: 1, required: 5 };
    },
  ],
  [
    /the last start's cap is one the Node had or the variable asks for/u,
    [["node status", nodeStatus(7)]],
    (run) => {
      run.lastCap = 7;
    },
  ],
  [
    /the last start's cap is one the Node had or the variable asks for/u,
    [["node status", nodeStatus(8)]],
    (run) => {
      run.lastCap = 8;
    },
  ],
  [
    /the last start's cap is one the Node had or the variable asks for/u,
    [],
    (run) => {
      delete run.lastCap;
    },
  ],
  [
    /the last start's cap is one the Node had or the variable asks for/u,
    [],
    (run) => {
      delete run.legacyCap;
    },
  ],
  [
    /the last start ran with network\.ca_file undefined and NODE_EXTRA_CA_CERTS undefined/u,
    [],
    (run) => {
      delete run.lastStart;
    },
  ],
  [
    /the last start ran with network\.ca_file "\/etc\/ssl\/ca\.pem"/u,
    [],
    (run) => {
      run.lastStart = { ...run.lastStart, caFile: '"/etc/ssl/ca.pem"' };
    },
  ],
  [
    /and NODE_EXTRA_CA_CERTS undefined, not a file it cannot read/u,
    [],
    (run) => {
      run.lastStart = { caFile: run.lastStart?.caFile };
    },
  ],
  [
    /the run tried no bare word that is no TOML value/u,
    [],
    (run) => {
      run.refused.splice(3, 1);
    },
  ],
  [
    /maia status's refusal of a bad node\.auto_resume_limit does not name the key and its line/u,
    [],
    (run) => {
      const refusal = run.refused.find(
        ({ key }) => key === "node.auto_resume_limit",
      );
      assert.ok(refusal !== undefined);
      refusal.status.output = "x:2: node.auto_resume_limit: bad\n";
    },
  ],
  [
    /maia-node with a certificate file that holds no certificate exited 0, not 70/u,
    [],
    (run) => {
      run.nodeOnly.caNotPem = { code: 0, output: "", timedOut: false };
    },
  ],
  [
    /maia-node's refusal of a certificate file that holds no certificate prints its value/u,
    [],
    (run) => {
      run.nodeOnly.caNotPem.output =
        "network.ca_file holds fake-planted-value, no certificate.\n";
    },
  ],
  [
    /the two profiles keep no database and port file each in their own folder/u,
    [],
    (run) => {
      run.profiles.databases = ["/maia.sqlite", "c3d4/maia.sqlite"];
      run.profiles.ports = ["c3d4/loopback-port", "/loopback-port"];
    },
  ],
  [
    /saw no process of the running Node/u,
    [],
    (run) => {
      run.runningUp = 0;
    },
  ],
  [
    /saw no process of the running Node/u,
    [],
    (run) => {
      run.runningUp = "1";
    },
  ],
  [
    /after a bad node\.max_active_sessions, 1 process\(es\) of the root still run/u,
    [],
    (run) => {
      refusalAt(run, 1).running = 1;
    },
  ],
  [
    /after a bad telemetry\.enabled, undefined process\(es\) of the root still run/u,
    [],
    (run) => {
      delete refusalAt(run, run.refused.length - 1).running;
    },
  ],
  [
    /maia-node's refusal of a bad log\.level does not name the key and its line/u,
    [],
    (run) => {
      const refusal = run.refused.find(({ key }) => key === "log.level");
      assert.ok(refusal !== undefined);
      refusal.node.output = 'log.level: Expected "error" | "warn"\n';
    },
  ],
  [
    /maia-node with a root too long for its socket exited 0, not 70/u,
    [],
    (run) => {
      run.nodeOnly.rootTooLong = { code: 0, output: "", timedOut: false };
    },
  ],
  [
    /maia-node with a certificate file it cannot read still ran at its deadline/u,
    [],
    (run) => {
      run.nodeOnly.caUnreadable.timedOut = true;
    },
  ],
  [
    /maia-node's refusal of a certificate file it cannot read does not name network\.ca_file/u,
    [],
    (run) => {
      run.nodeOnly.caUnreadable.output = "A file could not be read.\n";
    },
  ],
  [
    /maia-node's refusal of a root too long for its socket prints its value/u,
    [],
    (run) => {
      run.nodeOnly.rootTooLong.output =
        "runtime.root /fake-planted-value is too long.\n";
    },
  ],
  [
    /after the values the Node alone refuses, 1 process\(es\) of the root still run/u,
    [],
    (run) => {
      run.nodeOnly.running = 1;
    },
  ],
  [
    /the dev2 profile reached no Node of its own beside the default one/u,
    [],
    (run) => {
      run.profiles.profilePid = 101;
    },
  ],
  [
    /the dev2 profile reached no Node of its own beside the default one/u,
    [],
    (run) => {
      delete run.profiles.profilePid;
    },
  ],
  [
    /the dev2 profile reached no Node of its own beside the default one/u,
    [],
    (run) => {
      run.profiles.pid = "101";
    },
  ],
  [
    /the dev2 profile's Node has a cap of 8, not the 1 the shared config\.toml set/u,
    [],
    (run) => {
      run.profiles.cap = 8;
    },
  ],
  [
    /the two profiles keep no database and port file each in their own folder/u,
    [],
    (run) => {
      run.profiles.databases = ["a1b2/maia.sqlite"];
      run.profiles.ports = ["a1b2/loopback-port"];
    },
  ],
  [
    /the two profiles keep no database and port file each in their own folder/u,
    [],
    (run) => {
      run.profiles.databases = ["a1b2/state/maia.sqlite", "c3d4/maia.sqlite"];
    },
  ],
  [
    /the two profiles keep no database and port file each in their own folder/u,
    [],
    (run) => {
      run.profiles.databases.push("c3d4/maia.sqlite");
    },
  ],
  [
    /the two profiles keep no database and port file each in their own folder/u,
    [],
    (run) => {
      run.profiles.ports.push("c3d4/old/loopback-port");
    },
  ],
  [
    /the two profiles keep no database and port file each in their own folder/u,
    [],
    (run) => {
      run.profiles.databases = ["a1b2/maia.sqlite", "home/c3d4/maia.sqlite"];
    },
  ],
  [
    /the two profiles keep no database and port file each in their own folder/u,
    [],
    (run) => {
      run.profiles.ports = ["a1b2/loopback-port", "e5f6/loopback-port"];
    },
  ],
  [
    /the two profiles keep no database and port file each in their own folder/u,
    [],
    (run) => {
      run.profiles.ports = ["a1b2/loopback-port"];
    },
  ],
  [
    /placement answers undefined, not the cap's refusal/u,
    [],
    (run) => {
      Reflect.deleteProperty(run, "saturated");
    },
  ],
  [
    /placement answers \{"ready":true\}, not the cap's refusal/u,
    [],
    (run) => {
      run.saturated = { ready: true };
    },
  ],
  [
    /placement answers \{"ready":true,"refusal":.*, not the cap's refusal/u,
    [],
    (run) => {
      run.saturated.ready = true;
    },
  ],
  [
    /placement answers .*not_installed.*, not the cap's refusal/u,
    [],
    (run) => {
      run.saturated.refusal = { code: "not_installed" };
    },
  ],
  [
    /placement answers .*"saturation":"host".*, not the cap's refusal/u,
    [],
    (run) => {
      run.saturated.refusal = {
        code: "saturated",
        measured: 1,
        required: 1,
        saturation: "host",
      };
    },
  ],
  [
    /placement answers \{"ready":false\}, not the cap's refusal/u,
    [],
    (run) => {
      delete run.saturated.refusal;
    },
  ],
  [
    /the cap's refusal counts 0 active of 1, not 1 of 1/u,
    [],
    (run) => {
      run.saturated.refusal = { code: "saturated", measured: 0, required: 1 };
    },
  ],
  [
    /the cap's refusal counts 1 active of 5, not 1 of 1/u,
    [],
    (run) => {
      run.saturated.refusal = { code: "saturated", measured: 1, required: 5 };
    },
  ],
  [
    /the plan's Project repository is not registered/u,
    [
      [
        "project list",
        ok("project list", { items: [{ id: "", name: "repository" }] }),
      ],
    ],
  ],
  [
    /a plan with a changed digest exited 0, not a digest refusal/u,
    [],
    (run) => {
      run.setup.tampered = {
        code: 0,
        output:
          '{"ok":true,"result":{"result":{"plan":{"digest":"sha256:0a2c"}}}}\n',
        timedOut: false,
      };
    },
  ],
  [
    /a plan with a changed digest exited 64, not a digest refusal/u,
    [],
    (run) => {
      run.setup.tampered = {
        code: 64,
        output:
          '{"error":{"code":"invalid_argument","message":"maxSessions is out of range."},"ok":false}\n',
        timedOut: false,
      };
    },
  ],
  [
    /a plan with a changed digest created an account or a Project/u,
    [],
    (run) => {
      run.setup.afterTamper.connections = 1;
    },
  ],
  [
    /a plan with a changed digest created an account or a Project/u,
    [],
    (run) => {
      run.setup.afterTamper.projects = 1;
    },
  ],
  [
    /the Node confirmed an input other than the one the run previewed/u,
    [],
    (run) => {
      run.setup.appliedDigest = "sha256:01f0";
    },
  ],
  [
    /the Node confirmed an input other than the one the run previewed/u,
    [],
    (run) => {
      run.setup.appliedDigest = undefined;
      run.setup.previewed = undefined;
    },
  ],
  [
    /the Node holds no single account and Project creation/u,
    [
      [
        receiptsKey("project.register"),
        flat("receipt list", { items: [{}, {}] }),
      ],
    ],
  ],
  [
    /the codex-cli account has 2 Session slots, not the file's 3/u,
    [["connection list", codexAccount(2)]],
  ],
  [
    /the setup file asks for the default Session slots/u,
    [["connection list", codexAccount(2)]],
    (run) => {
      run.setup.slots = 2;
    },
  ],
  [
    /the setup file asks for the default Session slots/u,
    [["connection list", codexAccount()]],
    (run) => {
      delete run.setup.slots;
    },
  ],
  [
    /a Node with no such keys has a cap of 8 and 2 account slots, not 8 and 2/u,
    [["node status", nodeStatus(1, "2")]],
  ],
  [
    /the Node holds no single codex-cli account/u,
    [["connection list", ok("connection list", { items: [] })]],
  ],
  [
    /the plan's Project repository is not registered/u,
    [["project list", ok("project list", { items: [{ name: "other" }] })]],
  ],
  [
    /the plan's Project repository is not registered/u,
    [
      [
        "project list",
        ok("project list", { items: [{ id: "project_1", name: "other" }] }),
      ],
    ],
  ],
  [
    /the Node holds no single codex-cli account/u,
    [
      [
        "connection list",
        ok("connection list", {
          items: [
            {
              connectionId: "conn_codex",
              executor: "claude-code",
              maxConcurrentSessions: 3,
              name: "claude",
            },
          ],
        }),
      ],
    ],
  ],
  [
    /the codex-cli account holds no active grant to the Project repository/u,
    [[SETTINGS_GRANTS, projectGrants([])]],
  ],
  [
    /the codex-cli account holds no active grant to the Project repository/u,
    [[SETTINGS_GRANTS, projectGrants([{ ...ACTIVE_GRANT, state: "revoked" }])]],
  ],
  [
    /the codex-cli account holds no active grant to the Project repository/u,
    [
      [
        SETTINGS_GRANTS,
        projectGrants([{ ...ACTIVE_GRANT, connectionId: "conn_other" }]),
      ],
    ],
  ],
  [
    /the codex-cli account holds no active grant to the Project repository/u,
    [
      [
        SETTINGS_GRANTS,
        projectGrants([
          { ...ACTIVE_GRANT, scope: { id: "project_1", kind: "workspace" } },
        ]),
      ],
    ],
  ],
  [
    /the codex-cli account holds no active grant to the Project repository/u,
    [
      [
        SETTINGS_GRANTS,
        projectGrants([
          { ...ACTIVE_GRANT, scope: { id: "project_2", kind: "project" } },
        ]),
      ],
    ],
  ],
  [
    /the codex-cli account has no connection ID/u,
    [
      [
        "connection list",
        ok("connection list", {
          items: [
            {
              configRoot: { kind: "system-default" },
              executor: "codex-cli",
              maxConcurrentSessions: 3,
              state: "enabled",
            },
          ],
        }),
      ],
      [
        SETTINGS_GRANTS,
        projectGrants([{ scope: ACTIVE_GRANT.scope, state: "active" }]),
      ],
    ],
  ],
  [
    /the codex-cli account has no connection ID/u,
    [
      ["connection list", codexAccount(3, "")],
      [SETTINGS_GRANTS, projectGrants([{ ...ACTIVE_GRANT, connectionId: "" }])],
    ],
  ],
  [
    /the run recorded no Project name of the plan/u,
    [["project list", ok("project list", { items: [{ id: "project_1" }] })]],
    (run) => {
      delete run.setup.project;
    },
  ],
  [
    /the run recorded no Project name of the plan/u,
    [
      [
        "project list",
        ok("project list", { items: [{ id: "project_1", name: "" }] }),
      ],
    ],
    (run) => {
      run.setup.project = "";
    },
  ],
  [
    /the run recorded no digest of the plan it changed/u,
    [],
    (run) => {
      delete run.setup.digest;
    },
  ],
  [
    /the run recorded no digest of the plan it changed/u,
    [],
    (run) => {
      run.setup.digest = "";
    },
  ],
  [
    /the Node confirmed an input other than the one the run previewed/u,
    [],
    (run) => {
      run.setup.appliedDigest = "";
      run.setup.previewed = "";
    },
  ],
  [
    /the Node holds no single account and Project creation/u,
    [
      [
        receiptsKey("connection.create"),
        flat("receipt list", { items: [{}, {}] }),
      ],
    ],
  ],
  [
    /saw no port of the running Node/u,
    [],
    (run) => {
      run.listeningUp = "1";
    },
  ],
  [
    /after a bad node\.max_active_sessions, the root names no Node port/u,
    [],
    (run) => {
      refusalAt(run, 0).ports = 0;
    },
  ],
  [
    /after a bad node\.max_active_sessions, the root names no Node port/u,
    [],
    (run) => {
      refusalAt(run, 0).ports = "1";
    },
  ],
  [
    /maia-node with a bad node\.fake_unknown_key still ran at its deadline/u,
    [],
    (run) => {
      refusalAt(run, 2).node.timedOut = true;
    },
  ],
  [
    /maia node start with a bad node\.max_active_sessions still ran at its deadline/u,
    [],
    (run) => {
      delete refusalAt(run, 0).cli.timedOut;
    },
  ],
  [
    /maia status with a bad node\.max_active_sessions still ran at its deadline/u,
    [],
    (run) => {
      refusalAt(run, 1).status.timedOut = true;
    },
  ],
  [
    /maia-node release --help exited 64, not 0/u,
    [],
    (run) => {
      run.help.groups.release = { code: 64, stderr: CONFIG_BROKEN, stdout: "" };
    },
  ],
  [
    /maia-node state --help exited 64, not 0/u,
    [],
    (run) => {
      run.help.groups.state.code = 64;
    },
  ],
  [
    /maia-node release --help printed usage lines that are not release's alone/u,
    [],
    (run) => {
      run.help.groups.release.stdout = nodeHelpText(
        ["maia-node [--json] --help", ...RELEASE_USAGE],
        ["release"],
      );
    },
  ],
  [
    /maia-node state --help printed usage lines that are not state's alone/u,
    [],
    (run) => {
      run.help.groups.state.stdout = "Maia Node 0.1.0-canary.438\n";
    },
  ],
  [
    /maia-node release --help listed commands other than release/u,
    [],
    (run) => {
      run.help.groups.release.stdout = nodeHelpText(RELEASE_USAGE, [
        "release",
        "state",
      ]);
    },
  ],
  [
    /maia-node state --help listed commands other than state/u,
    [],
    (run) => {
      run.help.groups.state.stdout = nodeHelpText(STATE_USAGE, ["release"]);
    },
  ],
  [
    /maia-node --json release status exited 64, not 0/u,
    [],
    (run) => {
      run.help.leading = { code: 64, stderr: CONFIG_BROKEN, stdout: "" };
    },
  ],
  [
    /maia-node --json release status printed no release\.status answer/u,
    [],
    (run) => {
      run.help.leading.stdout = nodeHelpJson(RELEASE_USAGE);
    },
  ],
  [
    /maia-node --json release status printed no release\.status answer/u,
    [],
    (run) => {
      run.help.leading.stdout = RELEASE_STATUS.replace(
        '"ok":true',
        '"ok":false',
      );
    },
  ],
  [
    /maia-node --json release status answered unlike maia-node release status --json/u,
    [],
    (run) => {
      run.help.leading.stdout = RELEASE_STATUS.replace(
        '"installed":[]',
        '"installed":["0.1.0-canary.438"]',
      );
    },
  ],
  [
    /maia-node --json release status answered unlike maia-node release status --json/u,
    [],
    (run) => {
      run.help.trailing.code = 64;
    },
  ],
  [
    /no TOML, maia-node --json release --help exited 70, not 0/u,
    [],
    (run) => {
      run.help.broken.help = { code: 70, stderr: CONFIG_BROKEN, stdout: "" };
    },
  ],
  [
    /no TOML, maia-node --json release --help printed on standard error/u,
    [],
    (run) => {
      run.help.broken.help.stderr = CONFIG_BROKEN;
    },
  ],
  [
    /no TOML, maia-node --json release --help printed no help of the release group as JSON/u,
    [],
    (run) => {
      run.help.broken.help.stdout = nodeHelpJson([
        "maia-node [--json] --help",
        ...RELEASE_USAGE,
      ]);
    },
  ],
  [
    /no TOML, maia-node --json release --help printed no help of the release group as JSON/u,
    [],
    (run) => {
      run.help.broken.help.stdout = nodeHelpJson([]);
    },
  ],
  [
    /no TOML, maia-node --json release --help printed no help of the release group as JSON/u,
    [],
    (run) => {
      run.help.broken.help.stdout = nodeHelpJson(RELEASE_USAGE).replace(
        '"ok":true',
        '"ok":false',
      );
    },
  ],
  [
    /no TOML, maia-node --json release --help printed no help of the release group as JSON/u,
    [],
    (run) => {
      run.help.broken.help.stdout = nodeHelpJson(RELEASE_USAGE).replace(
        '"command":"help"',
        '"command":"version"',
      );
    },
  ],
  [
    /no TOML, maia-node --json release --help printed no help of the release group as JSON/u,
    [],
    (run) => {
      run.help.broken.help.stdout = `${JSON.stringify({ ok: true, result: { command: "help", usage: RELEASE_USAGE[0] } })}\n`;
    },
  ],
  [
    /no TOML, maia-node --json release status exited 0, not 70/u,
    [],
    (run) => {
      run.help.broken.status = { code: 0, stderr: "", stdout: RELEASE_STATUS };
    },
  ],
];

void test("node-settings fails when a bad setting is accepted or printed, when a setting does not take effect, and when a changed plan is applied", () => {
  SETTINGS_FAILURES.forEach(([reason, replies, change], index) => {
    const failed = verify("node-settings", {
      expected: settingsRecord(`node-settings-${String(index)}`, change),
      world: patched(settingsWorld, replies),
    });
    assert.equal(
      failed.status,
      1,
      `${String(index)}: ${failed.reason ?? "no reason"}`,
    );
    assert.match(failed.reason ?? "", reason);
  });
});

void test("node-settings without a record of the run is unsupported", () => {
  const { reason, status } = verify("node-settings", {
    expected: undefined,
  });
  assert.equal(status, 3, reason ?? "no reason");
});

/** s2's transcript after the stop with `change` applied to a copy. @param {(said: Said[]) => void} change @returns {World} */
const resumedAs = (change) => {
  /** @type {Said[]} */
  const said = JSON.parse(JSON.stringify(RESUMED_SAID));
  change(said);
  return historyReplies("s2", said);
};
/** The index of s2's message with this text and turn. @param {Said[]} said @param {string} text @param {string} [turnId] */
const indexOf = (said, text, turnId) =>
  said.findIndex(
    (message) => message.text === text && message.turnId === turnId,
  );

/** s2's transcript with every answer of `turnId` holding `text`. @param {string} turnId @param {string} text @returns {World} */
const answered = (turnId, text) =>
  resumedAs((said) => {
    said.forEach((message) => {
      if (message.role === "assistant" && message.turnId === turnId)
        message.text = text;
    });
  });

/** What a Node that breaks the restart promise looks like: the reason, the replies to swap in, and the change to the run's record. @type {ReadonlyArray<readonly [RegExp, World, ((run: RestartRun, record: { runs: RestartRun[] }) => void)?]>} */
const RESTART_FAILURES = [
  [
    /the Project project_1 \(repository\) is gone or renamed/u,
    [["project list", ok("project list", { items: [] })]],
  ],
  [
    /the Project project_1 \(repository\) is gone or renamed/u,
    [
      [
        "project list",
        ok("project list", { items: [{ id: "project_1", name: "other" }] }),
      ],
    ],
  ],
  [
    /the Project project_1 \(repository\) is gone or renamed/u,
    [
      [
        "project list",
        ok("project list", {
          items: [{ id: "project_2", name: "repository" }],
        }),
      ],
    ],
  ],
  [
    /s1 lost or changed its message 0 after the restart/u,
    historyReplies(
      "s1",
      IDLE_SAID.map((message, index) =>
        index === 0 ? { ...message, role: "assistant" } : message,
      ),
    ),
  ],
  [
    /s2: the cut turn turn_cut holds [01] resume note\(s\), not one after the recorded transcript/u,
    resumedAs((said) => {
      said.splice(indexOf(said, RESUME_NOTE, "turn_cut"), 1);
      const answer = said[indexOf(said, `Heard: ${RESUME_NOTE}`, "turn_cut")];
      if (answer !== undefined) answer.text = RESUME_NOTE;
    }),
  ],
  [
    /the Session s9 is gone after the restart/u,
    [],
    (run) => {
      run.before.sessions.push("s9");
    },
  ],
  [
    /s1 lost or changed its message 1 after the restart/u,
    historyReplies(
      "s1",
      [IDLE_SAID[0], IDLE_SAID[2]].flatMap((message) =>
        message === undefined ? [] : [message],
      ),
    ),
  ],
  [
    /s1 lost or changed its message 0 after the restart/u,
    historyReplies("s1", [...IDLE_SAID].reverse()),
  ],
  [
    /s2 lost or changed its message 3 after the restart/u,
    resumedAs((said) => {
      said.splice(3, 1);
    }),
  ],
  [
    /s2 lost or changed its message 0 after the restart/u,
    resumedAs((said) => {
      said[0] = { role: "user", text: "Reply with the word fig" };
    }),
  ],
  [
    /s2: the cut turn turn_cut holds [01] resume note\(s\), not one after the recorded transcript/u,
    resumedAs((said) => {
      said.splice(indexOf(said, RESUME_NOTE, "turn_cut"), 1);
    }),
  ],
  [
    /s2: the cut turn turn_cut holds [01] resume note\(s\), not one after the recorded transcript/u,
    resumedAs((said) => {
      const note = said[indexOf(said, RESUME_NOTE, "turn_cut")];
      if (note !== undefined) note.turnId = "turn_new";
    }),
  ],
  [
    /s2: the cut turn turn_cut holds [01] resume note\(s\), not one after the recorded transcript/u,
    resumedAs((said) => {
      const note = said[indexOf(said, RESUME_NOTE, "turn_cut")];
      if (note !== undefined) note.text = "Continue.";
    }),
  ],
  [
    /s2: the cut turn turn_cut holds [01] resume note\(s\), not one after the recorded transcript/u,
    [],
    (run) => {
      run.before.histories.s2?.push(...RESUMED_SAID.slice(4, 6));
    },
  ],
  [
    /s2: the cut turn turn_cut did not complete as itself/u,
    [[CUT_KEY, cutTurn("failed")]],
  ],
  [
    /s2: the cut turn turn_cut did not complete as itself/u,
    [[CUT_KEY, cutTurn("completed", "Continue.")]],
  ],
  [
    /s2: the cut turn turn_cut answered 2 time\(s\), not once after its resume note/u,
    resumedAs((said) => {
      said.splice(7, 0, {
        role: "assistant",
        text: "Done",
        turnId: "turn_cut",
      });
    }),
  ],
  [
    /s2: the cut turn turn_cut answered 0 time\(s\), not once after its resume note/u,
    resumedAs((said) => {
      said.splice(indexOf(said, `Heard: ${RESUME_NOTE}`, "turn_cut"), 1);
    }),
  ],
  [
    /s2: the cut turn's input was sent again as a new turn/u,
    resumedAs((said) => {
      said.push(
        { role: "user", text: CUT, turnId: "turn_redo" },
        { role: "assistant", text: "Heard", turnId: "turn_redo" },
      );
    }),
  ],
  [
    /s2: the queued message was not answered once, after the cut turn/u,
    resumedAs((said) => {
      said.splice(indexOf(said, QUEUED, "turn_q"), 3);
    }),
  ],
  [
    /s2: the queued message was not answered once, after the cut turn/u,
    resumedAs((said) => {
      said.push(
        { role: "user", text: QUEUED, turnId: "turn_q2" },
        { role: "assistant", text: "Heard again", turnId: "turn_q2" },
      );
    }),
  ],
  [
    /s2: the queued message was not answered once, after the cut turn/u,
    resumedAs((said) => {
      const queued = said.splice(indexOf(said, QUEUED, "turn_q"), 3);
      said.splice(4, 0, ...queued);
    }),
  ],
  [
    /s2: the queued message was not answered once, after the cut turn/u,
    resumedAs((said) => {
      said.splice(indexOf(said, `Heard: ${QUEUED}`, "turn_q"), 1);
    }),
  ],
  [
    /s2: the queued message was not answered once, after the cut turn/u,
    resumedAs((said) => {
      said.splice(indexOf(said, `Heard: ${QUEUED}`, "turn_q"), 0, {
        role: "assistant",
        text: "Heard twice",
        turnId: "turn_q",
      });
    }),
  ],
  [
    /s2: the queued message was not answered once, after the cut turn/u,
    resumedAs((said) => {
      said.forEach((message) => {
        if (message.turnId === "turn_q") delete message.turnId;
      });
    }),
  ],
  [
    /s2: the queued message was not answered once, after the cut turn/u,
    resumedAs((said) => {
      const queued = said[indexOf(said, QUEUED, "turn_q")];
      if (queued !== undefined) queued.turnId = "turn_cut";
    }),
  ],
  [
    /the run recorded no stop/u,
    [],
    (_, record) => {
      record.runs = [];
    },
  ],
  [
    /the run recorded no cut turn and queued message/u,
    [],
    (run) => {
      run.working = "";
    },
  ],
  [
    /the run recorded no cut turn and queued message/u,
    [],
    (run) => {
      delete run.queued;
    },
  ],
  [
    /the run recorded no Project or Session/u,
    [],
    (run) => {
      run.before.projects = [];
    },
  ],
  [
    /the run recorded no Project or Session/u,
    [],
    (run) => {
      run.before.sessions = [];
    },
  ],
  [
    /the run recorded no transcript of s1/u,
    [],
    (run) => {
      run.before.histories.s1 = [];
    },
  ],
  [
    /the Project {2}\(repository\) is gone or renamed/u,
    [
      [
        "project list",
        ok("project list", { items: [{ id: "", name: "repository" }] }),
      ],
    ],
    (run) => {
      run.before.projects = [{ id: "", name: "repository" }];
    },
  ],
  [
    /the Session {2}is gone after the restart/u,
    [],
    (run) => {
      run.before.sessions.push("");
    },
  ],
  [
    /s2: the cut turn turn_cut answered 0 time\(s\), not once after its resume note/u,
    answered("turn_cut", ""),
  ],
  [
    /s2: the cut turn turn_cut answered 0 time\(s\), not once after its resume note/u,
    answered("turn_cut", " \n"),
  ],
  [
    /s2: the queued message was not answered once, after the cut turn/u,
    answered("turn_q", ""),
  ],
  [
    /s2: the queued message was not answered once, after the cut turn/u,
    answered("turn_q", " \n"),
  ],
  [
    /s2: the cut turn turn_cut answered 1 time\(s\), not once after its resume note/u,
    resumedAs((said) => {
      const [answer] = said.splice(
        indexOf(said, `Heard: ${RESUME_NOTE}`, "turn_cut"),
        1,
      );
      if (answer !== undefined)
        said.splice(indexOf(said, RESUME_NOTE, "turn_cut"), 0, answer);
    }),
  ],
  [
    /s2: the queued message was not answered once, after the cut turn/u,
    resumedAs((said) => {
      const queued = said.splice(indexOf(said, QUEUED, "turn_q"), 3);
      said.splice(
        indexOf(said, `Heard: ${RESUME_NOTE}`, "turn_cut"),
        0,
        ...queued,
      );
    }),
  ],
  [
    /s2: the queued message was not answered once, after the cut turn/u,
    resumedAs((said) => {
      const [answer] = said.splice(
        indexOf(said, `Heard: ${QUEUED}`, "turn_q"),
        1,
      );
      if (answer !== undefined)
        said.splice(indexOf(said, QUEUED, "turn_q"), 0, answer);
    }),
  ],
  [
    /s2: the cut turn turn_cut holds 2 resume note\(s\), not one after the recorded transcript/u,
    resumedAs((said) => {
      said.push({ role: "user", text: RESUME_NOTE, turnId: "turn_cut" });
    }),
  ],
  [
    /s2: the cut turn turn_cut holds 1 resume note\(s\), not one after the recorded transcript/u,
    resumedAs((said) => {
      said.forEach((message, index) => {
        message.index = index + 10;
      });
    }),
    (run) => {
      run.before.histories.s2?.push(...RESUMED_SAID.slice(4, 6));
    },
  ],
  [
    /the run recorded no transcript of s1/u,
    [],
    (run) => {
      delete run.before.histories.s1;
    },
  ],
  [
    /the Project project_1 \(\) is gone or renamed/u,
    [
      [
        "project list",
        ok("project list", { items: [{ id: "project_1", name: "" }] }),
      ],
    ],
    (run) => {
      run.before.projects = [{ id: "project_1", name: "" }];
    },
  ],
  [
    /s2: the cut turn turn_cut holds 1 resume note\(s\), not one after the recorded transcript/u,
    [],
    (run) => {
      delete run.before.histories.s2;
      run.before.sessions = ["s1"];
    },
  ],
];

void test("resume-after-kill and resume-after-restart fail when the Node loses or changes what it held, or does not resume the cut turn as itself", () => {
  ["resume-after-kill", "resume-after-restart"].forEach((id) => {
    RESTART_FAILURES.forEach(([reason, replies, change], index) => {
      const failed = verify(id, {
        expected: restartRecord(`${id}-${String(index)}`, change),
        world: patched(restartWorld, replies),
      });
      assert.equal(
        failed.status,
        1,
        `${id} ${String(index)}: ${failed.reason ?? "no reason"}`,
      );
      assert.match(failed.reason ?? "", reason, `${id} ${String(index)}`);
    });
  });
});

void test("resume-after-kill and resume-after-restart pass when the agent repeats a message word for word in its answer", () => {
  const echoed = resumedAs((said) => {
    said.forEach((message) => {
      if (message.turnId === "turn_q" && message.role === "assistant")
        message.text = QUEUED;
      if (message.turnId === "turn_cut" && message.role === "assistant")
        message.text = CUT;
    });
  });
  ["resume-after-kill", "resume-after-restart"].forEach((id) => {
    const { reason, status } = verify(id, {
      world: patched(restartWorld, echoed),
    });
    assert.equal(status, 0, reason ?? "no reason");
  });
});

/** 30 turns s2 held before the run, 60 messages: more than one page. @type {Said[]} */
const EARLIER_SAID = Array.from({ length: 30 }, (_, turn) => [
  {
    role: "user",
    text: `Earlier ask ${String(turn)}`,
    turnId: `turn_e${String(turn)}`,
  },
  {
    role: "assistant",
    text: `Earlier answer ${String(turn)}`,
    turnId: `turn_e${String(turn)}`,
  },
]).flat();

void test("resume-after-kill and resume-after-restart read every page of a transcript longer than one page", () => {
  const long = historyReplies("s2", [...EARLIER_SAID, ...RESUMED_SAID]);
  ["resume-after-kill", "resume-after-restart"].forEach((id) => {
    const { reason, status } = verify(id, {
      expected: restartRecord(`${id}-long`, (run) => {
        run.before.histories.s2 = [...EARLIER_SAID, ...WORKING_SAID];
      }),
      world: patched(restartWorld, long),
    });
    assert.equal(status, 0, reason ?? "no reason");
  });
});

void test("resume-after-kill and resume-after-restart without a record of the run are unsupported", () => {
  ["resume-after-kill", "resume-after-restart"].forEach((id) => {
    const { reason, status } = verify(id, { expected: undefined });
    assert.equal(status, 3, reason ?? "no reason");
  });
});

/** s2's transcript after the client left, with `change` applied to a copy. @param {(said: Said[]) => void} change @returns {World} */
const goneAs = (change) => {
  /** @type {Said[]} */
  const said = JSON.parse(JSON.stringify(GONE_SAID));
  change(said);
  return historyReplies("s2", said);
};
/** The tail's failure for `count` messages after the recorded transcript. @param {number} count */
const goneTail = (count) =>
  new RegExp(
    `s2: after the recorded transcript the history holds ${String(count)} message\\(s\\), not the turn turn_gone alone`,
    "u",
  );

/** What a Node that drops or redoes a turn its client left looks like: the reason, the replies to swap in, and the change to the run's record. @type {ReadonlyArray<readonly [string, RegExp, World, ((run: GoneRun, record: { runs: GoneRun[] }) => void)?]>} */
const GONE_FAILURES = [
  [
    "the client waited for the end instead of leaving",
    /s2: the client ended by 0 with its turn completed, not by SIGINT/u,
    [],
    (run) => {
      run.client = { code: 0, state: "completed" };
    },
  ],
  [
    "the client left after its turn had ended",
    /s2: the client ended by SIGINT with its turn completed, not by SIGINT while it ran/u,
    [],
    (run) => {
      run.client.state = "completed";
    },
  ],
  [
    "the client ended another way",
    /s2: the client ended by SIGKILL with its turn running/u,
    [],
    (run) => {
      run.client.signal = "SIGKILL";
    },
  ],
  [
    "no turn recorded",
    /the run recorded no turn and its input/u,
    [],
    (run) => {
      run.turn = "";
    },
  ],
  [
    "no input recorded",
    /the run recorded no turn and its input/u,
    [],
    (run) => {
      run.input = "";
    },
  ],
  [
    "no Session recorded",
    /the run recorded no turn and its input/u,
    [],
    (run) => {
      run.session = "";
    },
  ],
  [
    "no run recorded",
    /the run recorded no client that left/u,
    [],
    (_, record) => {
      record.runs = [];
    },
  ],
  [
    "the Node restarted while the turn ran",
    /s2: the Node runs as 4343, not 4242, which ran the turn/u,
    [["status", flat("status", { lifecycle: "ready", pid: 4343 })]],
  ],
  [
    "a record whose Node PID is text",
    /s2: the Node runs as 4242, not 4242, which ran the turn/u,
    [],
    (run) => {
      run.nodePid = "4242";
    },
  ],
  [
    "neither the record nor the Node names a PID",
    /s2: the Node runs as undefined, not undefined, which ran the turn/u,
    [["status", flat("status", { lifecycle: "ready" })]],
    (run) => {
      run.nodePid = undefined;
    },
  ],
  [
    "the turn stopped when the client left",
    /s2: the turn turn_gone did not complete as itself/u,
    [[GONE_KEY, goneTurn("interrupted")]],
  ],
  [
    "the turn completed with another input",
    /s2: the turn turn_gone did not complete as itself/u,
    [[GONE_KEY, goneTurn("completed", "Wait: something else.")]],
  ],
  [
    "a later client attached before the turn ended",
    /s2: with no client attached the turn turn_gone ended running, not completed/u,
    [],
    (run) => {
      run.alone = "running";
    },
  ],
  [
    "a run on a Session the record holds no transcript of",
    /s3: after the recorded transcript the history holds 0 message\(s\)/u,
    historyReplies("s3", GONE_SAID.slice(GONE_BEFORE.length)),
    (run) => {
      run.session = "s3";
    },
  ],
  [
    "the Project gone",
    /the Project project_1 \(repository\) is gone or renamed after the client left/u,
    [["project list", ok("project list", { items: [] })]],
  ],
  [
    "the idle Session gone",
    /the Session s9 is gone after the client left/u,
    [],
    (run) => {
      run.before.sessions.push("s9");
      run.before.histories.s9 = IDLE_SAID;
    },
  ],
  [
    "an earlier message lost",
    /s2 lost or changed its message 1 after the client left/u,
    goneAs((said) => {
      said.splice(1, 1);
    }),
  ],
  [
    "the answer missing",
    goneTail(2),
    goneAs((said) => {
      said.pop();
    }),
  ],
  [
    "the answer blank",
    goneTail(3),
    goneAs((said) => {
      said.splice(-1, 1, { ...GONE_ANSWERED, text: " \n" });
    }),
  ],
  [
    "a blank message from the agent after the answer, read as the answer",
    goneTail(4),
    goneAs((said) => {
      said.push({ ...GONE_ANSWERED, text: "   " });
    }),
    (run) => {
      run.later.answer = "   ";
    },
  ],
  [
    "a blank message from the agent before the answer",
    goneTail(4),
    goneAs((said) => {
      said.splice(-1, 0, { ...GONE_ANSWERED, text: "   " });
    }),
  ],
  [
    "the input missing",
    goneTail(2),
    goneAs((said) => {
      said.splice(3, 1);
    }),
  ],
  [
    "the turn redone as a new turn",
    goneTail(6),
    goneAs((said) => {
      said.push(
        { role: "user", text: GONE_INPUT, turnId: "turn_again" },
        { role: "tool", text: "git status", turnId: "turn_again" },
        { role: "assistant", text: GONE_ANSWER, turnId: "turn_again" },
      );
    }),
  ],
  [
    "the turn redone within itself",
    goneTail(5),
    goneAs((said) => {
      said.push(
        { role: "user", text: GONE_INPUT, turnId: "turn_gone" },
        { role: "assistant", text: GONE_ANSWER, turnId: "turn_gone" },
      );
    }),
  ],
  [
    "the turn resumed as if the Node had stopped",
    goneTail(4),
    goneAs((said) => {
      said.splice(4, 0, {
        role: "user",
        text: RESUME_NOTE,
        turnId: "turn_gone",
      });
    }),
  ],
  [
    "the turn answered twice",
    goneTail(4),
    goneAs((said) => {
      said.splice(4, 0, {
        role: "assistant",
        text: "Halfway",
        turnId: "turn_gone",
      });
    }),
  ],
  [
    "the answer not last",
    goneTail(4),
    goneAs((said) => {
      said.push({ role: "tool", text: "git status", turnId: "turn_gone" });
    }),
  ],
  [
    "the input first shown as a tool message",
    goneTail(4),
    goneAs((said) => {
      said.splice(3, 0, {
        role: "tool",
        text: GONE_INPUT,
        turnId: "turn_gone",
      });
    }),
  ],
  [
    "the transcript holding another input than the turn's",
    goneTail(3),
    goneAs((said) => {
      said.splice(3, 1, { ...GONE_ASKED, text: "Wait: something else." });
    }),
  ],
  [
    "the input under another turn",
    goneTail(3),
    goneAs((said) => {
      said.splice(3, 1, { ...GONE_ASKED, turnId: "turn_other" });
    }),
  ],
  [
    "the later client read the turn interrupted",
    /s2: a later client read the turn interrupted, not completed with its answer/u,
    [],
    (run) => {
      run.later.state = "interrupted";
    },
  ],
  [
    "the later client read another answer",
    /s2: a later client read the turn completed, not completed with its answer/u,
    [],
    (run) => {
      run.later.answer = "Halfway";
    },
  ],
];

void test("client-gone fails when the client did not leave mid-turn, or the Node stopped, cut, lost or redid the turn", () => {
  GONE_FAILURES.forEach(([what, reason, replies, change], index) => {
    const failed = verify("client-gone", {
      expected: goneRecord(`gone-${String(index)}`, change),
      world: patched(goneWorld, replies),
    });
    assert.equal(failed.status, 1, `${what}: ${failed.reason ?? "no reason"}`);
    assert.match(failed.reason ?? "", reason, what);
  });
});

void test("client-gone passes when the agent repeats the input word for word, and reads every page of a long transcript", () => {
  const echoed = goneAs((said) => {
    said.splice(-1, 1, { ...GONE_ANSWERED, text: GONE_INPUT });
  });
  const long = historyReplies("s2", [...EARLIER_SAID, ...GONE_SAID]);
  /** @type {ReadonlyArray<readonly [string, World]>} */ ([
    [
      goneRecord("gone-echo", (run) => {
        run.later.answer = GONE_INPUT;
      }),
      patched(goneWorld, echoed),
    ],
    [
      goneRecord("gone-long", (run) => {
        run.before.histories.s2 = [...EARLIER_SAID, ...GONE_BEFORE];
      }),
      patched(goneWorld, long),
    ],
  ]).forEach(([expected, world]) => {
    const { reason, status } = verify("client-gone", { expected, world });
    assert.equal(status, 0, reason ?? "no reason");
  });
});

/** The input of a second run on s2, after the first one's turn. */
const NEXT_INPUT = "Wait: keep working with no client, run 3.";
/** s2's second run's turn as the transcript holds it. @type {Said[]} */
const NEXT_SAID = [
  { role: "user", text: NEXT_INPUT, turnId: "turn_next" },
  { role: "tool", text: "git status", turnId: "turn_next" },
  { role: "assistant", text: `Heard: ${NEXT_INPUT}`, turnId: "turn_next" },
];
/** A record of two runs on s2, the second after the first's turn, as the runner takes turns between two Sessions. @param {string} name */
const twoRuns = (name) =>
  goneRecord(name, (run, record) => {
    record.runs.push({
      ...run,
      before: {
        ...run.before,
        histories: { ...run.before.histories, s2: GONE_SAID },
      },
      input: NEXT_INPUT,
      later: { answer: `Heard: ${NEXT_INPUT}`, state: "completed" },
      turn: "turn_next",
    });
  });
/** The Node after both runs on s2, with `between` said between the two turns. @param {Said[]} [between] @returns {World} */
const twoRunsWorld = (between = []) =>
  patched(goneWorld, [
    ...historyReplies("s2", [...GONE_SAID, ...between, ...NEXT_SAID]),
    [
      "session turn show turn_next --include-content",
      ok("session turn show", {
        turn: {
          id: "turn_next",
          input: { text: NEXT_INPUT },
          state: "completed",
        },
      }),
    ],
  ]);

void test("client-gone reads each run's turn up to the next run's, when the same Session ran both", () => {
  const passed = verify("client-gone", {
    expected: twoRuns("gone-two"),
    world: twoRunsWorld(),
  });
  assert.equal(passed.status, 0, passed.reason ?? "no reason");
  const redone = verify("client-gone", {
    expected: twoRuns("gone-two-redone"),
    world: twoRunsWorld([
      { role: "user", text: GONE_INPUT, turnId: "turn_again" },
      { role: "assistant", text: GONE_ANSWER, turnId: "turn_again" },
    ]),
  });
  assert.equal(redone.status, 1, redone.reason ?? "no reason");
  assert.match(redone.reason ?? "", goneTail(5));
});

/** The input of a run on s1, after s2's run. */
const OTHER_INPUT = "Wait: keep working with no client, run 2.";
/** s1's run's turn as the transcript holds it. @type {Said[]} */
const OTHER_SAID = [
  { role: "user", text: OTHER_INPUT, turnId: "turn_other" },
  { role: "tool", text: "git status", turnId: "turn_other" },
  { role: "assistant", text: `Heard: ${OTHER_INPUT}`, turnId: "turn_other" },
];
/** A record of a run on s2, then one on s1, as the runner takes turns between two Sessions. @param {string} name */
const otherRuns = (name) =>
  goneRecord(name, (run, record) => {
    record.runs.push({
      ...run,
      before: {
        ...run.before,
        histories: { s1: IDLE_SAID, s2: GONE_SAID },
      },
      input: OTHER_INPUT,
      later: { answer: `Heard: ${OTHER_INPUT}`, state: "completed" },
      session: "s1",
      turn: "turn_other",
    });
  });
/** The Node after a run on s2 and one on s1, with `leaked` said in s2 after its turn. @param {Said[]} [leaked] @returns {World} */
const otherRunsWorld = (leaked = []) =>
  patched(goneWorld, [
    ...historyReplies("s1", [...IDLE_SAID, ...OTHER_SAID]),
    ...historyReplies("s2", [...GONE_SAID, ...leaked]),
    [
      "session turn show turn_other --include-content",
      ok("session turn show", {
        turn: {
          id: "turn_other",
          input: { text: OTHER_INPUT },
          state: "completed",
        },
      }),
    ],
  ]);

void test("client-gone ends a run's turn only at a later run's turn in the same Session", () => {
  const passed = verify("client-gone", {
    expected: otherRuns("gone-other"),
    world: otherRunsWorld(),
  });
  assert.equal(passed.status, 0, passed.reason ?? "no reason");
  const leaked = verify("client-gone", {
    expected: otherRuns("gone-other-leaked"),
    world: otherRunsWorld([
      { role: "assistant", text: "leaked from s1", turnId: "turn_other" },
      { role: "user", text: GONE_INPUT, turnId: "turn_again" },
      { role: "assistant", text: GONE_ANSWER, turnId: "turn_again" },
    ]),
  });
  assert.equal(leaked.status, 1, leaked.reason ?? "no reason");
  assert.match(leaked.reason ?? "", goneTail(6));
});

void test("client-gone without a record of the run is unsupported", () => {
  const { reason, status } = verify("client-gone", { expected: undefined });
  assert.equal(status, 3, reason ?? "no reason");
});

/** What a first run that setup or the first Session broke looks like: the reason and the replies to swap in. @type {ReadonlyArray<readonly [RegExp, World]>} */
const FIRST_RUN_FAILURES = [
  [/no session survived/u, firstListed([])],
  [
    /s1 did not finish its turn/u,
    firstListed([firstRow({ latestTurnState: "running" })]),
  ],
  [
    /s1 did not finish its turn/u,
    firstListed([firstRow({ activity: "waiting_approval" })]),
  ],
  [
    /s1 did not finish its turn/u,
    firstListed([firstRow({ latestTurnState: "failed" })]),
  ],
  [/s1 is failed/u, firstListed([firstRow({ state: "failed" })])],
  [
    /s1 has no answer with text/u,
    [[turnKey("s1", true), turn("Describe this repository", "")]],
  ],
  [
    /s1 has no answer with text/u,
    [[turnKey("s1", true), turn("Describe this repository", " \n")]],
  ],
  [
    /s1 belongs to no Project the Node lists/u,
    [["project list", ok("project list", { items: [] })]],
  ],
  [
    /s1 belongs to no Project the Node lists/u,
    firstListed([firstRow({ projectId: "project_2" })]),
  ],
  [
    /s1 runs on no enabled codex-cli account/u,
    [["connection list", ok("connection list", { items: [] })]],
  ],
  [
    /s1 runs on no enabled codex-cli account/u,
    [["connection list", accountsOf({ state: "disabled" })]],
  ],
  [
    /s1 runs on no enabled codex-cli account/u,
    firstListed([
      firstRow({ executor: { connectionId: "conn_2", kind: "codex-cli" } }),
    ]),
  ],
  [
    /s1 runs on no enabled codex-cli account/u,
    [["connection list", accountsOf({ executor: "claude-code" })]],
  ],
  [
    /s1 runs claude-code, not codex-cli/u,
    firstListed([
      firstRow({ executor: { connectionId: "conn_1", kind: "claude-code" } }),
    ]),
  ],
  [
    /s1 answered on claude-code, not the codex-cli it asked for/u,
    [[turnKey("s1", true), firstTurn({ harness: "claude-code" })]],
  ],
  [
    /s1 answered on no harness the Node names, not the codex-cli it asked for/u,
    [[turnKey("s1", true), firstTurn({ harness: undefined })]],
  ],
  [
    /maia session wait s1 failed \(exit 0\)/u,
    [
      [
        WAIT_KEY,
        { body: { error: { code: "internal", message: "no" }, ok: false } },
      ],
    ],
  ],
  [
    /maia session wait s1 failed \(exit 77\)/u,
    [
      [
        WAIT_KEY,
        {
          body: {
            error: { code: "unauthorized", message: "refused" },
            ok: false,
          },
          status: 77,
        },
      ],
    ],
  ],
  [
    /s1 did not finish its turn/u,
    [
      ...firstListed([
        firstRow({ activity: "working", latestTurnState: "running" }),
      ]),
      [
        WAIT_KEY,
        {
          ...ok("session wait", {
            satisfied: false,
            session: firstRow({ activity: "working" }),
          }),
          status: 74,
        },
      ],
    ],
  ],
  [
    /s1's account holds no active grant to its Project/u,
    [[GRANTS_KEY, ok("connection grant list", { items: [] })]],
  ],
  [
    /s1's account holds no active grant to its Project/u,
    [[GRANTS_KEY, grantsOf({ connectionId: "conn_2" })]],
  ],
  [
    /s1's account holds no active grant to its Project/u,
    [[GRANTS_KEY, grantsOf({ scope: { id: "project_1", kind: "workspace" } })]],
  ],
  [
    /s1's account holds no active grant to its Project/u,
    [[GRANTS_KEY, grantsOf({ scope: { id: "project_2", kind: "project" } })]],
  ],
  [
    /s1's account holds no active grant to its Project/u,
    [[GRANTS_KEY, grantsOf({ state: "revoked" })]],
  ],
];

void test("first-run fails when setup left no account, Project or grant, or the first Session did not answer", () => {
  FIRST_RUN_FAILURES.forEach(([reason, replies], index) => {
    const failed = verify("first-run", {
      world: patched(firstRunWorld, replies),
    });
    assert.equal(
      failed.status,
      1,
      `${String(index)}: ${failed.reason ?? "no reason"}`,
    );
    assert.match(failed.reason ?? "", reason, String(index));
  });
});

void test("first-run waits for the first Session to go idle before it judges the Node", () => {
  const { reason, status } = verify("first-run", {
    world: patched(firstRunWorld, [
      [
        `${LIST}#1`,
        list([firstRow({ activity: "working", latestTurnState: "running" })]),
      ],
    ]),
  });
  assert.equal(status, 0, reason ?? "no reason");
});
