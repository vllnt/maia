import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import type { CliDependencies } from "../../index.js";
import { makeTestCli } from "../../testing/cli.js";
import {
  absentNodeConnector,
  exactReference,
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedCall,
  scriptedDependencies,
} from "../../testing/scripted-node.js";

const at = "2026-11-19T10:00:00.000Z";
const DIGEST = "d".repeat(64);
const SETUP_DIGEST = "a".repeat(64);
const FILE_DIGEST = "b".repeat(64);
const PROOF = "p".repeat(43);
const VALID_UNTIL = "2026-11-19T10:00:30.000Z";
const EXPIRED = {
  code: "storage_conflict",
  message:
    "The setup confirmation no longer matches its preview or has expired.",
  retryable: false,
} as const;

const field = (value: unknown, name: string): unknown =>
  Reflect.get(new Object(value), name);

/** The preview a Node answers: the script as the worktree holds it, not yet confirmed. */
const previewOf = (parameters: unknown) => ({
  approved: false,
  commandId: field(parameters, "commandId"),
  expectedRevision: "4",
  inputDigest: DIGEST,
  method: "session.setup.preview",
  proof: PROOF,
  sessionId: field(parameters, "sessionId"),
  setup: {
    command: ["/bin/sh", "scripts/setup.sh"],
    files: [{ path: "scripts/setup.sh", sha256: FILE_DIGEST }],
  },
  setupDigest: SETUP_DIGEST,
  validUntil: VALID_UNTIL,
});

/** The approval a Node records under its receipt. */
const approvedBy = (parameters: unknown, delivery: "duplicate" | "new") => {
  const commandId = String(field(parameters, "commandId"));
  const sessionId = String(field(parameters, "sessionId"));
  return {
    delivery,
    method: "session.setup.confirm",
    receipt: {
      actorId: "actor_local_user",
      aggregateRevision: "1",
      commandId,
      createdAt: at,
      eventCursor: "9",
      method: "session.setup.confirm",
      receiptId: `receipt_${commandId}`,
      schemaVersion: 1,
      state: "succeeded",
      target: { id: sessionId, type: "session" },
      updatedAt: at,
    },
    sessionId,
    setupDigest: field(parameters, "setupDigest"),
  };
};

type Script = {
  readonly delivery?: "duplicate" | "new";
  /** The preview also names the Project's dev script. */
  readonly dev?: boolean;
  readonly input?: string;
  readonly prompt?: string;
  readonly refuse?: "confirm" | "preview";
  /** The preview also names the Project's teardown script. */
  readonly teardown?: boolean;
};

const TEARDOWN_DIGEST = "c".repeat(64);

/** A Project that also names a teardown: the preview shows it beside the setup. */
const withTeardown = (preview: ReturnType<typeof previewOf>) => ({
  ...preview,
  teardown: {
    command: ["/bin/sh", "scripts/teardown.sh"],
    files: [{ path: "scripts/teardown.sh", sha256: TEARDOWN_DIGEST }],
  },
});

/** A Project that also names a dev command: the preview shows it beside the setup. */
const withDevelopment = (preview: ReturnType<typeof previewOf>) => ({
  ...preview,
  dev: {
    command: ["/bin/sh", "scripts/dev.sh"],
    files: [{ path: "scripts/dev.sh", sha256: TEARDOWN_DIGEST }],
  },
});

const previewFor = (script: Script, parameters: unknown) => {
  const preview =
    script.teardown === true
      ? withTeardown(previewOf(parameters))
      : previewOf(parameters);
  return script.dev === true ? withDevelopment(preview) : preview;
};

