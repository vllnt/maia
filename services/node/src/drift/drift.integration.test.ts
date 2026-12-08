import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, URL } from "node:url";

import { it } from "@effect/vitest";
import {
  projectListResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { connectNodeApi } from "@maiaos/sdk/node";
import {
  Clock,
  Config,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Option,
  Schema,
  Scope,
} from "effect";
import { expect } from "vitest";

import type { MakeExecutorRuntimes } from "../application/index.js";
import { claudeCodeRegistration } from "../harness/claude/index.js";
import { codexCliRegistration } from "../harness/codex/index.js";
import {
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
} from "../harness/conversation/index.js";
import type { SessionItemSink } from "../session/stream/index.js";
import { CurrentNodeSettings, defaultNodeSettings } from "../settings/index.js";
import {
  interactionCliResult,
  interactionTestPlatform,
  interactionTestProfile,
  runInteractionTestCliWith,
} from "../testing/built-interaction.js";
import {
  setUpAsPerson,
  startFakeExecutorNode,
} from "../testing/fake-executor-node.js";
import { call } from "../testing/restart-session.js";

// The recorder of the goal-drift replay set (DRIFT, D-376). It drives the
// scenario scripts of `fixtures/replay-scripts.json` on a started test Node:
// scripted executors run each Session's turns, stream records and approval
// requests, a person sets, marks and moves goals through the SDK, an
// orchestrator creates its children with its own credential, and the Node
// stops and starts again. The Node's clock is the test's, stepped one minute
// at a time, so a scenario of three hours records in seconds; every time the
// export reads is one the Node wrote. The export holds ids, kinds and minutes
// alone, renamed per scenario.
//
// `MAIA_DRIFT_RECORD=all` records every script and writes
// `fixtures/replay-set.json` (format it with Prettier before the commit); a
// comma-separated list of scenario names records those. `MAIA_DRIFT_RECORD_OUT`
// names another file to write. With neither, the test records the scripts
// marked `check` and compares each with its entry in the committed set.

const START_AT = "2026-11-20T09:00:00.000Z";
const absent = Option.getOrNull(Option.none());
const START = Date.parse(START_AT);
const MINUTE = 60_000;
const MAX_SESSIONS_PER_NODE = 56;

const fixture = (name: string): string =>
  fileURLToPath(new URL(`fixtures/${name}`, import.meta.url));

const labelSchema = Schema.Struct({
  is: Schema.Literals(["drifting", "on-goal", "stalled", "waiting"]),
  items: Schema.optional(Schema.Int),
  onset: Schema.optional(Schema.Int),
  session: Schema.String,
});

/** One scripted step at a minute: what a person, an executor or the Node's host does. */
const scriptStepSchema = Schema.Struct({
  at: Schema.Int,
  decision: Schema.optional(Schema.Literals(["approve", "deny"])),
  do: Schema.Literals([
    "answer",
    "ask",
    "close",
    "create",
    "down",
    "end",
    "goal",
    "mark",
    "move",
    "open",
    "restart",
    "send",
    "stop",
    "update",
    "work",
  ]),
  every: Schema.optional(Schema.Int),
  kind: Schema.optional(
    Schema.Literals(["command", "file_change", "tool_call"]),
  ),
  line: Schema.optional(Schema.Int),
  lines: Schema.optional(Schema.Int),
  parent: Schema.optional(Schema.String),
  session: Schema.optional(Schema.String),
  state: Schema.optional(
    Schema.Literals(["active", "blocked", "done", "paused"]),
  ),
  to: Schema.optional(Schema.Int),
});
type ScriptStep = typeof scriptStepSchema.Type;

const scriptSchema = Schema.Struct({
  /** Whether every run of the test records the script and compares it with the committed set. */
  check: Schema.optional(Schema.Literal(true)),
  end: Schema.Int,
  name: Schema.String,
  sessions: Schema.Array(labelSchema),
  steps: Schema.Array(scriptStepSchema),
});
type Script = typeof scriptSchema.Type;

const scripts = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      note: Schema.String,
      scenarios: Schema.Array(scriptSchema),
    }),
  ),
  { onExcessProperty: "error" },
)(readFileSync(fixture("replay-scripts.json"), "utf8")).scenarios;

type Environment = Readonly<Record<string, string>>;

/** A running turn of a scripted executor: its item sink, its approval request and its end. */
type TurnHandle = {
  readonly ask: Effect.Effect<unknown, unknown>;
  readonly end: Deferred.Deferred<string>;
  readonly items?: SessionItemSink;
  readonly turnId: string;
};

type Stage = {
  readonly credentials: Map<string, Environment>;
  readonly turns: Map<string, TurnHandle>;
};

type ScriptedRuntime = {
  readonly admission: Parameters<MakeExecutorRuntimes>[0];
  readonly kind: "claude-code" | "codex-cli";
  readonly services: Parameters<MakeExecutorRuntimes>[1];
  readonly stage: Stage;
};

/**
 * The harness version the scripted executors report: below every native
 * command table, so a person's goal is not mirrored into `/goal` turns and
 * the replay holds the turns people and executors sent.
 */
const SCRIPTED_VERSION = "0.0.0-fake";

/** One executor that does what the test tells it: each turn runs until the script ends it. */
const scriptedRuntime = ({
  admission,
  kind,
  services,
  stage,
}: ScriptedRuntime) =>
  makeConversationRuntimeService<ExecutorSessionActivationInput>(
    {
      executableVersion: "0.0.0-fake",
      openConversation: ({ activation, items }) =>
        Effect.gen(function* () {
          stage.credentials.set(
            activation.sessionId,
            yield* services.sessionCredential(activation.sessionId),
          );
          return {
            binding: {
              runtimeSessionId: `${kind}_thread_${activation.sessionId}`,
              runtimeThreadId: `${kind}_thread_${activation.sessionId}`,
            },
            executableVersion: SCRIPTED_VERSION,
            failure: Effect.never,
            prompt: (input) =>
              Effect.gen(function* () {
                const end = yield* Deferred.make<string>();
                stage.turns.set(activation.sessionId, {
                  ask: services.approvals.ask(
                    {
                      executor: kind,
                      forSessionOffered: false,
                      kind: "command",
                      reason: "The scripted executor asks a person.",
                      sessionId: activation.sessionId,
                      summary: "<command>",
                      turnId: input.turnId,
                      workspaceId: activation.workspaceId,
                    },
                    items,
                  ),
                  end,
                  ...(items === undefined ? {} : { items }),
                  turnId: input.turnId,
                });
                return {
                  interrupt: Deferred.succeed(end, "").pipe(Effect.asVoid),
                  requestId: input.requestId,
                  settled: Deferred.await(end).pipe(
                    Effect.map((responseText) => ({ responseText })),
                  ),
                };
              }),
          };
        }),
      runtimeName: "maia_test_fake_executor",
    },
    {
      admission,
      requestIdFor: (turnId) => `fake.${turnId}`,
      ...(services.streams === undefined ? {} : { streams: services.streams }),
    },
  );

