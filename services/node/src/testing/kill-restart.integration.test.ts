import { readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Metric } from "effect";
import { expect } from "vitest";

import { interactionTestPlatform } from "./built-interaction.js";
import {
  CHUNKS_BEFORE_KILL,
  createKillRestartRoot,
  KILL_RESTART_TIMEOUT_MILLISECONDS,
  type KillRestartRoot,
  running,
  sendTurn,
  setUpAsPerson,
  standInProcesses,
  startCodexSession,
  startProductNode,
  STREAMED_CHUNKS,
  streamedChunks,
  until,
} from "./kill-restart.js";
import { describeContained, reason } from "./linux-native-host.js";

/**
 * The Linux twin of the macOS host's test after its Node dies, for the whole
 * product: the built Node runs over the Linux process host, which records
 * each agent's cgroup parent when the agent starts, and the test kills the
 * Node by its process ID with SIGKILL while a Codex turn streams. No
 * finalizer runs, so the restart has what production recorded and no more.
 */

/** Reads the Node's database the way an operator would, through a connection that cannot write. */
const readDatabase = <TValue>(
  root: KillRestartRoot,
  read: (database: DatabaseSync) => TValue,
) =>
  Effect.sync(() => {
    const state = root.path("state/maia/state");
    const [profile = ""] = readdirSync(state);
    const database = new DatabaseSync(`${state}/${profile}/maia.sqlite`, {
      readOnly: true,
    });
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
      KILL_RESTART_TIMEOUT_MILLISECONDS,
    );
  },
);