const run = async (argv: readonly string[], script: Script = {}) => {
  const log: (readonly [string, unknown])[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const overrides: Partial<CliDependencies> = {
    ...NO_REMOTE_NODES,
    call: scriptedCall((payload): ScriptedAnswer => {
      const exact = exactReference(payload);
      if (exact !== undefined) return exact;
      const method = String(field(payload, "method"));
      const parameters = field(payload, "parameters");
      log.push([method, parameters]);
      if (script.refuse === "confirm" && method.endsWith("confirm"))
        return { error: EXPIRED, ok: false };
      if (script.refuse === "preview" && method.endsWith("preview"))
        return { error: EXPIRED, ok: false };
      return {
        ok: true,
        result: method.endsWith("preview")
          ? previewFor(script, parameters)
          : approvedBy(parameters, script.delivery ?? "new"),
      };
    }),
  };
  const code = await makeTestCli(
    scriptedDependencies(absentNodeConnector, overrides),
  )(argv, "0.0.0", {
    ...(script.prompt === undefined
      ? {}
      : { interactive: true, prompt: () => Effect.succeed(script.prompt) }),
    stderr: (text) => stderr.push(text),
    stdin: () => Effect.succeed(script.input ?? ""),
    stdout: (text) => stdout.push(text),
  });
  return { code, log, stderr: stderr.join(""), stdout: stdout.join("") };
};

const SETUP = [
  "session",
  "setup",
  "apply",
  "session_1",
  "--command-id",
  "setup_1",
];
const methods = (log: readonly (readonly [string, unknown])[]) =>
  log.map(([method]) => method);

/** The preview a person pipes to `--confirm-stdin`: the `--json --dry-run` output. */
const previewed = async (script: Script = {}) => {
  const { stdout } = await run(["--json", ...SETUP, "--dry-run"], script);
  return stdout;
};

/** The confirmation a Node expects: the preview's binding fields, none of what it displays. */
const CONFIRMATION = {
  commandId: "setup_1",
  expectedRevision: "4",
  inputDigest: DIGEST,
  proof: PROOF,
  sessionId: "session_1",
  setupDigest: SETUP_DIGEST,
  validUntil: VALID_UNTIL,
};

/** Projects whose preview shows more than the setup script. */
const EXTRA_SCRIPTS: readonly (readonly [string, Script])[] = [
  ["teardown", { teardown: true }],
  ["dev", { dev: true }],
  ["dev and teardown", { dev: true, teardown: true }],
];

void test("session setup apply --dry-run previews the script and its files, sends nothing else and keeps the proof out of text", async () => {
  const json = await run(["--json", ...SETUP, "--dry-run"]);
  assert.equal(json.code, 0);
  assert.deepEqual(json.log, [
    ["session.setup.preview", { commandId: "setup_1", sessionId: "session_1" }],
  ]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "session.setup.preview",
    result: previewOf({ commandId: "setup_1", sessionId: "session_1" }),
  });
  const text = await run([...SETUP, "--dry-run"]);
  assert.match(text.stdout, /^Command: +\/bin\/sh scripts\/setup\.sh$/mu);
  assert.match(
    text.stdout,
    new RegExp(`^File scripts/setup\\.sh: +${FILE_DIGEST}$`, "mu"),
  );
  assert.match(text.stdout, /^Confirmed: +no$/mu);
  assert.match(text.stdout, new RegExp(`^Digest: +${SETUP_DIGEST}$`, "mu"));
  assert.equal(text.stdout.includes(PROOF), false);
  assert.deepEqual(methods(text.log), ["session.setup.preview"]);
});

void test("session setup apply --dry-run shows the teardown script and its files beside the setup", async () => {
  const text = await run([...SETUP, "--dry-run"], { teardown: true });
  assert.equal(text.code, 0);
  assert.match(text.stdout, /^Command: +\/bin\/sh scripts\/setup\.sh$/mu);
  assert.match(text.stdout, /^Teardown: +\/bin\/sh scripts\/teardown\.sh$/mu);
  assert.match(
    text.stdout,
    new RegExp(`^File scripts/teardown\\.sh: +${TEARDOWN_DIGEST}$`, "mu"),
  );
  assert.match(text.stdout, new RegExp(`^Digest: +${SETUP_DIGEST}$`, "mu"));
  const plain = await run([...SETUP, "--dry-run"]);
  assert.equal(plain.stdout.includes("Teardown"), false);
});

void test("session setup apply --dry-run shows the dev script a person confirms with the setup", async () => {
  const text = await run([...SETUP, "--dry-run"], { dev: true });
  assert.equal(text.code, 0);
  assert.match(text.stdout, /^Dev: +\/bin\/sh scripts\/dev\.sh$/mu);
  assert.match(text.stdout, /^File scripts\/dev\.sh: /mu);
  const plain = await run([...SETUP, "--dry-run"]);
  assert.equal(plain.stdout.includes("Dev:"), false);
});