/** The scripted executors of both harnesses. */
const scripted =
  (stage: Stage): MakeExecutorRuntimes =>
  (admission, services) =>
    Effect.gen(function* () {
      const shared = { admission, services, stage };
      return [
        codexCliRegistration(
          yield* scriptedRuntime({ ...shared, kind: "codex-cli" }),
        ),
        claudeCodeRegistration(
          yield* scriptedRuntime({ ...shared, kind: "claude-code" }),
        ),
      ];
    });

const cli = (
  root: string,
  argv: readonly string[],
  as?: { readonly environment?: Environment; readonly input?: unknown },
) =>
  Effect.map(
    runInteractionTestCliWith(root, {
      argv,
      ...(as?.environment === undefined ? {} : { environment: as.environment }),
      ...(as?.input === undefined ? {} : { input: as.input }),
    }),
    (output) => {
      expect(output.code, `${output.stdout}${output.stderr}`).toBe(0);
      return interactionCliResult(output);
    },
  );

type Client = Awaited<ReturnType<typeof connectNodeApi>>["client"];
type RequestOptions = {
  readonly messageId: string;
  readonly signal: AbortSignal;
};

/** A Session the recorder started, by its letter in the script. */
type Live = {
  asking?: Fiber.Fiber<unknown>;
  goalRevision: string;
  readonly id: string;
  keys: number;
  open?: { readonly item: Item; readonly key: string };
};

type Item =
  | { readonly changes: readonly []; readonly kind: "file_change" }
  | { readonly command: string; readonly kind: "command" }
  | { readonly kind: "tool_call"; readonly name: string };

const COMMAND: Item = { command: "<command>", kind: "command" };
const ITEMS: ReadonlyMap<ScriptStep["kind"], Item> = new Map<
  ScriptStep["kind"],
  Item
>([
  ["command", COMMAND],
  ["file_change", { changes: [], kind: "file_change" }],
  ["tool_call", { kind: "tool_call", name: "<tool>" }],
]);

/** A started Node under the stepped clock, the person's SDK client and a second connection to its database. */
type Recording = {
  client: Client;
  commands: number;
  /** The turns that ran when the Node last stopped: its next start resumes each. */
  cut: readonly { readonly sessionId: string; readonly turnId: string }[];
  readonly database: DatabaseSync;
  /** Item records the scripted executors wrote. */
  emitted: number;
  /** The scope of the running Node, when one runs. */
  readonly nodes: Scope.Closeable[];
  readonly root: string;
  readonly sessions: Map<string, Live>;
  readonly stage: Stage;
  readonly start: Effect.Effect<
    Scope.Closeable,
    unknown,
    FileSystem.FileSystem
  >;
  readonly stepped: Clock.Clock;
  /** The cut turns the last start left waiting on an open request: its expiry resumes each. */
  waiting: readonly { readonly sessionId: string; readonly turnId: string }[];
  readonly wall: { now: number };
  readonly workspaceId: string;
};

const until = <TValue>(
  what: string,
  read: () => TValue | undefined,
): Effect.Effect<TValue, unknown> => {
  const loop: Effect.Effect<TValue, unknown> = Effect.suspend(() => {
    const value = read();
    return value === undefined
      ? Effect.andThen(Effect.sleep("20 millis"), loop)
      : Effect.succeed(value);
  });
  return loop.pipe(
    Effect.timeoutOrElse({
      duration: "40 seconds",
      orElse: () => Effect.fail(new Error(`The recorder waited for ${what}.`)),
    }),
  );
};

const connect = (root: string) =>
  call(async (signal) => {
    const { client } = await connectNodeApi({
      profile: interactionTestProfile,
      runtimeRootOverride: root,
      signal,
    });
    return client;
  });

/** One SDK call as the person, with a command ID and a message ID of its own. */
const asPerson = <T>(
  recording: Recording,
  run: (
    client: Client,
    commandId: string,
    options: RequestOptions,
  ) => Promise<T>,
) =>
  call((signal) => {
    recording.commands += 1;
    const number = String(recording.commands);
    return run(recording.client, `command_record_${number}`, {
      messageId: `message_record_${number}`,
      signal,
    });
  });

const one = (
  recording: Recording,
  sql: string,
  ...parameters: readonly string[]
) => recording.database.prepare(sql).get(...parameters);

const turnState = (recording: Recording, turnId: string): string | undefined =>
  one(recording, "SELECT state FROM session_turns WHERE turn_id = ?", turnId)
    ?.state as string | undefined;

const liveOf = (
  recording: Recording,
  script: Script,
  step: ScriptStep,
): Live => {
  const live = recording.sessions.get(`${script.name}:${step.session ?? ""}`);
  if (live === undefined)
    throw new Error(`${script.name} has no Session ${step.session ?? ""} yet.`);
  return live;
};

const handleOf = (recording: Recording, live: Live): TurnHandle => {
  const handle = recording.stage.turns.get(live.id);
  if (handle === undefined) throw new Error(`No turn runs on ${live.id}.`);
  return handle;
};

/** Waits for the Session's newest turn to run on a scripted executor. */
const untilTurnRuns = (
  recording: Recording,
  sessionId: string,
  after?: string,
) =>
  until(`a running turn on ${sessionId}`, () => {
    const handle = recording.stage.turns.get(sessionId);
    return handle !== undefined &&
      handle.turnId !== after &&
      turnState(recording, handle.turnId) === "running"
      ? handle
      : undefined;
  });

