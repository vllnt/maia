import {
  agentSpecSchema,
  EXECUTOR_IDS,
  HOLD_ADMISSION_ERROR_CODE,
  MAX_MIGRATION_CHECK_TEXT,
  MIGRATION_EXECUTOR_UNAVAILABLE_CODE,
  type MigrationPlanCheckItem,
  type MigrationPlanCheckParameters,
  type MigrationPlanCheckResult,
  type MigrationPlanForecast,
  MIN_ROUTINE_INTERVAL_MINUTES,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { AgentsDatabaseOperations } from "../agents/index.js";
import {
  type DiscoveryServices,
  requireAdoptionConnection,
} from "../discovery/index.js";
import type { ExecutorRegistry } from "../harness/registry/index.js";
import type { RepositoryInspector } from "../project-workspace/repository/index.js";
import { checkRoutineCreate, type RoutineServices } from "../routine/index.js";
import type { NodeRuntimeError } from "../runtime/errors/index.js";

/**
 * What a check reaches: each class's own create checks, run with no
 * preview and no write.
 */
export type MigrationCheckServices = {
  readonly database: Pick<AgentsDatabaseOperations, "checkAgentCreate"> &
    Pick<
      DiscoveryServices["database"],
      "readSystemDefaultConnection" | "requireAdoptionAdmission"
    > &
    RoutineServices["database"];
  readonly executors?: Pick<
    ExecutorRegistry<unknown>,
    "registrations" | "runtime"
  >;
  readonly inspect: RepositoryInspector["Service"]["inspect"];
};

type Refusal = Extract<MigrationPlanForecast, { forecast: "refuse" }>;
type Needs = NonNullable<Refusal["needs"]>;
type Forecast = Effect.Effect<MigrationPlanForecast, NodeRuntimeError>;

const CREATE: MigrationPlanForecast = { forecast: "create" };

/** A refusal the Node gives an item, with one way to fix it. */
const refusal = (
  { code, message }: { readonly code: string; readonly message: string },
  fix: string,
  needs?: Needs,
): Refusal => ({
  code,
  fix,
  forecast: "refuse",
  ...(needs === undefined ? {} : { needs }),
  reason: message,
});

/** One way to fix a refusal a class's checks give, by its code. */
const FIXES = new Map([
  [
    "repository_invalid",
    "Point 'path' at the folder of a Git repository, or make the folder one with 'git init'.",
  ],
  [
    "routine_interval_too_short",
    `Fire the routine at most once every ${String(MIN_ROUTINE_INTERVAL_MINUTES)} minutes.`,
  ],
  [
    HOLD_ADMISSION_ERROR_CODE,
    "Release the hold on the Project or Connection, then plan again.",
  ],
]);

const fixOf = (code: string): string =>
  FIXES.get(code) ?? "Fix what the reason names, then plan again.";

/**
 * A check's own refusal, or the Node's refusal of a create as a `refuse`
 * forecast. An error a retry may clear, such as a busy repository inspector,
 * and a store the Node cannot read fail the whole check instead: a passing
 * fault never becomes a refusal.
 */
const forecastOf = (check: Forecast): Forecast =>
  Effect.catchIf(
    check,
    ({ code, retryable }) => !retryable && code !== "storage_failed",
    (error) => Effect.succeed(refusal(error, fixOf(error.code))),
  );

type Item<TClass extends MigrationPlanCheckItem["class"]> = Extract<
  MigrationPlanCheckItem,
  { class: TClass }
>;

type Check = {
  readonly accountableActorId?: string;
  readonly actorId: string;
  readonly services: MigrationCheckServices;
};

const project = ({ services }: Check, item: Item<"projects">): Forecast =>
  Effect.as(
    services.inspect({
      owner: { commandId: item.commandId, kind: "git-inspection" },
      rootPath: item.rootPath,
    }),
    CREATE,
  );

/** The integration whose apply approves an executor's binary: Codex's is `codex`, any other its own id. */
const integrationOf = (executor: string): string =>
  executor === EXECUTOR_IDS.codex ? "codex" : executor;

/**
 * `create`, or a refusal while the executor cannot run a Session on this
 * Node, as its registration reports: an import would succeed and its first
 * run fail.
 */
const readyOn = ({ services }: Check, executor: string): Forecast => {
  const unavailable = services.executors?.registrations.find(
    ({ id }) => id === executor,
  )?.unavailable;
  const integration = integrationOf(executor);
  return unavailable === undefined
    ? Effect.succeed(CREATE)
    : Effect.map(unavailable(), (reason) =>
        reason === undefined || reason.length === 0
          ? CREATE
          : refusal(
              {
                code: MIGRATION_EXECUTOR_UNAVAILABLE_CODE,
                message: reason.slice(0, MAX_MIGRATION_CHECK_TEXT),
              },
              `If no one approved the ${executor} binary on this Node, run 'maia integration plan ${integration}' and 'maia integration apply ${integration} --plan <plan-id>'; otherwise do what the reason says. Then plan again.`,
            ),
      );
};

const unaccountable = (actorId: string): Refusal =>
  refusal(
    {
      code: "accountable_required",
      message: "An Agent to create needs an accountable actor.",
    },
    `Name who answers for the Agent: add '--accountable ${actorId}' to the plan and the apply.`,
    { accountableActorId: actorId },
  );

const UNKNOWN_AGENT = refusal(
  {
    code: "invalid_argument",
    message: "The Node takes no Agent of this definition.",
  },
  "Check the Agent's executor, name and instructions, and that its executor takes its effort and model.",
);

/**
 * An Agent is accountable to the actor who confirms its create, which the
 * file never names: `--accountable` does, and must name that actor. The
 * spec carries the effort, model and Connection an apply sends, so the
 * check refuses what the create would: an effort the executor does not
 * take, or a Connection that cannot serve it. Then it refuses an executor
 * that cannot run on this Node yet.
 */
const agent = (
  check: Check,
  { class: _class, projectId, ...route }: Item<"agents">,
): Forecast => {
  const { accountableActorId, actorId, services } = check;
  if (accountableActorId === undefined)
    return Effect.succeed(unaccountable(actorId));
  const spec = agentSpecSchema.safeParse({
    accountableActorId,
    ...route,
    placement: "local",
  });
  if (!spec.success) return Effect.succeed(UNKNOWN_AGENT);
  return Effect.andThen(
    services.database.checkAgentCreate({
      actorId,
      ...(projectId === undefined ? {} : { projectId }),
      spec: spec.data,
    }),
    readyOn(check, route.harness),
  );
};

/** A routine's create checks, then the executor its template runs on, once its Project and Agent exist. */
const routine = (check: Check, item: Item<"routines">): Forecast =>
  Effect.andThen(
    checkRoutineCreate(check.services, {
      schedule: item.schedule,
      ...(item.template === undefined ? {} : { template: item.template }),
    }),
    item.template === undefined
      ? Effect.succeed(CREATE)
      : Effect.flatMap(
          check.services.database.fireExecutor(item.template),
          (executor) =>
            executor === undefined
              ? Effect.succeed(CREATE)
              : readyOn(check, executor),
        ),
  );

/** A session of a Project still to create: the Project holds no grant yet. */
const ungrantedYet = (connectionId: string): Refusal =>
  refusal(
    {
      code: "configuration_invalid",
      message: `Connection ${connectionId} is granted to no Project of this file yet: its Project is still to create.`,
    },
    `Apply once to register the Project, run 'maia connection grant set ${connectionId} --project <project-id>', then apply again.`,
    { grant: { connectionId } },
  );

/** The executor's system-default Connection, or its refusal with what the item needs. */
const adoptionConnection = (
  { services }: Check,
  executor: Item<"sessions">["executor"],
): Effect.Effect<Refusal | string, NodeRuntimeError> =>
  Effect.catchIf(
    requireAdoptionConnection(services, executor),
    ({ code }) => code === "adoption_refused",
    (error) =>
      Effect.succeed(
        refusal(
          error,
          `Create or enable the system-default ${executor} Connection, as the reason says, then plan again.`,
          { connection: { executor } },
        ),
      ),
  );

/**
 * An adoption runs on the executor's system-default Connection, and the
 * Node admits the adopted Session as any new Session: no hold on its Project
 * or Connection, and a grant of the Connection to its Project.
 */
const session = (
  check: Check,
  { executor, projectId }: Item<"sessions">,
): Forecast =>
  Effect.gen(function* () {
    const connected = yield* adoptionConnection(check, executor);
    if (typeof connected !== "string") return connected;
    if (projectId === undefined) return ungrantedYet(connected);
    const subject = { connectionId: connected, projectId };
    const admitted: Forecast = Effect.as(
      check.services.database.requireAdoptionAdmission(subject),
      CREATE,
    );
    return yield* Effect.catchIf(
      admitted,
      ({ code }) => code === "configuration_invalid",
      (error): Forecast =>
        Effect.succeed(
          refusal(
            error,
            `Run 'maia connection grant set ${connected} --project ${projectId}'.`,
            { grant: subject },
          ),
        ),
    );
  });

const forecastItem =
  (check: Check) =>
  (
    item: MigrationPlanCheckItem,
  ): Effect.Effect<MigrationPlanForecast, NodeRuntimeError> => {
    switch (item.class) {
      case "agents":
        return forecastOf(agent(check, item));
      case "projects":
        return forecastOf(project(check, item));
      case "routines":
        return forecastOf(routine(check, item));
      case "sessions":
        return forecastOf(session(check, item));
    }
  };

/**
 * `migration.plan.check`: one forecast per item, in order, from the same
 * checks each class's create runs, with no preview kept and nothing written.
 * Items run one at a time, so a large file never fills the repository
 * inspector's queue. A store the Node cannot read fails the whole check.
 */
export const checkMigrationPlan = (
  services: MigrationCheckServices,
  actorId: string,
  { accountableActorId, items }: MigrationPlanCheckParameters,
): Effect.Effect<MigrationPlanCheckResult, NodeRuntimeError> =>
  Effect.map(
    Effect.forEach(
      items,
      forecastItem({
        ...(accountableActorId === undefined ? {} : { accountableActorId }),
        actorId,
        services,
      }),
    ),
    (forecasts) => ({ items: forecasts, method: "migration.plan.check" }),
  );
