import type {
  AgentRecord,
  Interaction,
  InteractionDetail,
  Project,
  Routine,
  RoutineFire,
  Session,
} from "@maiaos/sdk";

import type { Reply } from "./scripted-transport.js";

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

/** An Agent of the fixture Project. */
export const makeAgent = (value: number): AgentRecord => ({
  contentDigest: digest,
  createdAt: at,
  id: agentId(value),
  projectId: PROJECT,
  revision: "1",
  schemaVersion: "maia.agent/v1",
  spec: {
    accountableActorId: "actor_local_user",
    harness: "claude-code",
    instruction: "Review pull requests.",
    name: `Reviewer ${String(value)}`,
    placement: "local",
  },
  state: "active",
  updatedAt: at,
});

/** An active Routine that runs every fifteen minutes. */
export const makeRoutine = (value: number): Routine => ({
  confirmedBy: "user_01",
  createdAt: at,
  id: routineId(value),
  name: `Routine ${String(value)}`,
  nextFireAt: later,
  revision: "1",
  schedule: { expression: "*/15 * * * *", timezone: "UTC" },
  schemaVersion: "maia.routine/v1",
  state: "active",
  template: {
    executor: "codex-cli",
    projectId: PROJECT,
    prompt: "Triage the open issues.",
  },
  updatedAt: at,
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

/** A pending question of the fixture Session. */
export const makeInteraction = (value: number): InteractionDetail => ({
  activationId: nil,
  answeredAt: nil,
  answerSchemaDigest: digest,
  body: `Question ${String(value)}`,
  createdAt: at,
  expiresAt: nil,
  interactionId: `interaction_${String(value)}`,
  kind: "question",
  lifecycleStatus: "pending",
  origin: { kind: "external-cli" },
  projectId: PROJECT,
  requestingActorId: "actor_01",
  revision: "1",
  schemaVersion: "maia.interaction/v1",
  sessionId: SESSION,
  subject: `Progress updates ${String(value)}`,
  wakeDisposition: "record-only",
});

/** The fixture Project. */
export const makeProject = (): Project => ({
  createdAt: at,
  id: PROJECT,
  name: "Maia Fixture",
  revision: "1",
  schemaVersion: 1,
  updatedAt: at,
});

/** The fixture Session. */
export const makeSession = (): Session => ({
  createdAt: at,
  id: SESSION,
  projectId: PROJECT,
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: at,
  workspaceId: "workspace_01",
  workspaceRevision: "1",
});

const unobserved = (budget: string) => ({
  availableTrees: 0,
  budget,
  state: "unavailable",
  unavailableTrees: 1,
  warningTrees: 0,
});

/** What `node.status` answers: the Node process instance the records views read first. */
export const STATUS_RESULT = {
  instanceId: "instance_one",
  lifecycle: "ready",
  method: "node.status",
  pid: 42,
  processResources: {
    activeTrees: 1,
    admission: {
      availableTrees: 7,
      capacity: 8,
      queuedSpawns: 0,
      state: "available",
      usedTrees: 1,
    },
    capability: {
      hardLimitEnforcement: "unavailable",
      metricSampling: "host_sampled",
      mode: "macos_cooperative",
      observedPressureTermination: "disabled",
      releaseQualified: false,
      sourceCandidate: true,
    },
    cleanupUnknownTrees: 0,
    fencedTrees: 0,
    nextStep: "none",
    observations: {
      cpuTimeMilliseconds: unobserved("declared_per_tree_limit"),
      fileDescriptorCount: unobserved("unavailable_not_declared"),
      ioReadBytes: unobserved("unavailable_not_declared"),
      ioWriteBytes: unobserved("unavailable_not_declared"),
      observedPeakRssBytes: unobserved("declared_per_tree_limit"),
      processCount: unobserved("declared_per_tree_limit"),
      rssBytes: unobserved("declared_per_tree_limit"),
      treeCount: 1,
    },
    pressure: "healthy",
    supervision: { trackedTrees: 1, watcherFibers: 1 },
  },
  profile: "default",
  startedAt: "2026-08-21T00:00:00.000Z",
  storage: {
    integrity: "ok",
    journalMode: "wal",
    schemaTag: "maia.node-storage/v28",
    schemaVersion: 28,
  },
};

/** The records the scripted Node holds. */
export type FixtureData = {
  readonly agents: readonly AgentRecord[];
  /** The fires of each Routine by identifier, newest first. */
  readonly fires: Readonly<Record<string, readonly RoutineFire[]>>;
  readonly interactions: readonly InteractionDetail[];
  readonly projects: readonly Project[];
  readonly routines: readonly Routine[];
  readonly sessions: readonly Session[];
};

/** A Node that holds nothing but answers every read. */
export const EMPTY_NODE: FixtureData = {
  agents: [],
  fires: {},
  interactions: [],
  projects: [],
  routines: [],
  sessions: [],
};

/** A Node that holds one of each record, with a fire for the Routine. */
export const FIXTURE_NODE: FixtureData = {
  agents: [makeAgent(1)],
  fires: { [routineId(1)]: [makeFire(1, 1)] },
  interactions: [makeInteraction(1)],
  projects: [makeProject()],
  routines: [makeRoutine(1)],
  sessions: [makeSession()],
};

const projection = (detail: InteractionDetail): Interaction => {
  const { answer, respondingActorId, responseDigest, ...rest } = detail;
  return rest;
};

const field = (parameters: unknown, name: string): unknown =>
  parameters !== null && typeof parameters === "object"
    ? Reflect.get(parameters, name)
    : undefined;

const missing: Reply = { refusal: "resource_not_found" };

type Handler = (data: FixtureData, parameters: unknown) => Reply;

const HANDLERS = new Map<string, Handler>([
  [
    "agents.list",
    (data, parameters) => ({
      result: {
        items: data.agents.filter(
          ({ projectId }) => projectId === field(parameters, "projectId"),
        ),
        method: "agents.list",
      },
    }),
  ],
  [
    "agents.show",
    (data, parameters) => {
      const agent = data.agents.find(
        ({ id }) => id === field(parameters, "agentId"),
      );
      return agent === undefined
        ? missing
        : { result: { agent, method: "agents.show" } };
    },
  ],
  [
    "interaction.list",
    (data) => ({
      result: {
        items: data.interactions.map(projection),
        method: "interaction.list",
        projectId: PROJECT,
        sessionId: SESSION,
      },
    }),
  ],
  [
    "interaction.show",
    (data, parameters) => {
      const interaction = data.interactions.find(
        ({ interactionId }) =>
          interactionId === field(parameters, "interactionId"),
      );
      return interaction === undefined
        ? missing
        : { result: { interaction, method: "interaction.show" } };
    },
  ],
  ["node.status", () => ({ result: STATUS_RESULT })],
  [
    "project.list",
    (data) => ({ result: { items: data.projects, method: "project.list" } }),
  ],
  [
    "routine.list",
    (data) => ({ result: { items: data.routines, method: "routine.list" } }),
  ],
  [
    "routine.show",
    (data, parameters) => {
      const id = String(field(parameters, "routineId"));
      const routine = data.routines.find((candidate) => candidate.id === id);
      return routine === undefined
        ? missing
        : {
            result: {
              fires: data.fires[id] ?? [],
              method: "routine.show",
              routine,
            },
          };
    },
  ],
  [
    "session.list",
    (data, parameters) => ({
      result: {
        items: data.sessions.filter(
          ({ projectId }) => projectId === field(parameters, "projectId"),
        ),
        method: "session.list",
      },
    }),
  ],
]);

/**
 * The scripted Node's answers over `data`. A method named in `refusals` is
 * refused with its code, and a method the fixture does not know is
 * `unsupported_method`, as a Node without the operation answers.
 */
export const answerFrom =
  (data: FixtureData, refusals: Readonly<Record<string, string>> = {}) =>
  (method: string, parameters: unknown): Reply => {
    const refusal = refusals[method];
    if (refusal !== undefined) return { refusal };
    return (
      HANDLERS.get(method)?.(data, parameters) ?? {
        refusal: "unsupported_method",
      }
    );
  };