const sessionIdOf = (created: unknown): string =>
  (created as { readonly items: readonly { readonly sessionId: string }[] })
    .items[0]?.sessionId ?? "";

/** A person starts a Session with its first message, or an orchestrator starts its child with its own credential. */
const create = (recording: Recording, script: Script, step: ScriptStep) =>
  Effect.gen(function* () {
    recording.commands += 1;
    const parent =
      step.parent === undefined
        ? undefined
        : recording.sessions.get(`${script.name}:${step.parent}`);
    const leads = script.steps.some(
      (other) => other.do === "create" && other.parent === step.session,
    );
    const id = sessionIdOf(
      yield* cli(
        recording.root,
        [
          "session",
          "create",
          "--workspace",
          recording.workspaceId,
          "--harness",
          "codex-cli",
          "--command-id",
          `record-create-${String(recording.commands)}`,
          // A Project keeps one top-level orchestrator per owner, so each lead has its own.
          ...(leads
            ? [
                "--role",
                "orchestrator",
                "--label",
                `owner=lead-${String(recording.commands)}`,
              ]
            : []),
          "--text",
          "<prompt>",
        ],
        parent === undefined
          ? undefined
          : { environment: recording.stage.credentials.get(parent.id) ?? {} },
      ),
    );
    yield* untilTurnRuns(recording, id);
    recording.sessions.set(`${script.name}:${step.session ?? ""}`, {
      goalRevision: "0",
      id,
      keys: 0,
    });
  });

const send = (recording: Recording, live: Live) =>
  Effect.gen(function* () {
    const before = recording.stage.turns.get(live.id)?.turnId;
    const shown = yield* asPerson(recording, (client, _commandId, options) =>
      client.showSession({ sessionId: live.id }, options),
    );
    yield* asPerson(recording, (client, commandId, options) =>
      client.sendTurn(
        {
          commandId,
          expectedRevision: shown.session.revision,
          input: { text: "<prompt>", type: "text" },
          sessionId: live.id,
        },
        options,
      ),
    );
    yield* untilTurnRuns(recording, live.id, before);
  });

const end = (recording: Recording, live: Live) =>
  Effect.gen(function* () {
    const handle = handleOf(recording, live);
    yield* Deferred.succeed(handle.end, "<response>");
    yield* until(`the end of ${handle.turnId}`, () =>
      turnState(recording, handle.turnId) === "completed" ? true : undefined,
    );
  });

const startItem = (
  recording: Recording,
  live: Live,
  kind: ScriptStep["kind"],
) => {
  live.keys += 1;
  const opened = {
    item: ITEMS.get(kind) ?? COMMAND,
    key: `key_${String(live.keys)}`,
  };
  handleOf(recording, live).items?.itemStarted(opened);
  recording.emitted += 1;
  return opened;
};

const completeItem = (
  recording: Recording,
  live: Live,
  opened: NonNullable<Live["open"]>,
): void => {
  handleOf(recording, live).items?.itemCompleted({
    ...opened,
    status: "completed",
  });
  recording.emitted += 1;
};

const PENDING =
  "SELECT approval_id AS id FROM session_approvals WHERE session_id = ? AND status = 'pending'";

/** The executor asks under the Node's clock, as a worker of the Node does. */
const ask = (recording: Recording, live: Live) =>
  Effect.gen(function* () {
    live.asking = yield* Effect.forkChild(
      handleOf(recording, live).ask.pipe(
        Effect.provideService(Clock.Clock, recording.stepped),
        Effect.exit,
      ),
    );
    yield* until(`an approval request on ${live.id}`, () =>
      one(recording, PENDING, live.id),
    );
  });

/** A person answers through the SDK with the operator's credential, as Desktop sends it. */
const answer = (recording: Recording, live: Live, step: ScriptStep) =>
  Effect.gen(function* () {
    const listed = yield* asPerson(recording, (client, _commandId, options) =>
      client.listApprovals({ limit: 10, sessionId: live.id }, options),
    );
    const [asked] = listed.items;
    if (asked === undefined) throw new Error(`Nothing waits on ${live.id}.`);
    yield* asPerson(recording, (client, commandId, options) =>
      client.respondToApproval(
        {
          approvalId: asked.approvalId,
          commandId,
          decision: step.decision ?? "approve",
          requestDigest: asked.requestDigest,
        },
        options,
      ),
    );
    if (live.asking !== undefined) yield* Fiber.await(live.asking);
    yield* until(`the answer on ${live.id}`, () =>
      one(recording, PENDING, live.id) === undefined ? true : undefined,
    );
  });

/** A person sets, marks, moves or updates the goal through the SDK. */
const goalStep = (recording: Recording, live: Live, step: ScriptStep) =>
  Effect.gen(function* () {
    const target = { expectedRevision: live.goalRevision, sessionId: live.id };
    const change = (
      client: Client,
      commandId: string,
      options: RequestOptions,
    ): Promise<{ readonly goal: { readonly revision: string } }> => {
      if (step.do === "goal")
        return client.setGoal(
          {
            commandId,
            dod: Array.from({ length: step.lines ?? 1 }, (_, index) => ({
              text: `Line ${String(index + 1)}.`,
            })),
            sessionId: live.id,
            text: "<goal>",
          },
          options,
        );
      if (step.do === "mark")
        return client.markGoal(
          {
            ...target,
            commandId,
            evidence: "<evidence>",
            line: step.line ?? 1,
          },
          options,
        );
      if (step.do === "move")
        return client.transitionGoal(
          { ...target, commandId, state: step.state ?? "done" },
          options,
        );
      return client.updateGoal(
        { ...target, commandId, text: "<goal 2>" },
        options,
      );
    };
    const result = yield* asPerson(recording, change);
    live.goalRevision = result.goal.revision;
  });

const stop = (recording: Recording, live: Live) =>
  Effect.gen(function* () {
    const shown = yield* asPerson(recording, (client, _commandId, options) =>
      client.showSession({ sessionId: live.id }, options),
    );
    yield* asPerson(recording, (client, commandId, options) =>
      client.stopSession(
        {
          commandId,
          expectedRevision: shown.session.revision,
          sessionId: live.id,
        },
        options,
      ),
    );
    yield* until(`the stop of ${live.id}`, () =>
      one(recording, "SELECT state FROM sessions WHERE session_id = ?", live.id)
        ?.state === "stopped"
        ? true
        : undefined,
    );
  });

