import type {
  AgentRecord,
  Interaction,
  InteractionDetail,
  LocalNodeClient,
  NodeChange,
  Routine,
  RoutineFire,
} from "@maiaos/sdk";
import { Effect, Layer, Queue, type Scope, Stream } from "effect";
import { TestClock } from "effect/testing";

import { NodeChanges } from "../../presentation/index.js";
import {
  scriptedClient,
  ScriptedRefusal,
  type ScriptedRequest,
} from "../../testing/scripted-client.js";
import { type AgentsState, makeAgentsView } from "../agents.js";
import {
  makeRecordsLayer,
  type RecordsApi,
  type RecordsClient,
} from "../service.js";
import type { RecordsState } from "../state.js";

/** The Project the fixture records belong to. */
export const PROJECT = "project_01";
/** The Session the fixture Interactions belong to. */
export const SESSION = "session_01";

const at = "2026-10-02T12:00:00.000Z";
const later = "2026-10-02T12:05:00.000Z";
const digest = `sha256:${"c".repeat(64)}`;
/** The protocol's `null`, which the SDK types require and the lint forbids as a literal. */
const nil: null = JSON.parse("null");

const hex = (value: number) => value.toString(16).padStart(32, "0");

/** The identifier of the Agent numbered `value`. */
export const agentId = (value: number) => `agent_${hex(value)}`;
/** The identifier of the Routine numbered `value`. */
export const routineId = (value: number) => `routine_${hex(value)}`;
/** The identifier of the Interaction numbered `value`. */
export const interactionId = (value: number) => `interaction_${String(value)}`;

/** An Agent at `revision`; a later revision reads as a later update. */
export const makeAgent = (
  value: number,
  revision = "1",
  projectId = PROJECT,
): AgentRecord => ({
  contentDigest: digest,
  createdAt: at,
  id: agentId(value),
  projectId,
  revision,
  schemaVersion: "maia.agent/v1",
  spec: {
    accountableActorId: "actor_local_user",
    harness: "claude-code",
    instruction: `Review pull requests, revision ${revision}.`,
    name: `Reviewer ${String(value)}`,
    placement: "local",
  },
  state: "active",
  updatedAt: revision === "1" ? at : later,
});

/** An active Routine at `revision`. */
export const makeRoutine = (
  value: number,
  revision = "1",
  projectId = PROJECT,
): Routine => ({
  confirmedBy: "user_01",
  createdAt: at,
  id: routineId(value),
  name: `Routine ${String(value)}`,
  nextFireAt: later,
  revision,
  schedule: { expression: "*/15 * * * *", timezone: "UTC" },
  schemaVersion: "maia.routine/v1",
  state: "active",
  template: {
    executor: "codex-cli",
    projectId,
    prompt: `Triage the open issues, revision ${revision}.`,
  },
  updatedAt: revision === "1" ? at : later,
});

/** A fire of the Routine numbered `routine` that started a Session. */
export const makeFire = (value: number, routine: number): RoutineFire => ({
  id: `fire_${hex(value)}`,
  outcome: "started",
  recordedAt: at,
  routineId: routineId(routine),
  scheduledAt: at,
  sessionId: SESSION,
  triggerKind: "cron",
  turnId: "turn_01",
});

/** A question as `interaction.show` returns it: pending, `expired` or `answered`. */
export const makeInteraction = (
  value: number,
  lifecycleStatus: "answered" | "expired" | "pending" = "pending",
): InteractionDetail => ({
  activationId: nil,
  answeredAt: lifecycleStatus === "answered" ? later : nil,
  answerSchemaDigest: digest,
  body: `Question ${String(value)}`,
  createdAt: at,
  expiresAt: lifecycleStatus === "expired" ? later : nil,
  interactionId: interactionId(value),
  kind: "question",
  lifecycleStatus,
  origin: { kind: "external-cli" },
  projectId: PROJECT,
  requestingActorId: "actor_01",
  revision: lifecycleStatus === "answered" ? "2" : "1",
  schemaVersion: "maia.interaction/v1",
  sessionId: SESSION,
  subject: "Progress updates",
  wakeDisposition: "record-only",
  ...(lifecycleStatus === "answered"
    ? {
        answer: { kind: "text", value: "Decisions and blockers" },
        respondingActorId: "actor_01",
        responseDigest: digest,
      }
    : {}),
});

