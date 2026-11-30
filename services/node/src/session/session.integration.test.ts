import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  sessionShowResultSchema,
  turnShowResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { expect, it } from "vitest";

import { projectWorkspaceRequestDigest } from "../project-workspace/storage/index.js";
import { ProfilePaths } from "../runtime/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../storage/database/index.js";
import {
  prepareLegacySessionFixture,
  restoreLegacySessionFixture,
} from "../testing/legacy-session.js";

import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "./storage/record/index.js";
import {
  builtSessionTestBudgetMs,
  createOwnedBuiltSessionRoot,
  describeFixedPiLegacyBoundaryBuiltSession,
  parseBuiltSessionResult,
  runBuiltSessionCli,
  shutdownBuiltSessionNode,
  startBuiltSessionNode,
} from "./testing/built-session-node.js";
import { turnSendRequestDigest } from "./turn/storage/index.js";

const actorId = "actor_local_user";

const resolvePaths = (root: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const profiles = yield* ProfilePaths;
      return yield* profiles.resolve({
        profile: "default",
        runtimeRootOverride: root,
      });
    }).pipe(Effect.provide(ProfilePaths.layer)),
  );

const registerWorkspace = async (
  database: NodeDatabaseResource,
): Promise<string> => {
  const parameters = {
    commandId: "command_fixed_pi_boundary_project",
    expectedRevision: "0" as const,
    name: "Fixed Pi boundary",
    rootPath: "/repositories/fixed-pi-boundary",
  };
  const registered = await Effect.runPromise(
    database.registerProject({
      actorId,
      inspected: {
        branch: "main",
        dirty: false,
        gitCommonDirectory: `${parameters.rootPath}/.git`,
        gitCommonDirectoryIdentity: { device: 1n, inode: 2n },
        headRevision: "a".repeat(40),
        rootIdentity: { device: 1n, inode: 1n },
        rootPath: parameters.rootPath,
      },
      parameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "project.register",
        parameters,
      }),
      verifyRepositoryIdentity: Effect.void,
    }),
  );
  return registered.workspace.id;
};

const createStartedSession = async (
  database: NodeDatabaseResource,
  workspaceId: string,
  suffix: string,
) => {
  const createParameters = {
    commandId: `command_fixed_pi_${suffix}_create`,
    expectedRevision: "0" as const,
    workspaceId,
  };
  const created = await Effect.runPromise(
    database.createSession({
      actorId,
      parameters: createParameters,
      requestDigest: sessionCreateRequestDigest(createParameters),
    }),
  );
  const startParameters = {
    commandId: `command_fixed_pi_${suffix}_start`,
    expectedRevision: created.session.revision,
    sessionId: created.session.id,
  };
  await Effect.runPromise(
    database.startSession({
      actorId,
      parameters: startParameters,
      provider: {
        model: "openai-codex/gpt-5.5",
        poolId: "pool_default",
        providerId: "openai-codex",
      },
      requestDigest: sessionStartRequestDigest(startParameters),
    }),
  );
  return created.session.id;
};

const completeSession = async (
  database: NodeDatabaseResource,
  sessionId: string,
  suffix: string,
): Promise<void> => {
  const claimed = await Effect.runPromise(
    database.claimQueuedSessionActivation(sessionId),
  );
  if (claimed === undefined) throw new Error("Expected queued activation.");
  await Effect.runPromise(
    database.completeSessionActivation({
      executableVersion: "0.147.0",
      runtimeSessionId: `runtime_session_${suffix}`,
      runtimeThreadId: `runtime_thread_${suffix}`,
      sessionId,
    }),
  );
};

const sendRunningTurn = async (
  database: NodeDatabaseResource,
  sessionId: string,
): Promise<string> => {
  const shown = await Effect.runPromise(database.showSession(sessionId));
  const parameters = {
    commandId: "command_fixed_pi_legacy_turn_send",
    expectedRevision: shown.session.revision,
    input: { text: "Preserved history.", type: "text" as const },
    sessionId,
  };
  const sent = await Effect.runPromise(
    database.sendTurn({
      actorId,
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    }),
  );
  await Effect.runPromise(database.claimNextQueuedTurn(sessionId));
  await Effect.runPromise(
    database.markTurnRunning({
      runtimeTurnId: "runtime_turn_fixed_pi_legacy",
      turnId: sent.turn.id,
    }),
  );
  return sent.turn.id;
};

const expectLegacyMutationDenied = (
  output: Awaited<ReturnType<typeof runBuiltSessionCli>>,
): void => {
  expect(output.code).not.toBe(0);
  expect(`${output.stdout}\n${output.stderr}`).toContain(
    "command_not_implemented",
  );
};