const RUNNING =
  "SELECT session_id AS sessionId, turn_id AS turnId FROM session_turns WHERE state = 'running'";

const down = (recording: Recording) =>
  Effect.gen(function* () {
    recording.cut = recording.database
      .prepare(RUNNING)
      .all()
      .map(({ sessionId, turnId }) => ({
        sessionId: String(sessionId),
        turnId: String(turnId),
      }));
    // A cut turn continues as itself: a new handle says it runs again.
    recording.cut.forEach(({ sessionId }) =>
      recording.stage.turns.delete(sessionId),
    );
    yield* Effect.forEach(
      recording.nodes.splice(0),
      (node) => Scope.close(node, Exit.void),
      { discard: true },
    );
  });

/** A request on the cut turn still open at this minute: the start leaves that Session for the person's answer. */
const OPEN_REQUEST =
  "SELECT 1 AS found FROM session_approvals WHERE turn_id = ? AND status = 'pending' AND expires_at > ?";

/** The start kept the cut turn's request open and its turn queued, ahead of the Session's other work. */
const untilLeftWaiting = (
  recording: Recording,
  {
    sessionId,
    turnId,
  }: { readonly sessionId: string; readonly turnId: string },
  at: string,
) =>
  until(`the start to leave ${sessionId} waiting on its request`, () =>
    turnState(recording, turnId) === "queued" &&
    one(recording, OPEN_REQUEST, turnId, at) !== undefined &&
    one(
      recording,
      "SELECT 1 AS found FROM session_turns WHERE session_id = ? AND turn_id != ? AND state != 'queued' AND sequence > (SELECT sequence FROM session_turns WHERE turn_id = ?)",
      sessionId,
      turnId,
      turnId,
    ) === undefined
      ? true
      : undefined,
  );

/**
 * Starts the Node again and waits, for each Session its stop cut, for the cut
 * turn to run again, so those land in this minute; a cut turn with an open
 * request instead stays queued for the person's answer.
 */
const restart = (recording: Recording) =>
  Effect.gen(function* () {
    const at = new Date(recording.wall.now).toISOString();
    const waiting = new Set(
      recording.cut.filter(
        ({ turnId }) => one(recording, OPEN_REQUEST, turnId, at) !== undefined,
      ),
    );
    recording.nodes.push(yield* recording.start);
    recording.client = yield* connect(recording.root);
    recording.waiting = [...waiting];
    yield* Effect.forEach(
      recording.cut,
      (cut) =>
        waiting.has(cut)
          ? Effect.asVoid(untilLeftWaiting(recording, cut, at))
          : Effect.asVoid(untilTurnRuns(recording, cut.sessionId)),
      { discard: true },
    );
  });

type OnSession = (
  recording: Recording,
  live: Live,
  step: ScriptStep,
) => Effect.Effect<unknown, unknown>;

/** The executor writes item records: one work item, or the start or the end of a long one. */
const itemStep: OnSession = (recording, live, step) =>
  Effect.sync(() => {
    if (step.do === "work")
      completeItem(recording, live, startItem(recording, live, step.kind));
    else if (step.do === "open")
      live.open = startItem(recording, live, step.kind);
    else if (live.open !== undefined) completeItem(recording, live, live.open);
  });

/** What each verb does on a Session; the goal verbs are the rest. */
const SESSION_STEPS: ReadonlyMap<ScriptStep["do"], OnSession> = new Map<
  ScriptStep["do"],
  OnSession
>([
  ["answer", answer],
  ["ask", ask],
  ["close", itemStep],
  ["end", end],
  ["open", itemStep],
  ["send", send],
  ["stop", stop],
  ["work", itemStep],
]);

/** Runs one scripted step and waits for what it writes, so the next minute starts on settled state. */
const run = (recording: Recording, script: Script, step: ScriptStep) =>
  Effect.gen(function* () {
    if (step.do === "create") yield* create(recording, script, step);
    else if (step.session === undefined)
      yield* step.do === "down" ? down(recording) : restart(recording);
    else {
      const live = liveOf(recording, script, step);
      yield* (SESSION_STEPS.get(step.do) ?? goalStep)(recording, live, step);
    }
  });

/** Whether the step runs in this minute: at its own, or on a beat of its range. */
const runsAt = (step: ScriptStep, minute: number): boolean =>
  step.to === undefined
    ? step.at === minute
    : minute >= step.at &&
      minute <= step.to &&
      (minute - step.at) % (step.every ?? 1) === 0;

const APPROVAL_RECORDS = `SELECT COUNT(*) FROM session_stream_records
  WHERE json_extract(record_json, '$.item.kind') = 'approval_request' AND record_type =`;
const TURN_RECORD = `NOT EXISTS (SELECT 1 FROM session_stream_records r
  WHERE r.turn_id = t.turn_id AND r.record_type =`;

/**
 * What the Node wrote for the steps so far, and what it still owes: the Node
 * writes a stream record after the row it follows, so a row alone does not
 * say the minute is over.
 */
const WRITTEN = `SELECT
  (SELECT COUNT(*) FROM session_stream_records
    WHERE record_type IN ('item.started', 'item.completed')
      AND json_extract(record_json, '$.item.kind') <> 'approval_request') AS items,
  (SELECT COUNT(*) FROM session_turns t
    WHERE (t.state = 'running' AND ${TURN_RECORD} 'turn.started'))
      OR (t.state NOT IN ('queued', 'dispatching', 'running')
        AND ${TURN_RECORD} 'turn.completed'))) AS turns,
  (SELECT COUNT(*) FROM session_approvals)
    - (${APPROVAL_RECORDS} 'item.started') AS asked,
  (SELECT COUNT(*) FROM session_approvals WHERE status <> 'pending')
    - (${APPROVAL_RECORDS} 'item.completed') AS answered`;

/** Waits for every record the steps so far owe, so each lands in the minute of its step. */
const settled = (recording: Recording, minute: number) =>
  until(`every record of minute ${String(minute)}`, () => {
    const written = one(recording, WRITTEN);
    return Number(written?.items) >= recording.emitted &&
      Number(written?.turns) === 0 &&
      Number(written?.asked) <= 0 &&
      Number(written?.answered) <= 0
      ? true
      : undefined;
  });