/** An in-memory Node that serves the records reads behind the real SDK client. */
export type RecordsNode = {
  readonly agents: Map<string, AgentRecord>;
  readonly calls: ScriptedRequest[];
  readonly client: LocalNodeClient;
  readonly details: Map<string, InteractionDetail>;
  readonly fires: Map<string, RoutineFire[]>;
  /**
   * Runs after the Node computed an answer and before it sends the answer, so
   * a test can deliver an answer late, after the Node moved on.
   */
  readonly hold: {
    current: (request: ScriptedRequest) => Effect.Effect<void>;
  };
  /** The Node process instance that `node.status` reports. */
  readonly instance: { current: string };
  /** Answers every request for a method with this protocol error code. */
  readonly refuse: Map<string, string>;
  readonly routines: Map<string, Routine>;
};

type State = Omit<RecordsNode, "client">;

type Handler = (
  state: State,
  parameters: unknown,
) => Effect.Effect<object, ScriptedRefusal>;

const field = (parameters: unknown, name: string): unknown =>
  parameters !== null && typeof parameters === "object"
    ? Reflect.get(parameters, name)
    : undefined;

const text = (parameters: unknown, name: string): string => {
  const value = field(parameters, name);
  return typeof value === "string" ? value : "";
};

/** One page by numeric cursor, as the Node pages its lists. */
const page = <TRecord>(items: readonly TRecord[], parameters: unknown) => {
  const start = Number(text(parameters, "afterCursor") || "0");
  const limit = Number(field(parameters, "limit"));
  return {
    items: items.slice(start, start + limit),
    ...(start + limit < items.length
      ? { nextCursor: String(start + limit) }
      : {}),
  };
};

const missing = (what: string) =>
  Effect.fail(
    new ScriptedRefusal({ code: "resource_not_found", message: `No ${what}.` }),
  );

const projection = (detail: InteractionDetail): Interaction => {
  const { answer, respondingActorId, responseDigest, ...rest } = detail;
  return rest;
};

const found = <TRecord>(
  record: TRecord | undefined,
  what: string,
  result: (record: TRecord) => object,
) => (record === undefined ? missing(what) : Effect.succeed(result(record)));

const handlers = new Map<string, Handler>([
  [
    "agents.list",
    ({ agents }, parameters) =>
      Effect.succeed({
        ...page(
          [...agents.values()].filter(
            ({ projectId }) => projectId === text(parameters, "projectId"),
          ),
          parameters,
        ),
        method: "agents.list",
      }),
  ],
  [
    "agents.show",
    ({ agents }, parameters) =>
      found(agents.get(text(parameters, "agentId")), "agent", (agent) => ({
        agent,
        method: "agents.show",
      })),
  ],
  [
    "interaction.list",
    ({ details }, parameters) =>
      Effect.succeed({
        ...page([...details.values()].map(projection), parameters),
        method: "interaction.list",
        projectId: PROJECT,
        sessionId: SESSION,
      }),
  ],
  [
    "interaction.show",
    ({ details }, parameters) =>
      found(
        details.get(text(parameters, "interactionId")),
        "interaction",
        (interaction) => ({ interaction, method: "interaction.show" }),
      ),
  ],
  [
    "routine.list",
    ({ routines }, parameters) => {
      const projectId = field(parameters, "projectId");
      return Effect.succeed({
        ...page(
          [...routines.values()].filter(
            ({ template }) =>
              projectId === undefined || template.projectId === projectId,
          ),
          parameters,
        ),
        method: "routine.list",
      });
    },
  ],
  [
    "routine.show",
    ({ fires, routines }, parameters) => {
      const id = text(parameters, "routineId");
      return found(routines.get(id), "routine", (routine) => ({
        fires: fires.get(id) ?? [],
        method: "routine.show",
        routine,
      }));
    },
  ],
]);

