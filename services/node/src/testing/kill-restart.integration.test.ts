import { readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, FileSystem, Metric, Schedule, Schema } from "effect";
import { expect } from "vitest";

import { interactionTestPlatform } from "./built-interaction.js";
import { builtNodeReader } from "./built-node-environment.js";
import {
  cli,
  createKillRestartRoot,
  type KillRestartRoot,
  startProductNode,
} from "./kill-restart.js";
import { describeContained, reason } from "./native-host/index.js";

/**
 * The Linux twin of the macOS host's test after its Node dies, for the whole
 * product: the built Node runs over the Linux process host, which records
 * each agent's cgroup parent when the agent starts, and the test kills the
 * Node by its process ID with SIGKILL while a Codex turn streams. No
 * finalizer runs, so the restart has what production recorded and no more.
 */

/** The stand-in streams this answer in chunks 50 ms apart. */
const STREAMED_CHUNKS = 80;
/** The kill lands once the stand-in streamed this part of its answer. */
const CHUNKS_BEFORE_KILL = 10;
const TIMEOUT_MILLISECONDS = 150_000;

/** Retries `check` every 50 ms for 20 seconds; fails naming `what` after that. */
const until = <TError, TRequirements>(
  check: Effect.Effect<boolean, TError, TRequirements>,
  what: string,
) =>
  check.pipe(
    Effect.flatMap((holds) =>
      holds ? Effect.void : Effect.fail(new Error(`Not yet: ${what}.`)),
    ),
    Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 400 }),
  );

/** Whether a process of that ID runs; signal 0 delivers nothing. */
const running = (processId: number) =>
  Effect.try(() => process.kill(processId, 0)).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

const lines = (root: KillRestartRoot, name: string) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(root.path(name))).pipe(
    Effect.map((text) => text.split("\n").filter((line) => line !== "")),
    Effect.orElseSucceed((): readonly string[] => []),
  );

/** The chunks the stand-in streamed so far. */
const streamedChunks = (root: KillRestartRoot) =>
  Effect.map(lines(root, "codex.log.emitted"), (all) => all.length);

/** The process of each stand-in turn, as it wrote it when the turn began. */
const standInProcesses = (root: KillRestartRoot) =>
  Effect.map(lines(root, "codex.log.pids"), (all) => all.map(Number));

const envelope = Schema.decodeUnknownSync(
  Schema.Struct({ result: Schema.Struct({ result: Schema.Unknown }) }),
);
/** The `result` of a CLI call's `--json` envelope. */
const resultOf = (stdout: string): unknown =>
  envelope(JSON.parse(stdout)).result.result;
const decodePlan = Schema.decodeUnknownSync(
  Schema.Struct({ plan: Schema.Struct({ planId: Schema.String }) }),
);
const decodeProject = Schema.decodeUnknownSync(
  Schema.Struct({ projectId: Schema.String }),
);
const decodeWorkspaces = Schema.decodeUnknownSync(
  Schema.Struct({
    items: Schema.Tuple([Schema.Struct({ id: Schema.String })]),
  }),
);
const decodeSessions = Schema.decodeUnknownSync(
  Schema.Struct({
    items: Schema.Tuple([Schema.Struct({ sessionId: Schema.String })]),
  }),
);
const GRANT = ["connection", "grant", "set"];

/** Approves the stand-in Codex: plan, then apply that plan. */
const approveCodex = (root: KillRestartRoot) =>
  cli(root, ["integration", "plan", "codex"]).pipe(
    Effect.map((stdout) => decodePlan(resultOf(stdout))),
    Effect.flatMap(({ plan }) =>
      cli(root, ["integration", "apply", "codex", "--plan", plan.planId]),
    ),
  );

/** Adds a Codex account and grants it to the Project: preview, then confirm the preview. */
const grantCodexAccount = (root: KillRestartRoot, projectId: string) =>
  Effect.gen(function* () {
    yield* cli(root, [
      "connection",
      "create",
      "--name",
      "codex-1",
      "--harness",
      "codex-cli",
      "--root",
      "maia-managed",
    ]);
    const preview = yield* cli(root, [
      ...GRANT,
      "codex-1",
      "--project",
      projectId,
      "--dry-run",
    ]);
    yield* cli(root, [...GRANT, "--confirm-stdin"], preview);
  });

/** What a person does once: approve Codex, add the repository and a Codex account. Answers the Workspace. */
const setUpAsPerson = (root: KillRestartRoot) =>
  Effect.gen(function* () {
    yield* approveCodex(root);
    const { projectId } = decodeProject(
      resultOf(yield* cli(root, ["project", "register", root.path("repo")])),
    );
    yield* grantCodexAccount(root, projectId);
    const { items } = decodeWorkspaces(
      resultOf(yield* cli(root, ["workspace", "list", "--project", projectId])),
    );
    return items[0].id;
  });

/** Starts a Codex Session whose first turn streams a long answer. */
const startCodexSession = (root: KillRestartRoot, workspaceId: string) =>
  cli(root, [
    "session",
    "create",
    "--workspace",
    workspaceId,
    "--harness",
    "codex-cli",
    "--text",
    "Stream a long answer.",
  ]).pipe(
    Effect.map((stdout) => decodeSessions(resultOf(stdout)).items[0].sessionId),
  );