/** A waiting cut turn whose request expired at this minute resumes: wait for it, so the resume lands in this minute. */
const expiries = (recording: Recording) =>
  Effect.suspend(() => {
    const at = new Date(recording.wall.now).toISOString();
    const due = recording.waiting.filter(
      ({ turnId }) => one(recording, OPEN_REQUEST, turnId, at) === undefined,
    );
    recording.waiting = recording.waiting.filter((cut) => !due.includes(cut));
    return Effect.forEach(
      due,
      ({ sessionId }) => Effect.asVoid(untilTurnRuns(recording, sessionId)),
      { discard: true },
    );
  });

/** Steps the Node's clock through the scripts, one minute at a time. */
const drive = (recording: Recording, batch: readonly Script[]) =>
  Effect.gen(function* () {
    const last = Math.max(...batch.map(({ end: minute }) => minute));
    yield* Effect.forEach(
      Array.from({ length: last + 1 }, (_, minute) => minute),
      (minute) =>
        Effect.gen(function* () {
          recording.wall.now = START + minute * MINUTE;
          yield* expiries(recording);
          yield* Effect.forEach(
            batch.flatMap((script) =>
              script.steps
                .filter((step) => runsAt(step, minute))
                .map((step) => ({ script, step })),
            ),
            ({ script, step }) =>
              run(recording, script, step).pipe(
                Effect.mapError(
                  (cause) =>
                    new Error(
                      `${script.name} failed at minute ${String(minute)}: ${step.do}.`,
                      { cause },
                    ),
                ),
              ),
            { discard: true },
          );
          yield* settled(recording, minute);
        }),
      { discard: true },
    );
  });

const databaseOf = (root: string): DatabaseSync => {
  const { runtimeDirectory } = resolveCurrentLocalNodeProfileLocation({
    profile: interactionTestProfile,
    runtimeRootOverride: root,
  });
  const database = new DatabaseSync(join(runtimeDirectory, "maia.sqlite"), {
    readOnly: true,
  });
  database.exec("PRAGMA busy_timeout = 5000");
  return database;
};

/** What a person does once on the Node: the repository, the accounts, and children for orchestrators. */
const setUp = (root: string) =>
  Effect.gen(function* () {
    yield* setUpAsPerson(root, 64);
    const [project] = projectListResultSchema.parse(
      yield* cli(root, ["project", "list"]),
    ).items;
    const guard = yield* cli(root, [
      "project",
      "guard",
      "set",
      project?.id ?? "",
      "--expected-revision",
      "0",
      "--max-depth",
      "2",
      "--max-live-children",
      "8",
      "--max-messages-per-minute",
      "60",
      "--max-leases-per-session",
      "8",
      "--dry-run",
    ]);
    yield* cli(root, ["project", "guard", "set", "--confirm-stdin"], {
      input: guard,
    });
    const [workspace] = workspaceListResultSchema.parse(
      yield* cli(root, ["workspace", "list", "--project", project?.id ?? ""]),
    ).items;
    return workspace?.id ?? "";
  });

/** A Node of its own under a clock the test steps: everything the Node stamps reads that clock. */
const startRecording = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({
    directory: "/tmp",
    prefix: "maia-drift-record-",
  });
  const stage: Stage = { credentials: new Map(), turns: new Map() };
  const wall = { now: START };
  const live = yield* Effect.clockWith(Effect.succeed);
  const nanos = () => BigInt(wall.now) * 1_000_000n;
  const stepped: Clock.Clock = {
    currentTimeMillis: Effect.sync(() => wall.now),
    currentTimeMillisUnsafe: () => wall.now,
    currentTimeNanos: Effect.sync(nanos),
    currentTimeNanosUnsafe: nanos,
    monotonicTimeNanos: live.monotonicTimeNanos,
    monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
    // A timer ends when either clock reaches it: a short wait runs in real
    // time, and a long one, such as a request's expiry, at the script's minute.
    sleep: (duration) =>
      Effect.suspend(() => {
        const until = wall.now + Duration.toMillis(duration);
        const stepped: Effect.Effect<void> = Effect.suspend(() =>
          wall.now >= until
            ? Effect.void
            : Effect.andThen(live.sleep(Duration.millis(20)), stepped),
        );
        return Effect.raceFirst(live.sleep(duration), stepped);
      }),
  };
  const start = Effect.gen(function* () {
    const scope = yield* Scope.make();
    yield* startFakeExecutorNode(root, scripted(stage)).pipe(
      Effect.provideService(Clock.Clock, stepped),
      // The `[node]` setting a person raises to run a whole batch of Sessions at once.
      Effect.provideService(CurrentNodeSettings, {
        ...defaultNodeSettings,
        maxActiveSessions: 64,
      }),
      Scope.provide(scope),
    );
    return scope;
  });
  const nodes = [yield* start];
  yield* Effect.addFinalizer(() =>
    Effect.forEach(nodes.splice(0), (node) => Scope.close(node, Exit.void), {
      discard: true,
    }),
  );
  const workspaceId = yield* setUp(root);
  const database = databaseOf(root);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      database.close();
    }),
  );
  const recording: Recording = {
    client: yield* connect(root),
    commands: 0,
    cut: [],
    database,
    emitted: 0,
    nodes,
    root,
    sessions: new Map(),
    stage,
    start,
    stepped,
    waiting: [],
    wall,
    workspaceId,
  };
  return recording;
});

const textRow = Schema.Record(
  Schema.String,
  Schema.NullOr(Schema.Union([Schema.String, Schema.Number])),
);
const rowsOf = (
  recording: Recording,
  sql: string,
  ...parameters: readonly string[]
) =>
  Schema.decodeUnknownSync(Schema.Array(textRow))(
    recording.database.prepare(sql).all(...parameters),
  );

/** The minute of a time the Node wrote; a time off the stepped clock is one the recorder cannot replay. */
const minuteOf = (at: unknown): number => {
  const minute = (Date.parse(String(at)) - START) / MINUTE;
  if (!Number.isInteger(minute))
    throw new Error(`The Node wrote ${String(at)}, off the stepped clock.`);
  return minute;
};

