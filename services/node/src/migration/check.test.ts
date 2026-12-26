import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type {
  MigrationPlanCheckItem,
  MigrationPlanForecast,
} from "@maiaos/protocol";
import { Effect, Schema, Semaphore } from "effect";
import { beforeEach, describe, expect } from "vitest";

import { makeAgentsDatabaseOperations } from "../agents/index.js";
import { makeDiscoveryDatabaseOperations } from "../discovery/index.js";
import { declareCapabilities } from "../harness/registry/index.js";
import { makeRoutineDatabaseOperations } from "../routine/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  grantTestConnection,
  seedTestConnection,
} from "../testing/access/index.js";
import { makeSessionTestDatabase } from "../testing/database/index.js";
import { seedTestAgent } from "../testing/seeds/index.js";

import { checkMigrationPlan, type MigrationCheckServices } from "./check.js";

const actorId = "actor_local_user";
const projectId = "project_01";
let database: DatabaseSync;

beforeEach(() => {
  database = makeSessionTestDatabase();
});

const NOT_GIT = makeNodeRuntimeError(
  "repository_invalid",
  "The selected directory is not an inspectable Git repository.",
);

/** The real stores over the test database; `change` replaces single members. */
const servicesOf = (
  change: (services: MigrationCheckServices) => MigrationCheckServices = (
    services,
  ) => services,
): MigrationCheckServices => {
  const semaphore = Semaphore.makeUnsafe(1);
  return change({
    database: {
      ...makeRoutineDatabaseOperations(database, semaphore),
      ...makeAgentsDatabaseOperations(database, semaphore),
      ...makeDiscoveryDatabaseOperations(database, semaphore),
    },
    inspect: () => Effect.fail(NOT_GIT),
  });
};

const check = (
  items: readonly MigrationPlanCheckItem[],
  accountableActorId?: string,
  services: MigrationCheckServices = servicesOf(),
) =>
  Effect.map(
    checkMigrationPlan(services, actorId, {
      ...(accountableActorId === undefined ? {} : { accountableActorId }),
      items,
    }),
    ({ items: forecasts }) => forecasts,
  );

const codesOf = (forecasts: readonly MigrationPlanForecast[]) =>
  forecasts.map((forecast) =>
    forecast.forecast === "refuse" ? forecast.code : "create",
  );

const everyFourMinutes = {
  everyMinutes: 4,
  startsAt: "2030-01-01T00:00:00.000Z",
} as const;
const hourly = { everyMinutes: 60, startsAt: "2030-01-01T00:00:00.000Z" };
const template = {
  executor: "codex-cli",
  projectId,
  prompt: "Check the queue.",
} as const;

const agent = (project?: string): MigrationPlanCheckItem => ({
  class: "agents",
  harness: "codex-cli",
  instruction: "Review each pull request.",
  name: "Reviewer",
  ...(project === undefined ? {} : { projectId: project }),
});

/** An Agent of the Project with an effort, a model or a Connection. */
const routed = (route: object): MigrationPlanCheckItem => ({
  ...agent(projectId),
  ...route,
});

const session = (project?: string): MigrationPlanCheckItem => ({
  class: "sessions",
  executor: "codex-cli",
  ...(project === undefined ? {} : { projectId: project }),
});

const changes = () =>
  Schema.decodeUnknownSync(Schema.Struct({ changes: Schema.Number }))(
    database.prepare("SELECT total_changes() AS changes").get(),
  ).changes;