void test("a piped preview confirms the exact digest it showed and reports the receipt", async () => {
  const confirmed = await run(
    ["--json", "session", "setup", "apply", "--confirm-stdin"],
    {
      input: await previewed(),
    },
  );
  assert.equal(confirmed.code, 0);
  assert.deepEqual(confirmed.log, [
    [
      "session.setup.confirm",
      {
        commandId: "setup_1",
        expectedRevision: "4",
        inputDigest: DIGEST,
        proof: PROOF,
        sessionId: "session_1",
        setupDigest: SETUP_DIGEST,
        validUntil: VALID_UNTIL,
      },
    ],
  ]);
  const { result } = JSON.parse(confirmed.stdout).result;
  assert.equal(result.setupDigest, SETUP_DIGEST);
  assert.equal(result.receipt.receiptId, "receipt_setup_1");
  assert.deepEqual(result.receipt.target, {
    id: "session_1",
    type: "session",
  });
});

EXTRA_SCRIPTS.forEach(([scripts, script]) => {
  void test(`a piped preview that also names the ${scripts} script confirms only its binding fields`, async () => {
    const confirmed = await run(
      ["--json", "session", "setup", "apply", "--confirm-stdin"],
      { ...script, input: await previewed(script) },
    );
    assert.equal(confirmed.code, 0, confirmed.stderr);
    assert.deepEqual(confirmed.log, [["session.setup.confirm", CONFIRMATION]]);
  });

  void test(`--yes confirms a preview that also names the ${scripts} script`, async () => {
    const yes = await run([...SETUP, "--yes"], script);
    assert.equal(yes.code, 0, yes.stderr);
    assert.deepEqual(yes.log.at(-1), ["session.setup.confirm", CONFIRMATION]);
  });
});

void test("a person at a terminal sees the script and confirms with y; any other answer confirms nothing", async () => {
  const yes = await run(SETUP, { prompt: "y" });
  assert.equal(yes.code, 0);
  assert.match(yes.stderr, /^Command: +\/bin\/sh scripts\/setup\.sh$/mu);
  assert.deepEqual(methods(yes.log), [
    "session.setup.preview",
    "session.setup.confirm",
  ]);
  assert.match(yes.stdout, /^Receipt: +receipt_setup_1$/mu);
  const no = await run(SETUP, { prompt: "n" });
  assert.equal(no.code, 1);
  assert.deepEqual(methods(no.log), ["session.setup.preview"]);
  assert.match(no.stderr, /Cancelled; nothing changed\./u);
});

void test("--yes previews and confirms in one run", async () => {
  const yes = await run([...SETUP, "--yes"]);
  assert.equal(yes.code, 0);
  assert.deepEqual(methods(yes.log), [
    "session.setup.preview",
    "session.setup.confirm",
  ]);
});

void test("a retry confirms the same preview and reports the recorded approval", async () => {
  const retry = await run(
    ["--json", "session", "setup", "apply", "--confirm-stdin"],
    {
      delivery: "duplicate",
      input: await previewed(),
    },
  );
  assert.equal(retry.code, 0);
  assert.equal(JSON.parse(retry.stdout).result.result.delivery, "duplicate");
});

void test("an expired or refused confirmation names the reason and approves nothing", async () => {
  const atPreview = await run([...SETUP, "--dry-run"], { refuse: "preview" });
  const atConfirm = await run(
    ["session", "setup", "apply", "--confirm-stdin"],
    {
      input: await previewed(),
      refuse: "confirm",
    },
  );
  [atPreview, atConfirm].forEach(({ code, stderr }) => {
    assert.notEqual(code, 0);
    assert.match(stderr, /no longer matches its preview or has expired/u);
  });
  assert.doesNotMatch(atConfirm.stdout, /Receipt/u);
});

void test("session setup apply refuses bad input before any request", async () => {
  const piped = await previewed();
  const runs = await Promise.all([
    run(["session", "setup", "apply", "--dry-run"]),
    run([...SETUP, "session_2", "--dry-run"]),
    run(SETUP),
    run([...SETUP, "--dry-run", "--confirm-stdin"]),
    run(["session", "setup", "apply", "session_1", "--confirm-stdin"], {
      input: piped,
    }),
    run(["session", "setup", "apply", "--confirm-stdin"], { input: "{}" }),
  ]);
  assert.deepEqual(
    runs.map(({ code, log }) => [code, log]),
    runs.map(() => [64, []]),
  );
  assert.match(runs[2]?.stderr ?? "", /--confirm-stdin/u);
  assert.match(runs[4]?.stderr ?? "", /give '--confirm-stdin' alone/u);
});