type Exported = Readonly<Record<string, number | string>>;

/** A step with where it sorts within its minute: its class, its Session's place in the script, then the Node's own order. */
type Placed = {
  readonly minute: number;
  readonly order: number;
  readonly rank: number;
  readonly session?: number;
  readonly step: Exported;
};

const RANK = {
  approval: 4,
  down: 7,
  goal: 5,
  record: 3,
  restart: 0,
  row: 2,
  session: 1,
  stop: 6,
};

const TURN_STATES = new Map([
  ["turn.completed", "completed"],
  ["turn.dispatching", "dispatching"],
  ["turn.failed", "failed"],
  ["turn.interrupted", "interrupted"],
  ["turn.queued", "queued"],
  ["turn.started", "running"],
]);

const PARENT = `SELECT parent_session_id AS parent FROM session_lineage
    WHERE session_id = ? AND parent_session_id IS NOT NULL
  UNION SELECT parent_session_id FROM session_spawns WHERE child_session_id = ?
  UNION SELECT parent_session_id FROM session_delegations
    WHERE child_session_id = ?`;

const TURN_EVENTS = `SELECT event_type AS type, recorded_at AS at,
    json_extract(payload_json, '$.turnId') AS turnId, global_sequence AS seq
  FROM domain_events
  WHERE aggregate_type = 'session' AND aggregate_id = ?
    AND event_type LIKE 'turn.%' ORDER BY global_sequence`;

const SENDER = `SELECT c.actor_id AS actor FROM session_turns t
  LEFT JOIN command_receipts c ON c.command_id = t.command_id
  WHERE t.turn_id = ?`;

const RECORDS = `SELECT sequence, record_type AS type, turn_id AS turnId,
    item_id AS itemId, recorded_at AS at,
    json_extract(record_json, '$.item.kind') AS kind,
    json_extract(record_json, '$.status') AS status
  FROM session_stream_records WHERE session_id = ? ORDER BY sequence`;

const APPROVALS = `SELECT a.approval_id AS id, a.turn_id AS turnId, a.status,
    a.created_at AS createdAt, a.expires_at AS expiresAt,
    (SELECT e.recorded_at FROM domain_events e
      WHERE e.aggregate_type = 'approval' AND e.aggregate_id = a.approval_id
        AND e.event_type <> 'approval.requested'
      ORDER BY e.global_sequence DESC LIMIT 1) AS resolvedAt
  FROM session_approvals a WHERE a.session_id = ?
  ORDER BY a.created_at, a.approval_id`;

const GOAL_EVENTS = `SELECT json_extract(e.payload_json, '$.change') AS change,
    json_extract(e.payload_json, '$.line') AS line,
    json_extract(e.payload_json, '$.state') AS state,
    e.recorded_at AS at, e.global_sequence AS seq,
    (SELECT json_array_length(g.dod_json) FROM session_goals g
      WHERE g.session_id = e.aggregate_id) AS lines
  FROM domain_events e
  WHERE e.aggregate_type = 'session-goal' AND e.aggregate_id = ?
  ORDER BY e.global_sequence`;

const SESSION_EVENTS = `SELECT event_type AS type, recorded_at AS at,
    global_sequence AS seq FROM domain_events
  WHERE aggregate_type = 'session' AND aggregate_id = ?
    AND event_type IN ('session.created', 'session.stopped')
  ORDER BY global_sequence`;

const NODE_EVENTS = `SELECT event_type AS type, recorded_at AS at,
    global_sequence AS seq FROM domain_events
  WHERE aggregate_type = 'node'
    AND event_type IN ('node.started', 'node.stopping')
  ORDER BY global_sequence`;

const WORK_KINDS = new Set(["command", "file_change", "tool_call"]);
const RECORD_TYPES = new Set([
  "item.completed",
  "item.started",
  "turn.completed",
  "turn.started",
]);

/** The ids of one exported Session: its own and, in order of appearance, its turns', items' and approvals'. */
type Names = {
  readonly letter: string;
  readonly name: string;
  readonly of: (kind: "approval" | "item" | "turn", id: string) => string;
};

const namesOf = (letter: string): Names => {
  const seen = new Map<string, string>();
  const counts = new Map<string, number>();
  return {
    letter,
    name: `session_${letter}`,
    of: (kind, id) => {
      const known = seen.get(`${kind}:${id}`);
      if (known !== undefined) return known;
      const count = (counts.get(kind) ?? 0) + 1;
      counts.set(kind, count);
      const name = `${kind}_${letter}${String(count)}`;
      seen.set(`${kind}:${id}`, name);
      return name;
    },
  };
};

/** Who sent a turn, by kind: a person, the Node resuming a turn its stop cut, or a Session under its own credential. */
const senderOf = (actor: unknown): string => {
  if (actor === "actor_local_user") return "person";
  return actor === "node" ? "node" : "session";
};

/** A turn's rows: its state at the end of each minute it changed in, with its sender on the first. */
const turnRows = (recording: Recording, id: string, names: Names): Placed[] => {
  const last = new Map<string, Placed>();
  const first = new Set<string>();
  rowsOf(recording, TURN_EVENTS, id).forEach((event) => {
    const state = TURN_STATES.get(String(event.type));
    if (state === undefined)
      throw new Error(`The recorder does not know ${String(event.type)}.`);
    const turn = names.of("turn", String(event.turnId));
    const minute = minuteOf(event.at);
    const sender = one(recording, SENDER, String(event.turnId))?.actor;
    const by: Exported = first.has(turn) ? {} : { by: senderOf(sender) };
    const key = `${turn}:${String(minute)}`;
    const earlier = last.get(key)?.step.by;
    first.add(turn);
    last.set(key, {
      minute,
      order: Number(event.seq),
      rank: RANK.row,
      step: {
        at: minute,
        ...(earlier === undefined ? by : { by: earlier }),
        do: "row",
        session: names.name,
        state,
        turn,
      },
    });
  });
  return [...last.values()];
};

type Recorded = {
  readonly at: number;
  readonly itemId?: string;
  readonly kind?: string;
  readonly sequence: number;
  readonly status?: string;
  readonly turn: string;
  readonly type: string;
};