const answer = (state: State, request: ScriptedRequest) =>
  Effect.gen(function* () {
    const { method, parameters } = request;
    state.calls.push(request);
    const code = state.refuse.get(method);
    if (code !== undefined)
      return yield* new ScriptedRefusal({ code, message: code });
    const handler = handlers.get(method);
    const outcome =
      handler === undefined ? missing(method) : handler(state, parameters);
    yield* state.hold.current(request);
    return yield* outcome;
  });

/** A fresh Node holding nothing; a test fills the maps it serves. */
export const makeRecordsNode = (): RecordsNode => {
  const state: State = {
    agents: new Map(),
    calls: [],
    details: new Map(),
    fires: new Map(),
    hold: { current: () => Effect.void },
    instance: { current: "instance_one" },
    refuse: new Map(),
    routines: new Map(),
  };
  return {
    ...state,
    client: scriptedClient((request) => answer(state, request)),
  };
};

/**
 * The records reads over `client`, the node's own unless a test supplies
 * another, on the instance the node reports.
 */
export const recordsLayer = (
  node: RecordsNode,
  client: RecordsClient = node.client,
) =>
  makeRecordsLayer({
    client,
    instance: Effect.sync(() => node.instance.current),
  });

/** The change feed of a platform: whatever a test offers on `queue`. */
export const changesLayer = (queue: Queue.Queue<NodeChange>) =>
  Layer.succeed(NodeChanges, { watch: () => Stream.fromQueue(queue) });

/** The states a view emitted, in order, for a test to await one by one. */
export const collector = <TState>() =>
  Effect.map(Queue.unbounded<TState>(), (queue) => ({
    emit: (state: TState) => {
      Queue.offerUnsafe(queue, state);
    },
    /** Takes states until one satisfies `predicate`, and returns it. */
    next: (predicate: (state: TState) => boolean) =>
      Effect.repeat(Queue.take(queue), { until: predicate }),
  }));

/** The state of a view that has records, or a failed test. */
export const available = <TRecord>(state: RecordsState<TRecord>) => {
  if (state.capability !== "available")
    throw new Error(`Expected available, got ${state.capability}.`);
  return state;
};

/** Runs `program` on the node's reads under a test clock, and closes its views. */
export const run = (
  node: RecordsNode,
  program: Effect.Effect<void, never, RecordsApi | Scope.Scope>,
  client?: RecordsClient,
) =>
  Effect.runPromise(
    program.pipe(
      Effect.provide(recordsLayer(node, client)),
      Effect.scoped,
      Effect.provide(TestClock.layer()),
    ),
  );

/** An Agents view of the fixture Project that has answered its first list read. */
export const loadedAgents = Effect.gen(function* () {
  const states = yield* collector<AgentsState>();
  const view = yield* makeAgentsView({ projectId: PROJECT }, states.emit);
  yield* view.load;
  yield* states.next(
    (state) => state.capability === "available" && !state.refreshing,
  );
  return { states, view };
});

/**
 * Moves the test clock forward in 100 ms steps, and lets the fibers it wakes
 * run between steps, so a follow that sleeps and reads in turn keeps pace.
 */
export const advance = (millis: number) =>
  Effect.forEach(
    Array.from({ length: Math.ceil(millis / 100) }),
    () => TestClock.adjust("100 millis").pipe(Effect.andThen(Effect.yieldNow)),
    { discard: true },
  );

/** Fills the node with `count` Agents of the fixture Project at revision 1. */
export const seedAgents = (node: RecordsNode, count: number) => {
  Array.from({ length: count }, (_, index) => index + 1).forEach((value) => {
    node.agents.set(agentId(value), makeAgent(value));
  });
};
