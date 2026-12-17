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
  scriptedDependencies,
  scriptedSessionBranching,
} from "../../testing/scripted-node.js";

const at = "2026-10-03T12:00:00.000Z";
const DIGEST = "d".repeat(64);
const PROOF = "p".repeat(43);
const VALID_UNTIL = "2026-10-03T12:00:30.000Z";
const CHECKPOINT = "c".repeat(40);
const BRANCH = "maia/workspace_fork";
const HANDOFF = "Earlier turns of session_src.\n\nUser:\nask one\n";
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
const session = {
  createdAt: at,
  id: "session_fork",
  projectId: "project_1",
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: at,
  workspaceId: "workspace_1",
  workspaceRevision: "1",
} as const;
const EXECUTOR = {
  connectionId: "connection_codex",
  kind: "codex-cli",
} as const;
const worktree = {
  baseRef: CHECKPOINT,
  baseRevision: CHECKPOINT,
  branch: BRANCH,
  setup: "none",
  state: "active",
} as const;
const turn = {
  createdAt: at,
  id: "turn_1",
  input: { text: HANDOFF, type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId: session.id,
  sessionRevision: "3",
  state: "queued",
  updatedAt: at,
} as const;
const NOT_FOUND = {
  code: "resource_not_found",
  message: "No receipt.",
  retryable: false,
} as const;
const REFUSAL = {
  error: {
    code: "resource_not_found",
    message: "The Session has no completed turn with that ID.",
    retryable: false,
  },
  ok: false,
} as const;

const field = (value: unknown, name: string): unknown =>
  Reflect.get(new Object(value), name);
const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** The preview a Node answers for `parameters`: the Session at revision 4, the turn it stops at and, for a coding Session, the checkpoint. */
const previewOf = (parameters: unknown, coding: boolean) => ({
  ...(coding ? { checkpoint: CHECKPOINT } : {}),
  commandId: field(parameters, "commandId"),
  expectedRevision: "4",
  inputDigest: DIGEST,
  method: "session.fork.preview",
  path: "context-handoff",
  proof: PROOF,
  ...(field(parameters, "rerun") === undefined
    ? {}
    : { rerun: field(parameters, "rerun") }),
  sessionId: field(parameters, "sessionId"),
  turnId: text(field(parameters, "turnId")) ?? "turn_newest",
  validUntil: VALID_UNTIL,
});

/** The Session a Node creates for a confirmation, with a worktree when the confirmation names a checkpoint. */
const forkedOf = (parameters: unknown, delivery: "duplicate" | "new") => ({
  delivery,
  handoff: HANDOFF,
  method: "session.fork.confirm",
  path: "context-handoff",
  receipt: receiptOf(
    "session.create",
    String(field(parameters, "commandId")),
    session.id,
  ),
  session: {
    ...session,
    ...(field(parameters, "checkpoint") === undefined
      ? {}
      : { executor: EXECUTOR, worktree }),
  },
  sourceSessionId: field(parameters, "sessionId"),
});

/** The inbox item a person approves a bot's proposal from, as a Node names it. */
const PROPOSAL = {
  by: "person",
  expiresAt: VALID_UNTIL,
  itemId: `inbox_${"a".repeat(32)}`,
  requestDigest: DIGEST,
} as const;
/** The command ID a Node stores with a proposal, derived from its inbox item: never the caller's. */
const PROPOSED_COMMAND = `command_${"a".repeat(32)}`;

type Script = {
  readonly coding?: boolean;
  readonly delivery?: "duplicate" | "new";
  readonly input?: string;
  readonly prompt?: string;
  /** The preview is a bot's proposal. */
  readonly proposal?: boolean;
  readonly receipt?: "none" | "sent" | "unavailable";
  readonly refuse?: "confirm" | "preview";
  readonly state?: "failed" | "running";
};

const run = async (argv: readonly string[], script: Script = {}) => {
  const log: (readonly [string, unknown])[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const overrides: Partial<CliDependencies> = {
    ...NO_REMOTE_NODES,
    awaitSessionRunning: (input) =>
      Effect.sync(() => {
        log.push(["await", input.sessionId]);
        return {
          ok: true as const,
          value: {
            ...session,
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
      if (script.refuse === "preview" && method.endsWith("preview"))
        return REFUSAL;
      if (script.refuse === "confirm" && method.endsWith("confirm"))
        return REFUSAL;
      return {
        ok: true,
        result: method.endsWith("preview")
          ? {
              ...previewOf(parameters, script.coding === true),
              ...(script.proposal === true
                ? { commandId: PROPOSED_COMMAND, proposal: PROPOSAL }
                : {}),
            }
          : forkedOf(parameters, script.delivery ?? "new"),
      };
    }),
    getReceipt: (commandId) =>
      Effect.sync(() => {
        log.push(["receipt", commandId]);
        if (script.receipt === "sent")
          return {
            ok: true as const,
            value: {
              method: "receipt.get" as const,
              receipt: receiptOf("turn.send", commandId, turn.id),
              result: {},
            },
          };
        return {
          error:
            script.receipt === "unavailable"
              ? { ...NOT_FOUND, code: "node_unavailable" }
              : NOT_FOUND,
          ok: false as const,
        };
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
              session.id,
            ),
            session: { ...session, revision: "2", state: "starting" as const },
          },
        };
      }),
  };
  const code = await makeTestCli(
    scriptedDependencies(absentNodeConnector, overrides),
  )(argv, "0.0.0", {
    ...(script.prompt === undefined
      ? {}
      : { interactive: true, prompt: () => Effect.succeed(script.prompt) }),
    stderr: (chunk) => stderr.push(chunk),
    stdin: () => Effect.succeed(script.input ?? ""),
    stdout: (chunk) => stdout.push(chunk),
  });
  return { code, log, stderr: stderr.join(""), stdout: stdout.join("") };
};

const FORK = ["session", "fork", "session_src", "--command-id", "fork_1"];
const CONFIRM = ["session", "fork", "--confirm-stdin"];
const methods = (log: readonly (readonly [string, unknown])[]) =>
  log.map(([step]) => step);

/** The preview a person pipes to `--confirm-stdin`: the `--json --dry-run` output. */
const previewedFor = async (script: Script = {}, ...extra: string[]) => {
  const { stdout } = await run(
    ["--json", ...FORK, ...extra, "--dry-run"],
    script,
  );
  return stdout;
};

void test("session fork --dry-run previews the turn and checkpoint, sends nothing else and keeps the proof out of text", async () => {
  const json = await run([
    "--json",
    ...FORK,
    "--turn",
    "turn_two",
    "--dry-run",
  ]);
  assert.equal(json.code, 0);
  assert.deepEqual(json.log, [
    [
      "session.fork.preview",
      { commandId: "fork_1", sessionId: "session_src", turnId: "turn_two" },
    ],
  ]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "session.fork.preview",
    result: previewOf(
      { commandId: "fork_1", sessionId: "session_src", turnId: "turn_two" },
      false,
    ),
  });
  const human = await run([...FORK, "--dry-run"], { coding: true });
  assert.match(human.stdout, /^Turn: +turn_newest$/mu);
  assert.match(human.stdout, new RegExp(`^Checkpoint: +${CHECKPOINT}$`, "mu"));
  assert.match(human.stdout, /^Revision: +4$/mu);
  assert.equal(human.stdout.includes(PROOF), false);
  assert.deepEqual(methods(human.log), ["session.fork.preview"]);
});