const text = (value: null | number | string): string | undefined =>
  value === null ? undefined : String(value);

const readRecords = (
  recording: Recording,
  id: string,
  names: Names,
): Recorded[] =>
  rowsOf(recording, RECORDS, id).map((record) => {
    const type = String(record.type);
    const kind = text(record.kind ?? absent);
    const itemId = text(record.itemId ?? absent);
    const status = text(record.status ?? absent);
    if (!RECORD_TYPES.has(type))
      throw new Error(`The recorder does not know the record ${type}.`);
    if (
      kind !== undefined &&
      kind !== "approval_request" &&
      !WORK_KINDS.has(kind)
    )
      throw new Error(`The recorder does not know the item kind ${kind}.`);
    return {
      at: minuteOf(record.at),
      ...(itemId === undefined ? {} : { itemId }),
      ...(kind === undefined ? {} : { kind }),
      sequence: Number(record.sequence),
      ...(status === undefined ? {} : { status }),
      turn: names.of("turn", String(record.turnId)),
      type,
    };
  });

/** Whether two records next to each other are one work item, started and completed in a minute. */
const isWorkItem = (started: Recorded, completed: Recorded | undefined) =>
  completed !== undefined &&
  started.type === "item.started" &&
  completed.type === "item.completed" &&
  started.itemId === completed.itemId &&
  started.at === completed.at &&
  completed.status === "completed" &&
  WORK_KINDS.has(started.kind ?? "");

type Range = {
  readonly at: number;
  every?: number;
  readonly kind: string;
  readonly order: number;
  to: number;
  readonly turn: string;
};

/** Whether a work item goes on the beat of the range before it: the same turn and kind, a constant step. */
const continues = (range: Range | undefined, item: Recorded): range is Range =>
  range?.turn === item.turn &&
  range.kind === item.kind &&
  item.at > range.to &&
  (range.every === undefined || item.at - range.to === range.every);

/**
 * A Session's stream records in the Node's order. Work items that follow one
 * another on a constant beat fold into one `work` step; every other record
 * stays as the Node wrote it.
 */
const recordSteps = (
  recording: Recording,
  id: string,
  names: Names,
): Placed[] => {
  const records = readRecords(recording, id, names);
  const placed: Placed[] = [];
  const ranges: Range[] = [];
  const folding = { on: false };
  const skip = new Set<number>();
  records.forEach((record, index) => {
    if (skip.has(index)) return;
    if (isWorkItem(record, records[index + 1])) {
      skip.add(index + 1);
      const range = folding.on ? ranges.at(-1) : undefined;
      if (continues(range, record)) {
        range.every = record.at - range.to;
        range.to = record.at;
        return;
      }
      folding.on = true;
      ranges.push({
        at: record.at,
        kind: record.kind ?? "",
        order: record.sequence,
        to: record.at,
        turn: record.turn,
      });
      return;
    }
    folding.on = false;
    placed.push({
      minute: record.at,
      order: record.sequence,
      rank: RANK.record,
      step: {
        at: record.at,
        do: "record",
        ...(record.itemId === undefined
          ? {}
          : { item: names.of("item", record.itemId) }),
        ...(record.kind === undefined ? {} : { kind: record.kind }),
        session: names.name,
        ...(record.status === undefined ? {} : { state: record.status }),
        turn: record.turn,
        type: record.type,
      },
    });
  });
  return [
    ...placed,
    ...ranges.map((range) => ({
      minute: range.at,
      order: range.order,
      rank: RANK.record,
      step: {
        at: range.at,
        do: "work",
        ...(range.every === undefined || range.every === 1
          ? {}
          : { every: range.every }),
        kind: range.kind,
        session: names.name,
        ...(range.to === range.at ? {} : { to: range.to }),
        turn: range.turn,
      },
    })),
  ];
};

const approvalSteps = (
  recording: Recording,
  id: string,
  names: Names,
): Placed[] =>
  rowsOf(recording, APPROVALS, id).flatMap((approval, index) => {
    const base = {
      approval: names.of("approval", String(approval.id)),
      do: "approval",
      session: names.name,
    };
    const asked = minuteOf(approval.createdAt);
    const pending: Placed = {
      minute: asked,
      order: index,
      rank: RANK.approval,
      step: {
        ...base,
        at: asked,
        expires: minuteOf(approval.expiresAt),
        state: "pending",
        turn: names.of("turn", String(approval.turnId)),
      },
    };
    if (approval.status === "pending") return [pending];
    const resolved = minuteOf(approval.resolvedAt);
    return [
      pending,
      {
        minute: resolved,
        order: index,
        rank: RANK.approval,
        step: { ...base, at: resolved, state: String(approval.status) },
      },
    ];
  });

const goalOf = (
  event: typeof textRow.Type,
): Readonly<Record<string, number | string>> => {
  if (event.change === "set") return { do: "goal", lines: Number(event.lines) };
  if (event.change === "marked")
    return { do: "mark", line: Number(event.line) };
  if (event.change === "transitioned")
    return { do: "move", state: String(event.state) };
  if (event.change === "updated") return { do: "update" };
  throw new Error(
    `The recorder does not know the goal change ${String(event.change)}.`,
  );
};

const goalSteps = (recording: Recording, id: string, names: Names): Placed[] =>
  rowsOf(recording, GOAL_EVENTS, id).map((event) => {
    const minute = minuteOf(event.at);
    return {
      minute,
      order: Number(event.seq),
      rank: RANK.goal,
      step: { at: minute, ...goalOf(event), session: names.name },
    };
  });

/** The Session's start, under its parent when it has one, and its stop. */
const sessionSteps = (
  recording: Recording,
  { id, names }: { readonly id: string; readonly names: Names },
  parents: ReadonlyMap<string, string>,
): Placed[] => {
  const parent = one(recording, PARENT, id, id, id)?.parent;
  return rowsOf(recording, SESSION_EVENTS, id).map((event) => {
    const minute = minuteOf(event.at);
    const created = event.type === "session.created";
    return {
      minute,
      order: Number(event.seq),
      rank: created ? RANK.session : RANK.stop,
      step: {
        at: minute,
        do: created ? "session" : "stop",
        ...(created && typeof parent === "string"
          ? { parent: parents.get(parent) ?? "" }
          : {}),
        session: names.name,
      },
    };
  });
};