describeFixedPiLegacyBoundaryBuiltSession(
  "built fixed-Pi legacy Session boundary",
  () => {
    it(
      "terminalizes preserved activations and rejects mutations without launching Codex",
      {
        timeout: builtSessionTestBudgetMs({
          cliCalls: 11,
          shutdowns: 1,
          startups: 1,
        }),
      },
      async () => {
        const root = await createOwnedBuiltSessionRoot();
        const paths = await resolvePaths(root);
        const database = await Effect.runPromise(
          nodeDatabaseInternals.acquireAtVersion(paths, 28),
        );
        await Effect.runPromise(
          prepareLegacySessionFixture(paths.databasePath),
        );
        const workspaceId = await registerWorkspace(database);
        const queuedSessionId = await createStartedSession(
          database,
          workspaceId,
          "legacy_queued",
        );
        const readySessionId = await createStartedSession(
          database,
          workspaceId,
          "legacy_ready",
        );
        await completeSession(database, readySessionId, "legacy_ready");
        const recoveringSessionId = await createStartedSession(
          database,
          workspaceId,
          "legacy_recovering",
        );
        await completeSession(
          database,
          recoveringSessionId,
          "legacy_recovering",
        );
        await Effect.runPromise(
          database.claimReadySessionRecovery(recoveringSessionId),
        );
        const turnSessionId = await createStartedSession(
          database,
          workspaceId,
          "legacy_turn",
        );
        await completeSession(database, turnSessionId, "legacy_turn");
        const turnId = await sendRunningTurn(database, turnSessionId);
        await Effect.runPromise(database.release);

        const raw = new DatabaseSync(paths.databasePath);
        raw.exec(`
          PRAGMA foreign_keys = OFF;
          UPDATE sessions SET runtime = 'codex', profile = 'codex';
          UPDATE session_runtime_activations
          SET runtime = 'codex', profile = 'codex', provider_pool_id = NULL,
            provider_id = NULL, model = NULL;
          PRAGMA foreign_keys = ON;
        `);
        raw.close();
        await Effect.runPromise(
          restoreLegacySessionFixture(paths.databasePath),
        );

        const launchMarker = join(root, "codex-launched.marker");
        const driverPath = join(root, "unexpected-codex-driver.mjs");
        await writeFile(
          driverPath,
          `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(launchMarker)}, "launched\\n", { flag: "wx", mode: 0o600 });\nsetInterval(() => undefined, 1000);\n`,
          { encoding: "utf8", mode: 0o600 },
        );
        const node = await startBuiltSessionNode({
          codexDriver: driverPath,
          root,
        });

        await Promise.all(
          [
            queuedSessionId,
            readySessionId,
            recoveringSessionId,
            turnSessionId,
          ].map(async (sessionId) => {
            const shown = await runBuiltSessionCli(node, [
              "session",
              "show",
              sessionId,
              "--json",
            ]);
            expect(shown.code, shown.stderr).toBe(0);
            const result = sessionShowResultSchema.parse(
              parseBuiltSessionResult(shown.stdout),
            );
            expect(result.session).toMatchObject({ state: "failed" });
            expect(result.session).not.toHaveProperty("runtime");
            expect(result.session).not.toHaveProperty("profile");
          }),
        );

        expectLegacyMutationDenied(
          await runBuiltSessionCli(node, [
            "session",
            "start",
            readySessionId,
            "--expected-revision",
            "0",
            "--command-id",
            "command_fixed_pi_legacy_restart",
            "--json",
          ]),
        );
        expectLegacyMutationDenied(
          await runBuiltSessionCli(
            node,
            [
              "session",
              "turn",
              "send",
              "--session",
              turnSessionId,
              "--prompt-stdin",
              "--expected-revision",
              "0",
              "--command-id",
              "command_fixed_pi_legacy_send_again",
              "--json",
            ],
            "Do not dispatch.",
          ),
        );
        expectLegacyMutationDenied(
          await runBuiltSessionCli(node, [
            "session",
            "turn",
            "interrupt",
            turnId,
            "--expected-session-revision",
            "0",
            "--command-id",
            "command_fixed_pi_legacy_interrupt",
            "--json",
          ]),
        );

        const historicalTurn = await runBuiltSessionCli(node, [
          "session",
          "turn",
          "show",
          turnId,
          "--include-content",
          "--json",
        ]);
        expect(historicalTurn.code, historicalTurn.stderr).toBe(0);
        const historicalTurnResult = parseBuiltSessionResult(
          historicalTurn.stdout,
        ) as { readonly method: unknown; readonly turn: unknown };
        turnShowResultSchema.parse({
          method: historicalTurnResult.method,
          turn: historicalTurnResult.turn,
        });
        await expect(access(launchMarker)).rejects.toMatchObject({
          code: "ENOENT",
        });

        expect(await shutdownBuiltSessionNode(node)).toBe(0);
        const migrated = new DatabaseSync(paths.databasePath);
        const activationStates = migrated
          .prepare(
            `SELECT status, COUNT(*) AS count
             FROM session_runtime_activations
             GROUP BY status`,
          )
          .all();
        migrated.close();
        expect(activationStates).toEqual([{ count: 4, status: "failed" }]);
      },
    );
  },
);