void test("a piped preview creates the new Session, starts it and sends the handoff as its first turn", async () => {
  const confirmed = await run(["--json", ...CONFIRM], {
    input: await previewedFor({}, "--turn", "turn_two"),
  });
  assert.equal(confirmed.code, 0);
  assert.deepEqual(confirmed.log, [
    [
      "session.fork.confirm",
      {
        commandId: "fork_1",
        expectedRevision: "4",
        inputDigest: DIGEST,
        proof: PROOF,
        sessionId: "session_src",
        turnId: "turn_two",
        validUntil: VALID_UNTIL,
      },
    ],
    [
      "start",
      {
        commandId: "fork_1.start",
        expectedRevision: "1",
        sessionId: session.id,
      },
    ],
    ["await", session.id],
    [
      "send",
      {
        commandId: "fork_1.send",
        expectedRevision: "3",
        prompt: HANDOFF,
        sessionId: session.id,
      },
    ],
  ]);
  assert.deepEqual(JSON.parse(confirmed.stdout).result, {
    command: "session.fork.confirm",
    result: {
      delivery: "new",
      path: "context-handoff",
      receiptId: "receipt_fork_1",
      sessionId: session.id,
      sourceSessionId: "session_src",
      turnId: turn.id,
    },
  });
});

void test("a bot's proposal is a person's to approve in the inbox: piped or with --yes, the CLI confirms nothing", async () => {
  const piped = await run(["--json", ...CONFIRM], {
    input: JSON.stringify({
      ...previewOf(
        { commandId: PROPOSED_COMMAND, sessionId: "session_src" },
        false,
      ),
      proposal: PROPOSAL,
    }),
  });
  assert.equal(piped.code, 64);
  assert.match(
    piped.stdout + piped.stderr,
    new RegExp(`maia inbox approve ${PROPOSAL.itemId}`, "u"),
  );
  assert.deepEqual(piped.log, []);
  const yes = await run([...FORK, "--yes"], { proposal: true });
  assert.equal(yes.code, 70);
  assert.deepEqual(methods(yes.log), ["session.fork.preview"]);
});