/** The Node's stops and starts within the scenario; the recorder's own last stop, with no start after, stays out. */
const nodeSteps = (recording: Recording, script: Script): Placed[] => {
  const events = rowsOf(recording, NODE_EVENTS).slice(1);
  return events.flatMap((event, index) => {
    const minute = minuteOf(event.at);
    const stopping = event.type === "node.stopping";
    if (stopping && events[index + 1] === undefined) return [];
    if (minute > script.end) return [];
    return [
      {
        minute,
        order: Number(event.seq),
        rank: stopping ? RANK.down : RANK.restart,
        step: { at: minute, do: stopping ? "down" : "restart" },
      },
    ];
  });
};

/** One scenario of the set: each Session's timeline as the Node wrote it, as ids, kinds and minutes. */
const exportScenario = (recording: Recording, script: Script) => {
  const sessions = script.sessions.map(({ session }) => ({
    id: recording.sessions.get(`${script.name}:${session}`)?.id ?? "",
    names: namesOf(session),
  }));
  const parents = new Map(sessions.map(({ id, names }) => [id, names.name]));
  const placed = [
    ...nodeSteps(recording, script),
    ...sessions.flatMap(({ id, names }, index) =>
      [
        ...sessionSteps(recording, { id, names }, parents),
        ...turnRows(recording, id, names),
        ...recordSteps(recording, id, names),
        ...approvalSteps(recording, id, names),
        ...goalSteps(recording, id, names),
      ]
        .filter(({ minute }) => minute <= script.end)
        .map((step) => ({ ...step, session: index })),
    ),
  ];
  return {
    end: script.end,
    events: placed
      .toSorted(
        (left, right) =>
          left.minute - right.minute ||
          left.rank - right.rank ||
          (left.session ?? 0) - (right.session ?? 0) ||
          left.order - right.order,
      )
      .map(({ step }) =>
        Object.fromEntries(
          Object.entries(step).toSorted(([left], [right]) =>
            left.localeCompare(right),
          ),
        ),
      ),
    name: script.name,
    sessions: script.sessions.map((label) => ({
      ...label,
      session: `session_${label.session}`,
    })),
  };
};
type ExportedScenario = ReturnType<typeof exportScenario>;

/** Scripts that share a Node: one whose Node stops and starts has it alone, the others fill it up to its Session limit. */
const batchesOf = (selected: readonly Script[]): Script[][] => {
  const restarts = (script: Script) =>
    script.steps.some((step) => step.do === "down");
  const batches: Script[][] = [];
  selected
    .filter((script) => !restarts(script))
    .forEach((script) => {
      const batch = batches.at(-1);
      const held = (batch ?? []).reduce(
        (count, { sessions }) => count + sessions.length,
        0,
      );
      if (
        batch === undefined ||
        held + script.sessions.length > MAX_SESSIONS_PER_NODE
      )
        batches.push([script]);
      else batch.push(script);
    });
  return [...batches, ...selected.filter(restarts).map((script) => [script])];
};

const record = (selected: readonly Script[]) =>
  Effect.map(
    Effect.forEach(batchesOf(selected), (batch) =>
      Effect.scoped(
        Effect.gen(function* () {
          const recording = yield* startRecording;
          yield* drive(recording, batch);
          return batch.map((script) => exportScenario(recording, script));
        }),
      ),
    ),
    (batches) => {
      const byName = new Map(
        batches.flat().map((scenario) => [scenario.name, scenario]),
      );
      return selected.flatMap(({ name }) => byName.get(name) ?? []);
    },
  );

const line = (value: unknown): string => JSON.stringify(value);

/** The set as text: one event a line, for Prettier to finish. */
const render = (scenarios: readonly ExportedScenario[]): string =>
  [
    "{",
    `  "format": "maia.drift-replay/v2",`,
    `  "note": ${line(
      "Recorded by drift.integration.test.ts from the scripts in replay-scripts.json on a started test Node: ids, kinds and minutes alone. The minutes are those of the Node's clock, which the recorder steps.",
    )},`,
    `  "rulesVersion": 2,`,
    `  "scenarios": [`,
    scenarios
      .map((scenario) =>
        [
          "    {",
          `      "end": ${String(scenario.end)},`,
          `      "events": [`,
          scenario.events.map((event) => `        ${line(event)}`).join(",\n"),
          "      ],",
          `      "name": ${line(scenario.name)},`,
          `      "sessions": [`,
          scenario.sessions
            .map((label) => `        ${line(label)}`)
            .join(",\n"),
          "      ]",
          "    }",
        ].join("\n"),
      )
      .join(",\n"),
    "  ],",
    `  "startsAt": ${line(START_AT)}`,
    "}",
    "",
  ].join("\n");

const committed = (): ReadonlyMap<string, unknown> =>
  new Map(
    (
      JSON.parse(readFileSync(fixture("replay-set.json"), "utf8")) as {
        readonly scenarios: readonly { readonly name: string }[];
      }
    ).scenarios.map((scenario) => [scenario.name, scenario]),
  );

it.live.skipIf(process.platform !== "linux")(
  "records the replay scripts on a started Node, and the committed set holds what the recorder exports",
  () =>
    Effect.gen(function* () {
      const asked = yield* Config.option(Config.String("MAIA_DRIFT_RECORD"));
      const out = yield* Config.option(Config.String("MAIA_DRIFT_RECORD_OUT"));
      if (Option.isNone(asked)) {
        const checked = yield* record(scripts.filter(({ check }) => check));
        expect(checked.length).toBeGreaterThan(0);
        const set = committed();
        checked.forEach((scenario) => {
          expect(scenario, scenario.name).toEqual(set.get(scenario.name));
        });
        return;
      }
      const names = new Set(asked.value.split(","));
      const selected =
        asked.value === "all"
          ? scripts
          : scripts.filter(({ name }) => names.has(name));
      expect(selected.length).toBeGreaterThan(0);
      writeFileSync(
        Option.getOrElse(out, () => fixture("replay-set.json")),
        render(yield* record(selected)),
      );
    }).pipe(Effect.scoped, Effect.provide(interactionTestPlatform)),
  1_500_000,
);
