import type { ProtocolError } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { LOCAL_NODE } from "../../command-line/input/index.js";
import { operationError } from "../../local-node/index.js";
import { MIGRATION_SCHEMA, type MigrationFile } from "../format/index.js";

import { checkCreates } from "./check.js";
import {
  planAgents,
  planHosts,
  planProjects,
  planRoutines,
  planSessions,
} from "./classes.js";
import {
  type Decision,
  hashOf,
  type NodeIdentity,
  type PlanContext,
  type PlanItem,
  type PlanScope,
  type Read,
  unsupported,
} from "./item.js";
import { routeAgents } from "./route.js";

/** The classes of a plan, in the order an apply takes them: an item follows what it refers to. */
export const PLAN_CLASSES = [
  "projects",
  "sessions",
  "agents",
  "memory",
  "routines",
  "skills",
  "hosts",
] as const;

/** One class of a plan: its counts, its items, and why no operation imports the class yet. */
export type PlanClass = {
  readonly count: number;
  readonly create: number;
  readonly exists: number;
  readonly items: readonly PlanItem[];
  readonly notImportable?: { readonly reason: string };
  readonly refuse: number;
  readonly skip: number;
};

/** The Node a plan read: the name the command addressed it by, and what the Node says of itself. */
export type PlannedNode = NodeIdentity & { readonly name: string };

/**
 * What `maia migrate plan` prints: a forecast made from reads. Two runs over
 * the same file and the same running Node give the same plan while the Node
 * holds the same records.
 */
export type MigrationPlan = {
  readonly classes: Readonly<Record<(typeof PLAN_CLASSES)[number], PlanClass>>;
  readonly digest: string;
  readonly fileHash: string;
  readonly node: PlannedNode;
  readonly schema: typeof MIGRATION_SCHEMA;
};

/** The classes no operation imports yet, each with the reason. */
const NOT_IMPORTABLE = {
  memory: {
    reason:
      "Importing Agent memory entries into a Project Page is not supported yet.",
  },
  skills: {
    reason:
      "A Node takes its skills as one set pinned by digest; no operation adds one referenced skill yet.",
  },
} as const;

const count = (items: readonly PlanItem[], action: Decision["action"]) =>
  items.filter((item) => item.action === action).length;

const classOf = (
  items: readonly PlanItem[],
  notImportable?: PlanClass["notImportable"],
): PlanClass => ({
  count: items.length,
  create: count(items, "create"),
  exists: count(items, "exists"),
  items,
  ...(notImportable === undefined || items.length === 0
    ? {}
    : { notImportable }),
  refuse: count(items, "refuse"),
  skip: count(items, "skip"),
});

/** The items of the two classes no operation imports yet, each with its class's reason. */
const unsupportedOf = ({ agents = [], skills = [] }: MigrationFile) => ({
  memory: classOf(
    agents.flatMap(({ memory = [], sourceId }) =>
      memory.map((entry) =>
        unsupported(
          `${sourceId}/${entry.sourceId}`,
          entry,
          NOT_IMPORTABLE.memory.reason,
        ),
      ),
    ),
    NOT_IMPORTABLE.memory,
  ),
  skills: classOf(
    skills.map((item) =>
      unsupported(item.sourceId, item, NOT_IMPORTABLE.skills.reason),
    ),
    NOT_IMPORTABLE.skills,
  ),
});

const UNIDENTIFIED: ProtocolError = {
  code: "node_unavailable",
  message: "The Node did not say which Node it is, so no plan binds to it.",
  retryable: true,
};

/**
 * The addressed Node, as it identifies itself when the command connects: no
 * request of its own. A connection the Node refused ends with the Node's own
 * answer, as every other read does.
 */
const nodeOf = (context: PlanContext): Read<PlannedNode> => {
  const { readStatus } = context.dependencies;
  return readStatus === undefined
    ? Effect.fail(UNIDENTIFIED)
    : Effect.suspend(readStatus).pipe(
        Effect.map(({ instanceId, profile }) => ({
          instanceId,
          name: context.node ?? LOCAL_NODE,
          profile,
        })),
        Effect.mapError(operationError),
      );
};

/** The items of each class the Node checks, from reads of the addressed Node: an item follows what it refers to. */
const readPlans = (scope: PlanScope, file: MigrationFile) =>
  Effect.gen(function* () {
    const { agents = [], projects: folders = [], routines = [] } = file;
    const projects = yield* planProjects(scope, folders);
    const sessions = yield* planSessions(scope, file.sessions ?? [], projects);
    const planned = {
      agents: yield* planAgents(scope, agents, { projects, sessions }),
      projects,
      sessions,
    };
    return {
      ...planned,
      routines: yield* planRoutines(scope, routines, planned),
    };
  });

/** The forecast of every class, from reads of the addressed Node and its create checks. */
const classesOf = (
  file: MigrationFile,
  context: PlanContext,
  accountable: string | undefined,
): Read<MigrationPlan["classes"]> =>
  Effect.gen(function* () {
    const scope = { ...context, origin: file.origin };
    const read = yield* readPlans(scope, file);
    const agents = yield* routeAgents(context, file, read.agents);
    const plans = { ...read, agents };
    const checked = yield* checkCreates(context, accountable, { file, plans });
    return {
      ...unsupportedOf(file),
      agents: classOf(checked.agents),
      hosts: classOf(yield* planHosts(scope, file.hosts ?? [])),
      projects: classOf(checked.projects),
      routines: classOf(checked.routines),
      sessions: classOf(checked.sessions),
    };
  });

/**
 * The forecast as the digest binds it: a refused item by its code and what
 * it needs, not by the Node's wording, which may name the time it checked;
 * an existing item without `paused`, which no apply acts on.
 */
const decided = (
  classes: MigrationPlan["classes"],
): Readonly<Record<string, unknown>> =>
  Object.fromEntries(
    Object.entries(classes).map(([kind, planned]) => [
      kind,
      {
        ...planned,
        items: planned.items.map((item) => {
          if (item.action === "exists") {
            const { paused: _paused, ...bound } = item;
            return bound;
          }
          if (item.action !== "refuse") return item;
          const { fix: _fix, reason: _reason, ...bound } = item;
          return bound;
        }),
      },
    ]),
  );

/**
 * The plan of a migration file on the Node the command addresses. Every call
 * is a read operation, so the plan writes nothing on any Node. The plan is a
 * forecast: `migration.plan.check` runs each create's own checks, with the
 * accountable actor `--accountable` names, and the Node decides each item
 * again when an apply asks it. The digest
 * covers a hash of the whole file, the Node's identity and the forecast
 * (a refused item by its code and needs), so
 * an apply by that digest runs the same file against the same running Node
 * with the forecast a person or an agent reviewed.
 */
export const planMigration = (
  file: MigrationFile,
  context: PlanContext,
  accountable?: string,
): Read<MigrationPlan> =>
  Effect.gen(function* () {
    const classes = yield* classesOf(file, context, accountable);
    const node = yield* nodeOf(context);
    const body = {
      classes,
      fileHash: hashOf(file),
      node,
      schema: MIGRATION_SCHEMA,
    } as const;
    return { ...body, digest: hashOf({ ...body, classes: decided(classes) }) };
  });