void test("a coding Session's confirmation carries its checkpoint and reports the new branch", async () => {
  const confirmed = await run(CONFIRM, {
    coding: true,
    input: await previewedFor({ coding: true }),
  });
  assert.equal(confirmed.code, 0);
  assert.equal(field(field(confirmed.log[0], "1"), "checkpoint"), CHECKPOINT);
  [
    ["delivery", "new"],
    ["path", "context-handoff"],
    ["receiptId", "receipt_fork_1"],
    ["sessionId", session.id],
    ["sourceSessionId", "session_src"],
    ["turnId", turn.id],
    ["branch", BRANCH],
  ].forEach(([label = "", value = ""]) => {
    assert.match(confirmed.stdout, new RegExp(`^${label}: +${value}$`, "mu"));
  });
});

void test("a person at a terminal sees the preview and confirms with y; any other answer changes nothing", async () => {
  const yes = await run(FORK, { prompt: "y" });
  assert.equal(yes.code, 0);
  assert.match(yes.stderr, /^Turn: +turn_newest$/mu);
  assert.deepEqual(methods(yes.log), [
    "session.fork.preview",
    "session.fork.confirm",
    "start",
    "await",
    "send",
  ]);
  const no = await run(FORK, { prompt: "n" });
  assert.equal(no.code, 1);
  assert.deepEqual(methods(no.log), ["session.fork.preview"]);
  assert.match(no.stderr, /Cancelled; nothing changed\./u);
});

void test("a retry confirms the same preview, gets the recorded Session and sends the handoff once", async () => {
  const retry = await run(["--json", ...CONFIRM], {
    delivery: "duplicate",
    input: await previewedFor(),
    receipt: "sent",
  });
  assert.equal(retry.code, 0);
  assert.deepEqual(methods(retry.log), [
    "session.fork.confirm",
    "start",
    "await",
    "receipt",
  ]);
  assert.equal(JSON.parse(retry.stdout).result.result.delivery, "duplicate");
  assert.equal(JSON.parse(retry.stdout).result.result.turnId, turn.id);
});