/** Sends the person's next message and waits until its turn ends. */
const sendTurn = (root: KillRestartRoot, sessionId: string, message: string) =>
  cli(
    root,
    [
      "session",
      "turn",
      "send",
      "--session",
      sessionId,
      "--prompt-stdin",
      "--wait",
    ],
    message,
  );

/** Reads the Node's database the way an operator would, through a connection that cannot write. */
const readDatabase = <TValue>(
  root: KillRestartRoot,
  read: (database: DatabaseSync) => TValue,
) =>
  Effect.sync(() => {
    const state = root.path("state/maia/state");
    const [profile = ""] = readdirSync(state);
    const database = new DatabaseSync(
      `${state}/${profile}/maia.sqlite`,
      builtNodeReader,
    );
    try {
      return read(database);
    } finally {
      database.close();
    }
  });

/** Codex's permits in issue order: state, how each ended and where its tree runs. */
const codexPermits = (root: KillRestartRoot) =>
  readDatabase(root, (database) =>
    database
      .prepare(
        `SELECT owner_kind AS ownerKind, state,
           coalesce(terminal_reason, 'open') AS reason,
           json_extract(containment_json, '$.kind') AS containment
         FROM integration_authorization_permits
         WHERE integration = 'codex' ORDER BY sequence`,
      )
      .all()
      .map((row) => ({ ...row })),
  );

/** The newest Codex approval's state: `active` lets the next Session start. */
const codexApproval = (root: KillRestartRoot) =>
  readDatabase(
    root,
    (database) =>
      database
        .prepare(
          `SELECT state FROM integration_authorization_revisions
           WHERE integration = 'codex'
           ORDER BY authorization_revision DESC LIMIT 1`,
        )
        .get()?.state,
  );

/** The Session's turns in order, and whether a restart resumed each. */
const sessionTurns = (root: KillRestartRoot, sessionId: string) =>
  readDatabase(root, (database) =>
    database
      .prepare(
        `SELECT input_text AS input, response_text AS response, state,
           resume_text IS NOT NULL AS resumed
         FROM session_turns WHERE session_id = ? ORDER BY sequence`,
      )
      .all(sessionId)
      .map((row) => ({ ...row })),
  );

/** Starts a Session, lets its turn stream a while, then kills the Node by its ID. */
const killDuringTurn = (root: KillRestartRoot) =>
  Effect.gen(function* () {
    const node = yield* startProductNode(root, "first Node");
    const workspaceId = yield* setUpAsPerson(root);
    const sessionId = yield* startCodexSession(root, workspaceId);
    yield* until(
      Effect.map(streamedChunks(root), (all) => all >= CHUNKS_BEFORE_KILL),
      "the turn streams",
    );
    const permits = yield* codexPermits(root);
    const chunks = yield* streamedChunks(root);
    yield* node.kill({ killSignal: "SIGKILL" });
    yield* node.exitCode.pipe(Effect.ignore);
    const nodeRuns = yield* running(node.pid);
    return { chunks, nodeRuns, permits, sessionId };
  }).pipe(Effect.scoped);

const killedPermitOf = (permits: readonly Record<string, unknown>[]) =>
  permits.findIndex(({ state }) => state === "started");

describeContained(
  `A product Node killed with SIGKILL during a Codex turn on the Linux process host${reason === undefined ? "" : ` (skipped: ${reason})`}`,
  () => {
    it.live(
      "comes back with no step from a person: the agent's tree is proven gone, Codex stays approved, the cut turn resumes and the next turn completes",
      () =>
        Effect.gen(function* () {
          const root = yield* createKillRestartRoot;
          const killed = yield* killDuringTurn(root);
          expect({
            midTurn: killed.chunks < STREAMED_CHUNKS,
            nodeRuns: killed.nodeRuns,
            started: killed.permits.filter(({ state }) => state === "started"),
          }).toEqual({
            midTurn: true,
            nodeRuns: false,
            started: [
              {
                containment: "linux_cgroup_parent",
                ownerKind: "codex-session",
                reason: "open",
                state: "started",
              },
            ],
          });
          const agents = yield* standInProcesses(root);
          yield* until(
            Effect.map(
              Effect.forEach(agents, running),
              (alive) => !alive.includes(true),
            ),
            "the agent ends with its Node",
          );

          yield* startProductNode(root, "second Node");
          expect({
            approval: yield* codexApproval(root),
            killedPermit: (yield* codexPermits(root))[
              killedPermitOf(killed.permits)
            ],
          }).toEqual({
            approval: "active",
            killedPermit: {
              containment: "linux_cgroup_parent",
              ownerKind: "codex-session",
              reason: "failed",
              state: "terminal",
            },
          });

          yield* sendTurn(root, killed.sessionId, "Another answer.");
          const answer = `streamed ${String(STREAMED_CHUNKS)} chunks`;
          expect({
            approval: yield* codexApproval(root),
            fenced: (yield* codexPermits(root)).filter(
              (permit) => permit.reason === "cleanup_unknown",
            ),
            turns: yield* sessionTurns(root, killed.sessionId),
          }).toEqual({
            approval: "active",
            fenced: [],
            turns: [
              {
                input: "Stream a long answer.",
                response: answer,
                resumed: 1,
                state: "completed",
              },
              {
                input: "Another answer.",
                response: answer,
                resumed: 0,
                state: "completed",
              },
            ],
          });
        }).pipe(
          Effect.scoped,
          Effect.provide(interactionTestPlatform),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        ),
      TIMEOUT_MILLISECONDS,
    );
  },
);