describe("migration.plan.check", () => {
  it.effect(
    "refuses a routine the create would refuse, with the create's own code, and takes one it would take",
    () =>
      Effect.gen(function* () {
        const forecasts = yield* check([
          { class: "routines", schedule: everyFourMinutes, template },
          { class: "routines", schedule: hourly, template },
          { class: "routines", schedule: everyFourMinutes },
          {
            class: "routines",
            schedule: hourly,
            template: { ...template, projectId: "project_missing" },
          },
        ]);
        expect(codesOf(forecasts)).toEqual([
          "routine_interval_too_short",
          "create",
          "routine_interval_too_short",
          "resource_not_found",
        ]);
        expect(forecasts[0]).toMatchObject({
          fix: expect.stringMatching(/at most once every 5 minutes/u),
          reason: expect.stringMatching(/every 4 minutes/u),
        });
        const preview = yield* Effect.flip(
          makeRoutineDatabaseOperations(
            database,
            Semaphore.makeUnsafe(1),
          ).executeRoutineRequest(actorId, {
            method: "routine.create.preview",
            parameters: {
              commandId: "command_routine_preview",
              name: "Four minutes",
              schedule: everyFourMinutes,
              template,
            },
          }),
        );
        expect(preview.code).toBe("routine_interval_too_short");
      }),
  );

  it.effect(
    "refuses a project whose folder is no Git repository, through the registration's inspector",
    () =>
      Effect.gen(function* () {
        const plain = yield* check([
          { class: "projects", commandId: "command_b", rootPath: "/srv/plain" },
        ]);
        expect(plain).toEqual([
          {
            code: "repository_invalid",
            fix: expect.stringMatching(/git init/u),
            forecast: "refuse",
            reason:
              "The selected directory is not an inspectable Git repository.",
          },
        ]);
      }),
  );

  it.effect(
    "refuses an Agent with no accountable actor, naming the actor '--accountable' needs",
    () =>
      Effect.gen(function* () {
        const unnamed = yield* check([agent(projectId)]);
        expect(unnamed).toEqual([
          {
            code: "accountable_required",
            fix: `Name who answers for the Agent: add '--accountable ${actorId}' to the plan and the apply.`,
            forecast: "refuse",
            needs: { accountableActorId: actorId },
            reason: "An Agent to create needs an accountable actor.",
          },
        ]);
        const named = yield* check(
          [agent(projectId), agent(), agent("project_missing")],
          actorId,
        );
        expect(codesOf(named)).toEqual([
          "create",
          "create",
          "resource_not_found",
        ]);
        const other = yield* check([agent(projectId)], "actor_someone_else");
        expect(codesOf(other)).toEqual(["configuration_invalid"]);
      }),
  );

  it.effect(
    "refuses an Agent or a routine whose executor cannot run on this Node yet, naming the integration to approve",
    () =>
      Effect.gen(function* () {
        const reason =
          "Codex is not authorized on this node. Run 'maia integration plan codex' and 'apply'.";
        let approved = false;
        const executors = {
          registrations: [
            { capabilities: declareCapabilities({}), id: "claude-code" },
            {
              capabilities: declareCapabilities({}),
              id: "codex-cli",
              unavailable: () =>
                Effect.sync(() => (approved ? undefined : reason)),
            },
          ],
          runtime: () => Effect.void,
        };
        const services = servicesOf((base) => ({ ...base, executors }));
        const agentId = `agent_${"c".repeat(32)}`;
        seedTestAgent(database, { agentId, projectId });
        const items: readonly MigrationPlanCheckItem[] = [
          agent(projectId),
          routed({ harness: "claude-code" }),
          agent("project_missing"),
          { class: "routines", schedule: hourly, template },
          { class: "routines", schedule: hourly },
          { class: "routines", schedule: everyFourMinutes, template },
          {
            class: "routines",
            schedule: hourly,
            template: { agentId, projectId, prompt: "Check the queue." },
          },
        ];
        const forecasts = yield* check(items, actorId, services);
        const unavailable = {
          code: "executor_unavailable",
          fix: "If no one approved the codex-cli binary on this Node, run 'maia integration plan codex' and 'maia integration apply codex --plan <plan-id>'; otherwise do what the reason says. Then plan again.",
          forecast: "refuse",
          reason,
        };
        expect(forecasts).toEqual([
          unavailable,
          { forecast: "create" },
          expect.objectContaining({ code: "resource_not_found" }),
          unavailable,
          { forecast: "create" },
          expect.objectContaining({ code: "routine_interval_too_short" }),
          unavailable,
        ]);
        approved = true;
        expect(codesOf(yield* check(items, actorId, services))).toEqual([
          "create",
          "create",
          "resource_not_found",
          "create",
          "create",
          "routine_interval_too_short",
          "create",
        ]);
      }),
  );

  it.effect(
    "checks an Agent's effort, model and Connection as its create does",
    () =>
      Effect.gen(function* () {
        const served = seedTestConnection(database, "codex-default", {
          systemDefault: true,
        });
        const other = seedTestConnection(database, "claude-default", {
          executor: "claude-code",
          systemDefault: true,
        });
        const forecasts = yield* check(
          [
            routed({ connectionId: served, effort: "high", model: "model-a" }),
            routed({ effort: "high" }),
            routed({ effort: "high", harness: "maia-agent" }),
            routed({ model: "model-a" }),
            routed({ connectionId: other, model: "model-a" }),
            routed({ connectionId: "connection_missing", model: "model-a" }),
          ],
          actorId,
        );
        expect(codesOf(forecasts)).toEqual([
          "create",
          "create",
          "invalid_argument",
          "invalid_argument",
          "configuration_invalid",
          "resource_not_found",
        ]);
        expect(forecasts[2]).toMatchObject({
          fix: expect.stringMatching(/takes its effort and model/u),
        });
      }),
  );

  it.effect(
    "refuses a session adoption with no system-default Connection, then with no grant, and names what it needs",
    () =>
      Effect.gen(function* () {
        const unconnected = yield* check([session(projectId)]);
        expect(unconnected).toEqual([
          expect.objectContaining({
            code: "adoption_refused",
            forecast: "refuse",
            needs: { connection: { executor: "codex-cli" } },
          }),
        ]);
        const connectionId = seedTestConnection(database, "codex", {
          systemDefault: true,
        });
        const ungranted = yield* check([session(projectId), session()]);
        expect(ungranted).toEqual([
          expect.objectContaining({
            code: "configuration_invalid",
            fix: `Run 'maia connection grant set ${connectionId} --project ${projectId}'.`,
            needs: { grant: { connectionId, projectId } },
          }),
          expect.objectContaining({
            code: "configuration_invalid",
            needs: { grant: { connectionId } },
          }),
        ]);
        grantTestConnection(database, connectionId, {
          id: projectId,
          kind: "project",
        });
        expect(codesOf(yield* check([session(projectId)]))).toEqual(["create"]);
      }),
  );

  it.effect(
    "refuses a session adoption on a held Project, as a new Session's admission does",
    () =>
      Effect.gen(function* () {
        const connectionId = seedTestConnection(database, "codex", {
          systemDefault: true,
        });
        grantTestConnection(database, connectionId, {
          id: projectId,
          kind: "project",
        });
        const at = "2026-10-01T09:00:00.000Z";
        database.exec(
          `INSERT INTO holds(hold_id, reason, running, state, revision, created_at, updated_at)
             VALUES ('hold_${"a".repeat(32)}', 'Freeze', 'keep', 'active', 1, '${at}', '${at}');
           INSERT INTO hold_targets(hold_id, target_kind, target_id, position)
             VALUES ('hold_${"a".repeat(32)}', 'project', '${projectId}', 0);`,
        );
        expect(yield* check([session(projectId)])).toEqual([
          expect.objectContaining({
            code: "held",
            fix: "Release the hold on the Project or Connection, then plan again.",
            forecast: "refuse",
          }),
        ]);
      }),
  );

  it.effect(
    "fails the whole check on an error a retry may clear or a store it cannot read, and never forecasts it as a refusal",
    () =>
      Effect.gen(function* () {
        const busy = yield* Effect.flip(
          check(
            [
              {
                class: "projects",
                commandId: "command_b",
                rootPath: "/srv/app",
              },
            ],
            undefined,
            servicesOf((services) => ({
              ...services,
              inspect: () =>
                Effect.fail(
                  makeNodeRuntimeError(
                    "repository_unavailable",
                    "The repository inspector is busy.",
                    true,
                  ),
                ),
            })),
          ),
        );
        expect(busy.code).toBe("repository_unavailable");
        const unread = yield* Effect.flip(
          check(
            [session(projectId)],
            undefined,
            servicesOf((services) => ({
              ...services,
              database: {
                ...services.database,
                readSystemDefaultConnection: () =>
                  Effect.fail(
                    makeNodeRuntimeError("storage_failed", "No store."),
                  ),
              },
            })),
          ),
        );
        expect(unread.code).toBe("storage_failed");
      }),
  );

  it.effect("writes nothing and keeps no preview", () =>
    Effect.gen(function* () {
      const before = changes();
      const forecasts = yield* check(
        [
          { class: "routines", schedule: hourly, template },
          { class: "routines", schedule: everyFourMinutes, template },
          agent(projectId),
          session(projectId),
          { class: "projects", commandId: "command_b", rootPath: "/srv/plain" },
        ],
        actorId,
      );
      expect(codesOf(forecasts)).toEqual([
        "create",
        "routine_interval_too_short",
        "create",
        "adoption_refused",
        "repository_invalid",
      ]);
      expect(changes()).toBe(before);
    }),
  );
});