void test("a receipt lookup that fails for another reason stops before any send", async () => {
  const lookup = await run(CONFIRM, {
    delivery: "duplicate",
    input: await previewedFor(),
    receipt: "unavailable",
  });
  assert.equal(lookup.code, 69);
  assert.equal(methods(lookup.log).includes("send"), false);
});

void test("a forked Session that does not run keeps its handoff unsent and names the command ID to retry", async () => {
  const failed = await run(CONFIRM, {
    input: await previewedFor(),
    state: "failed",
  });
  assert.equal(failed.code, 70);
  assert.match(failed.stderr, /session_fork is failed, not running/u);
  assert.match(failed.stderr, /command ID fork_1/u);
  assert.deepEqual(methods(failed.log), [
    "session.fork.confirm",
    "start",
    "await",
  ]);
});

void test("a refused fork reports the Node's reason and starts nothing", async () => {
  const atPreview = await run([...FORK, "--turn", "turn_absent", "--dry-run"], {
    refuse: "preview",
  });
  const atConfirm = await run(CONFIRM, {
    input: await previewedFor(),
    refuse: "confirm",
  });
  [atPreview, atConfirm].forEach(({ code, log, stderr }) => {
    assert.equal(code, 66);
    assert.match(stderr, /no completed turn with that ID/u);
    assert.deepEqual(
      methods(log).filter((step) => !step.startsWith("session.fork.")),
      [],
    );
  });
});

void test("session fork --rerun previews a retry of the turn, and --text an edit, then confirms it", async () => {
  const rerun = async (...extra: string[]) => {
    const previewed = await run([
      ...FORK,
      "--turn",
      "turn_two",
      "--rerun",
      ...extra,
      "--dry-run",
    ]);
    return { human: previewed.stdout, sent: previewed.log[0]?.[1] };
  };
  const retry = await rerun();
  const edit = await rerun("--text", "ask two, edited");
  const base = {
    commandId: "fork_1",
    sessionId: "session_src",
    turnId: "turn_two",
  };

  assert.deepEqual(retry.sent, { ...base, rerun: {} });
  assert.deepEqual(edit.sent, { ...base, rerun: { text: "ask two, edited" } });
  assert.match(retry.human, /^Rerun: +retry$/mu);
  assert.match(edit.human, /^Rerun: +edit$/mu);
  const confirmed = await run(CONFIRM, {
    input: await previewedFor(
      {},
      "--turn",
      "turn_two",
      "--rerun",
      "--text",
      "edited",
    ),
  });
  assert.equal(confirmed.code, 0);
  assert.deepEqual(field(confirmed.log[0]?.[1], "rerun"), { text: "edited" });
});

void test("session fork refuses bad input before any request", async () => {
  const piped = await previewedFor();
  const runs = await Promise.all([
    run(["session", "fork", "--dry-run"]),
    run([...FORK]),
    run([...FORK, "--bogus", "x", "--dry-run"]),
    run([...FORK, "--dry-run", "--confirm-stdin"]),
    run(["session", "fork", "session_src", "--confirm-stdin"], {
      input: piped,
    }),
    run(["session", "fork", "--turn", "turn_two", "--confirm-stdin"], {
      input: piped,
    }),
    run(CONFIRM, { input: "{}" }),
    run([...FORK, "--turn", "turn_two", "--text", "edited", "--dry-run"]),
    run([...FORK, "--rerun", "--dry-run"]),
    run(["session", "fork", "--rerun", "--confirm-stdin"], { input: piped }),
  ]);
  assert.deepEqual(
    runs.map(({ code, log }) => [code, log]),
    runs.map(() => [64, []]),
  );
  assert.match(runs[1]?.stderr ?? "", /--confirm-stdin/u);
  assert.match(runs[4]?.stderr ?? "", /give '--confirm-stdin' alone/u);
  assert.match(
    runs[7]?.stderr ?? "",
    /--text edits the turn a fork reruns: give --rerun/u,
  );
  assert.match(runs[8]?.stderr ?? "", /--rerun names its turn: give --turn/u);
});
