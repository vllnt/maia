import assert from "node:assert/strict";
import test from "node:test";

import { EXECUTOR_IDS } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { CliDependencies } from "../../index.js";
import { makeTestCli } from "../../testing/cli.js";
import { FIRST_ACCOUNT, SECOND_ACCOUNT } from "../../testing/executors.js";
import {
  absentNodeConnector,
  exactReference,
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedDependencies,
  scriptedSessionBranching,
} from "../../testing/scripted-node.js";

const at = "2026-11-19T10:00:00.000Z";
const DIGEST = "d".repeat(64);
const PROOF = "p".repeat(43);
const VALID_UNTIL = "2026-11-19T10:00:30.000Z";
const HANDOFF = "Earlier turns of session_src.\n\nUser:\nask one\n";
const NOT_FOUND = {
  code: "resource_not_found",
  message: "No receipt.",
  retryable: false,
} as const;

const receiptOf = (method: string, commandId: string, target: string) =>
  ({
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId,
    createdAt: at,
    eventCursor: "9",
    method,
    receiptId: `receipt_${commandId}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: target, type: method === "turn.send" ? "turn" : "session" },
    updatedAt: at,
  }) as const;

const successor = {
  createdAt: at,
  id: "session_switched",
  projectId: "project_1",
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: at,
  workspaceId: "workspace_1",
  workspaceRevision: "1",
} as const;
const turn = {
  createdAt: at,
  id: "turn_1",
  input: { text: HANDOFF, type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId: successor.id,
  sessionRevision: "3",
  state: "queued",
  updatedAt: at,
} as const;

const field = (value: unknown, name: string): unknown =>
  Reflect.get(new Object(value), name);

/** The preview a Node answers for `parameters`: the Session at revision 4 and the target echoed. */
const previewOf = (parameters: unknown) => {
  const mode = text(field(parameters, "mode"));
  return {
    commandId: field(parameters, "commandId"),
    expectedRevision: "4",
    ...(mode === "in-place" ? { goalCarried: true, mode } : {}),
    inputDigest: DIGEST,
    method: "session.switch.preview",
    path: "context-handoff",
    proof: PROOF,
    sessionId: field(parameters, "sessionId"),
    target: field(parameters, "target"),
    validUntil: VALID_UNTIL,
  };
};

const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/**
 * The successor (or in-place updated Session) a Node returns for a switch
 * confirmation. In place, a launch moves the Session a second revision past
 * its preview; one that launched nothing moves it one.
 */
const switchedTo = (
  parameters: unknown,
  delivery: "duplicate" | "new",
  {
    inPlaceState = "starting",
    launched = true,
  }: Pick<Script, "inPlaceState" | "launched">,
) => {
  const target = field(parameters, "target");
  const model = text(field(target, "model"));
  const mode = text(field(parameters, "mode"));
  const sessionId = String(field(parameters, "sessionId"));
  const inPlace = mode === "in-place";
  return {
    delivery,
    ...(inPlace ? { goalCarried: true, mode } : { handoff: HANDOFF }),
    method: "session.switch.confirm",
    path: "context-handoff",
    receipt: receiptOf(
      inPlace ? "session.switch.confirm" : "session.create",
      String(field(parameters, "commandId")),
      inPlace ? sessionId : successor.id,
    ),
    session: {
      ...successor,
      ...(inPlace
        ? { id: sessionId, revision: launched ? "6" : "5", state: inPlaceState }
        : {}),
      executor: {
        connectionId: text(field(target, "connectionId")) ?? FIRST_ACCOUNT,
        kind: text(field(target, "executor")) ?? EXECUTOR_IDS.codex,
        ...(model === undefined ? {} : { model }),
      },
    },
    sourceSessionId: sessionId,
  };
};

const REFUSAL = {
  error: {
    code: "command_not_implemented",
    message: `The ${EXECUTOR_IDS.claudeCode} executor cannot fork: it declares no fork and no turnStart for the context-handoff fallback on this node.`,
    retryable: false,
  },
  ok: false,
} as const;

/** The inbox item a person approves a bot's proposal from, as a Node names it. */
const PROPOSAL = {
  by: "person",
  expiresAt: VALID_UNTIL,
  itemId: `inbox_${"a".repeat(32)}`,
  requestDigest: DIGEST,
} as const;
/** The command ID a Node stores with a proposal, derived from its inbox item: never the caller's. */
const PROPOSED_COMMAND = `command_${"a".repeat(32)}`;

/** A Node refuses a confirmation whose proof is not the preview's, or that expired. */
const STALE = {
  error: {
    code: "storage_conflict",
    message:
      "The switch confirmation no longer matches its preview or has expired; preview the switch again.",
    retryable: false,
  },
  ok: false,
} as const;
const isStale = (parameters: unknown): boolean =>
  field(parameters, "proof") !== PROOF ||
  Date.parse(String(field(parameters, "validUntil"))) < Date.parse(VALID_UNTIL);

type Script = {
  readonly delivery?: "duplicate" | "new";
  /** When the preview's deadline passes on the Node: before the confirmation, or while the person decides. */
  readonly expires?: "before-confirm" | "while-prompting";
  readonly inPlaceState?: "failed" | "idle" | "starting";
  readonly input?: string;
  /** Whether an in-place confirmation launched the Session; it does unless a test says not. */
  readonly launched?: boolean;
  readonly prompt?: string;
  /** The preview is a bot's proposal. */
  readonly proposal?: boolean;
  readonly receipt?: "none" | "sent";
  readonly refuse?: "confirm" | "preview";
  readonly state?: "failed" | "running";
};

const run = async (argv: readonly string[], script: Script = {}) => {
  const log: (readonly [string, unknown])[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const expired: true[] = script.expires === "before-confirm" ? [true] : [];
  const overrides: Partial<CliDependencies> = {
    ...NO_REMOTE_NODES,
    awaitSessionRunning: (input) =>
      Effect.sync(() => {
        log.push(["await", input.sessionId]);
        return {
          ok: true as const,
          value: {
            ...successor,
            id: input.sessionId,
            revision: "3",
            state: script.state ?? "running",
          },
        };
      }),
    ...scriptedSessionBranching((payload): ScriptedAnswer => {
      const exact = exactReference(payload);
      if (exact !== undefined) return exact;
      const method = String(field(payload, "method"));
      const parameters = field(payload, "parameters");
      log.push([method, parameters]);
      if (method === "session.settings.set")
        return {
          ok: true,
          result: {
            delivery: script.delivery ?? "new",
            method: "session.settings.set",
            receipt: receiptOf(
              "session.settings.set",
              String(field(parameters, "commandId")),
              String(field(parameters, "sessionId")),
            ),
            session: {
              ...successor,
              executor: {
                connectionId: FIRST_ACCOUNT,
                kind: EXECUTOR_IDS.codex,
                model: text(field(parameters, "model")),
              },
              id: String(field(parameters, "sessionId")),
              state: "running",
            },
          },
        };
      if (
        method === "session.switch.confirm" &&
        (isStale(parameters) || expired.length > 0)
      )
        return STALE;
      if (script.refuse === "preview" && method.endsWith("preview"))
        return REFUSAL;
      if (script.refuse === "confirm" && method.endsWith("confirm"))
        return REFUSAL;
      return {
        ok: true,
        result: method.endsWith("preview")
          ? {
              ...previewOf(parameters),
              ...(script.proposal === true
                ? { commandId: PROPOSED_COMMAND, proposal: PROPOSAL }
                : {}),
            }
          : switchedTo(parameters, script.delivery ?? "new", script),
      };
    }),
    getReceipt: (commandId) =>
      Effect.sync(() => {
        log.push(["receipt", commandId]);
        return script.receipt === "sent"
          ? {
              ok: true as const,
              value: {
                method: "receipt.get" as const,
                receipt: receiptOf("turn.send", commandId, turn.id),
                result: {},
              },
            }
          : { error: NOT_FOUND, ok: false as const };
      }),
    sendTurn: (input) =>
      Effect.sync(() => {
        log.push(["send", input]);
        return {
          ok: true as const,
          value: {
            delivery: "new" as const,
            method: "turn.send" as const,
            receipt: receiptOf("turn.send", input.commandId ?? "", turn.id),
            turn,
          },
        };
      }),
    startSession: (input) =>
      Effect.sync(() => {
        log.push(["start", input]);
        return {
          ok: true as const,
          value: {
            delivery: "new" as const,
            method: "session.start" as const,
            receipt: receiptOf(
              "session.start",
              input.commandId ?? "",
              successor.id,
            ),
            session: {
              ...successor,
              revision: "2",
              state: "starting" as const,
            },
          },
        };
      }),
  };
  const code = await makeTestCli(
    scriptedDependencies(absentNodeConnector, overrides),
  )(argv, "0.0.0", {
    ...(script.prompt === undefined
      ? {}
      : {
          interactive: true,
          prompt: () =>
            Effect.sync(() => {
              if (script.expires === "while-prompting") expired.push(true);
              return script.prompt;
            }),
        }),
    stderr: (text) => stderr.push(text),
    stdin: () => Effect.succeed(script.input ?? ""),
    stdout: (text) => stdout.push(text),
  });
  return { code, log, stderr: stderr.join(""), stdout: stdout.join("") };
};

const SWITCH = ["session", "switch", "session_src", "--command-id", "switch_1"];
const methods = (log: readonly (readonly [string, unknown])[]) =>
  log.map(([step]) => step);

/** The preview a person pipes to `--confirm-stdin`: the `--json --dry-run` output for one target. */
const previewedFor = async (...target: readonly string[]) => {
  const { stdout } = await run(["--json", ...SWITCH, ...target, "--dry-run"]);
  return stdout;
};

void test("session switch --dry-run defaults to in-place, previews the target and keeps the proof out of text", async () => {
  const json = await run([
    "--json",
    ...SWITCH,
    "--connection",
    SECOND_ACCOUNT,
    "--dry-run",
  ]);
  assert.equal(json.code, 0);
  assert.deepEqual(json.log, [
    [
      "session.switch.preview",
      {
        commandId: "switch_1",
        mode: "in-place",
        sessionId: "session_src",
        target: { connectionId: SECOND_ACCOUNT },
      },
    ],
  ]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "session.switch.preview",
    result: previewOf({
      commandId: "switch_1",
      mode: "in-place",
      sessionId: "session_src",
      target: { connectionId: SECOND_ACCOUNT },
    }),
  });
  const textOut = await run([
    ...SWITCH,
    "--connection",
    SECOND_ACCOUNT,
    "--dry-run",
  ]);
  assert.match(textOut.stdout, /^Mode: +in-place$/mu);
  assert.match(textOut.stdout, /^Goal: +carried$/mu);
  assert.match(
    textOut.stdout,
    new RegExp(`^Connection: +${SECOND_ACCOUNT}$`, "mu"),
  );
  assert.match(textOut.stdout, /^Revision: +4$/mu);
  assert.equal(textOut.stdout.includes(PROOF), false);
  assert.deepEqual(methods(textOut.log), ["session.switch.preview"]);
});

void test("a piped in-place preview switches the same Session and prints carried Goal", async () => {
  const accounts = [FIRST_ACCOUNT, SECOND_ACCOUNT];
  const confirmed = await Promise.all(
    accounts.map(async (connectionId) =>
      run(["--json", "session", "switch", "--confirm-stdin"], {
        input: await previewedFor("--connection", connectionId),
      }),
    ),
  );
  assert.deepEqual(
    confirmed.map(({ code, log }) => [code, log[0], log[1]]),
    accounts.map((connectionId) => [
      0,
      [
        "session.switch.confirm",
        {
          commandId: "switch_1",
          expectedRevision: "4",
          inputDigest: DIGEST,
          mode: "in-place",
          proof: PROOF,
          sessionId: "session_src",
          target: { connectionId },
          validUntil: VALID_UNTIL,
        },
      ],
      ["await", "session_src"],
    ]),
  );
  assert.deepEqual(
    confirmed.map(({ stdout }): unknown => JSON.parse(stdout).result),
    accounts.map((connectionId) => ({
      command: "session.switch.confirm",
      result: {
        connectionId,
        delivery: "new",
        executor: EXECUTOR_IDS.codex,
        goalCarried: true,
        mode: "in-place",
        path: "context-handoff",
        receiptId: "receipt_switch_1",
        sessionId: "session_src",
        sourceSessionId: "session_src",
      },
    })),
  );
});

void test("a bot's proposal, model-only too, is a person's to approve in the inbox: the CLI edits no settings and confirms nothing", async () => {
  const piped = await run(["--json", "session", "switch", "--confirm-stdin"], {
    input: JSON.stringify({
      ...previewOf({
        commandId: PROPOSED_COMMAND,
        mode: "in-place",
        sessionId: "session_src",
        target: { model: "model-b" },
      }),
      proposal: PROPOSAL,
    }),
  });
  assert.equal(piped.code, 64);
  assert.match(
    piped.stdout + piped.stderr,
    new RegExp(`maia inbox approve ${PROPOSAL.itemId}`, "u"),
  );
  assert.deepEqual(piped.log, []);
  const model = [...SWITCH, "--model", "model-b"];
  const yes = await run([...model, "--yes"], { proposal: true });
  const prompted = await run(model, { prompt: "y", proposal: true });
  [yes, prompted].forEach(({ code, log }) => {
    assert.equal(code, 70);
    assert.deepEqual(methods(log), ["session.switch.preview"]);
  });
});

/** Pipes `input` to `session switch --confirm-stdin`. */
const pipeSwitch = (input: object) =>
  run(["--json", "session", "switch", "--confirm-stdin"], {
    input: JSON.stringify(input),
  });

void test("a piped model-only preview confirms through session.switch.confirm, which refuses it expired or changed, and never edits settings", async () => {
  const preview = previewOf({
    commandId: "switch_1",
    mode: "in-place",
    sessionId: "session_src",
    target: { model: "model-b" },
  });
  const expired = await pipeSwitch({
    ...preview,
    validUntil: "2026-10-03T12:00:00.000Z",
  });
  const changed = await pipeSwitch({ ...preview, proof: "q".repeat(43) });
  [expired, changed].forEach(({ code, log, stdout }) => {
    assert.notEqual(code, 0, stdout);
    assert.deepEqual(methods(log), ["session.switch.confirm"]);
  });
  const live = await pipeSwitch(preview);
  assert.equal(live.code, 0, live.stderr);
  assert.deepEqual(methods(live.log), ["session.switch.confirm", "await"]);
});

void test("session switch still reads --executor as the deprecated spelling of --harness", async () => {
  const json = await run([
    "--json",
    ...SWITCH,
    "--executor",
    EXECUTOR_IDS.claudeCode,
    "--dry-run",
  ]);
  assert.equal(json.code, 0);
  assert.deepEqual(json.log, [
    [
      "session.switch.preview",
      {
        commandId: "switch_1",
        mode: "in-place",
        sessionId: "session_src",
        target: { executor: EXECUTOR_IDS.claudeCode },
      },
    ],
  ]);
});

void test("session switch --new-session creates a successor Session and sends the handoff as its first turn", async () => {
  const target = [
    "--harness",
    EXECUTOR_IDS.claudeCode,
    "--model",
    "model-b",
    "--new-session",
  ];
  const confirmed = await run(["session", "switch", "--confirm-stdin"], {
    input: await previewedFor(...target),
  });
  assert.equal(confirmed.code, 0);
  assert.deepEqual(confirmed.log, [
    [
      "session.switch.confirm",
      {
        commandId: "switch_1",
        expectedRevision: "4",
        inputDigest: DIGEST,
        proof: PROOF,
        sessionId: "session_src",
        target: { executor: EXECUTOR_IDS.claudeCode, model: "model-b" },
        validUntil: VALID_UNTIL,
      },
    ],
    [
      "start",
      {
        commandId: "switch_1.start",
        expectedRevision: "1",
        sessionId: successor.id,
      },
    ],
    ["await", successor.id],
    [
      "send",
      {
        commandId: "switch_1.send",
        expectedRevision: "3",
        prompt: HANDOFF,
        sessionId: successor.id,
      },
    ],
  ]);
  [
    ["Session", successor.id],
    ["Source", "session_src"],
    ["Executor", EXECUTOR_IDS.claudeCode],
    ["Connection", FIRST_ACCOUNT],
    ["Model", "model-b"],
    ["Path", "context-handoff"],
    ["Turn", turn.id],
    ["Delivery", "new"],
    ["Receipt", "receipt_switch_1"],
  ].forEach(([label = "", value = ""]) => {
    assert.match(confirmed.stdout, new RegExp(`^${label}: +${value}$`, "mu"));
  });
});

void test("a same-account --model confirms through session.switch.confirm, which binds its preview, and sends no settings write", async () => {
  const edited = await run([...SWITCH, "--model", "model-b"], {
    inPlaceState: "idle",
    prompt: "y",
  });
  assert.equal(edited.code, 0, edited.stderr);
  assert.match(edited.stderr, /^Model: +model-b$/mu);
  assert.deepEqual(methods(edited.log), [
    "session.switch.preview",
    "session.switch.confirm",
  ]);
  const no = await run([...SWITCH, "--model", "model-b"], { prompt: "n" });
  assert.equal(no.code, 1);
  assert.deepEqual(methods(no.log), ["session.switch.preview"]);
  assert.match(no.stderr, /Cancelled; nothing changed\./u);
});

void test("a model switch of a failed Session that launched nothing keeps it failed and exits 0", async () => {
  const edited = await run([...SWITCH, "--model", "model-b", "--yes"], {
    inPlaceState: "failed",
    launched: false,
  });
  assert.equal(edited.code, 0, edited.stderr);
  assert.deepEqual(methods(edited.log), [
    "session.switch.preview",
    "session.switch.confirm",
  ]);
  assert.match(edited.stdout, /^Model: +model-b$/mu);
});

void test("a model-only preview that expires while the prompt waits, or before --yes confirms, changes nothing and exits 70", async () => {
  const model = [...SWITCH, "--model", "model-b"];
  const late = await run(model, { expires: "while-prompting", prompt: "y" });
  const yes = await run([...model, "--yes"], { expires: "before-confirm" });
  [late, yes].forEach(({ code, log, stderr }) => {
    assert.equal(code, 70, stderr);
    assert.match(stderr, /no longer matches its preview or has expired/u);
    assert.deepEqual(methods(log), [
      "session.switch.preview",
      "session.switch.confirm",
    ]);
  });
});

void test("a refused switch names the executor and the capability it lacks, and starts nothing", async () => {
  const target = ["--harness", EXECUTOR_IDS.claudeCode];
  const atPreview = await run([...SWITCH, ...target, "--dry-run"], {
    refuse: "preview",
  });
  const atConfirm = await run(["session", "switch", "--confirm-stdin"], {
    input: await previewedFor(...target),
    refuse: "confirm",
  });
  [atPreview, atConfirm].forEach(({ code, log, stderr }) => {
    assert.equal(code, 64);
    assert.match(
      stderr,
      new RegExp(`The ${EXECUTOR_IDS.claudeCode} executor cannot fork`, "u"),
    );
    assert.match(stderr, /turnStart/u);
    assert.deepEqual(
      methods(log).filter((step) => !step.startsWith("session.switch.")),
      [],
    );
  });
});

void test("a retry confirms the same --new-session preview, gets the recorded successor and sends the handoff once", async () => {
  const retry = await run(["--json", "session", "switch", "--confirm-stdin"], {
    delivery: "duplicate",
    input: await previewedFor("--connection", SECOND_ACCOUNT, "--new-session"),
    receipt: "sent",
  });
  assert.equal(retry.code, 0);
  assert.deepEqual(methods(retry.log), [
    "session.switch.confirm",
    "start",
    "await",
    "receipt",
  ]);
  assert.equal(JSON.parse(retry.stdout).result.result.delivery, "duplicate");
});

void test("in-place switch reports failed launch non-zero and directs to session resume", async () => {
  const input = await previewedFor("--connection", SECOND_ACCOUNT);
  const syncFailed = await run(["session", "switch", "--confirm-stdin"], {
    inPlaceState: "failed",
    input,
  });
  assert.notEqual(syncFailed.code, 0);
  assert.deepEqual(methods(syncFailed.log), ["session.switch.confirm"]);
  assert.match(syncFailed.stderr, /receipt_switch_1/u);
  assert.match(syncFailed.stderr, /session_src is failed, not running/u);
  assert.match(syncFailed.stderr, /maia session resume session_src/u);
  assert.doesNotMatch(syncFailed.stderr, /retry with switch_1/u);

  const asyncFailed = await run(["session", "switch", "--confirm-stdin"], {
    input,
    state: "failed",
  });
  assert.notEqual(asyncFailed.code, 0);
  assert.deepEqual(methods(asyncFailed.log), [
    "session.switch.confirm",
    "await",
  ]);
  assert.match(asyncFailed.stderr, /receipt_switch_1/u);
  assert.match(asyncFailed.stderr, /session_src is failed, not running/u);
  assert.match(asyncFailed.stderr, /maia session resume session_src/u);
  assert.doesNotMatch(asyncFailed.stderr, /retry with switch_1/u);
});

void test("a successor that does not run keeps its handoff unsent and names the command ID to retry", async () => {
  const failed = await run(["session", "switch", "--confirm-stdin"], {
    input: await previewedFor("--model", "model-b", "--new-session"),
    state: "failed",
  });
  assert.equal(failed.code, 70);
  assert.match(failed.stderr, /session_switched is failed, not running/u);
  assert.match(failed.stderr, /command ID switch_1/u);
  assert.equal(methods(failed.log).includes("send"), false);
});

void test("session switch refuses bad input before any request", async () => {
  const piped = await previewedFor("--model", "model-b");
  const runs = await Promise.all([
    run(["session", "switch", "session_src", "--dry-run"]),
    run(["session", "switch", "--model", "model-b", "--dry-run"]),
    run([...SWITCH, "--harness", "Not_An_Id", "--dry-run"]),
    run([...SWITCH, "--model", "model-b"]),
    run([...SWITCH, "--model", "model-b", "--dry-run", "--confirm-stdin"]),
    run(["session", "switch", "session_src", "--confirm-stdin"], {
      input: piped,
    }),
    run(["session", "switch", "--model", "model-b", "--confirm-stdin"], {
      input: piped,
    }),
    run(["session", "switch", "--confirm-stdin"], { input: "{}" }),
  ]);
  assert.deepEqual(
    runs.map(({ code, log }) => [code, log]),
    runs.map(() => [64, []]),
  );
  assert.match(runs[0]?.stderr ?? "", /Name what to switch to/u);
  assert.match(runs[3]?.stderr ?? "", /--confirm-stdin/u);
  assert.match(runs[5]?.stderr ?? "", /give '--confirm-stdin' alone/u);
});
