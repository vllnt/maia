import {
  type MigrationPlanCheckItem,
  migrationPlanCheckParametersSchema,
  type MigrationPlanForecast,
  type ProtocolError,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { MigrationFile } from "../format/index.js";

import { inputOf, placeOf, scheduleOf } from "./classes.js";
import {
  ask,
  idOf,
  named,
  type PlanContext,
  type PlanItem,
  type Read,
  type Refusal,
} from "./item.js";

/** The classes whose creates the Node checks before an apply. */
type Checked = "agents" | "projects" | "routines" | "sessions";

type Plans = Readonly<Record<Checked, readonly PlanItem[]>>;

/** One create to check: the plan item it stands for and what the Node checks, as the file gives it. */
type Candidate = {
  readonly check: unknown;
  readonly kind: Checked;
  readonly sourceId: string;
};

const refuse = (code: string, reason: string, fix: string): Refusal => ({
  action: "refuse",
  code,
  fix,
  reason,
});

/** The code of an item whose reference names an item the plan refuses: an apply never sends it. */
const DEPENDENCY_REFUSED = "dependency_not_applied";

/** The file's item a plan item names. */
const fileItem = <TItem extends { readonly sourceId: string }>(
  items: readonly TItem[] | undefined,
  sourceId: string,
): TItem | undefined => items?.find((item) => item.sourceId === sourceId);

const projectCheck = (
  file: MigrationFile,
  { commandId, sourceId }: PlanItem,
): unknown => {
  const path = fileItem(file.projects, sourceId)?.path;
  return path === undefined || commandId === undefined
    ? undefined
    : { class: "projects", commandId, rootPath: path };
};

/** An Agent as its create would define it: its effort, and its model with the Connection that serves it. */
const agentCheck = (
  file: MigrationFile,
  plans: Plans,
  { connectionId, sourceId }: PlanItem,
): unknown => {
  const item = fileItem(file.agents, sourceId);
  if (item?.executor === undefined) return undefined;
  const projectId = idOf(named(plans.projects, item.project));
  return {
    class: "agents",
    ...(connectionId === undefined ? {} : { connectionId }),
    ...(item.effort === undefined ? {} : { effort: item.effort }),
    harness: item.executor,
    instruction: item.instructions,
    ...(item.model === undefined ? {} : { model: item.model }),
    name: item.name,
    ...(projectId === undefined ? {} : { projectId }),
  };
};

/** A routine's template once its Project and Agent have records; its schedule alone before. */
const routineCheck = (
  file: MigrationFile,
  plans: Plans,
  { commandId, sourceId }: PlanItem,
): unknown => {
  const item = fileItem(file.routines, sourceId);
  if (item === undefined || commandId === undefined) return undefined;
  const place = placeOf(item, plans);
  const input =
    place === undefined ? undefined : inputOf(item, commandId, place);
  return input?.success === true
    ? {
        class: "routines",
        schedule: input.data.schedule,
        template: input.data.template,
      }
    : { class: "routines", schedule: scheduleOf(item) };
};

const sessionCheck = (
  file: MigrationFile,
  plans: Plans,
  { sourceId }: PlanItem,
): unknown => {
  const item = fileItem(file.sessions, sourceId);
  if (item === undefined || !("executor" in item.transcript)) return undefined;
  const projectId = idOf(named(plans.projects, item.project));
  return {
    class: "sessions",
    executor: item.transcript.executor,
    ...(projectId === undefined ? {} : { projectId }),
  };
};

const CHECKS: Readonly<
  Record<
    Checked,
    (file: MigrationFile, plans: Plans, item: PlanItem) => unknown
  >
> = {
  agents: agentCheck,
  projects: (file, _plans, item) => projectCheck(file, item),
  routines: routineCheck,
  sessions: sessionCheck,
};

/** In apply order: an item follows what it refers to, so a refusal reaches what refers to it. */
const CHECKED: readonly Checked[] = [
  "projects",
  "sessions",
  "agents",
  "routines",
];

/** The check as the protocol takes it, or undefined for an item no Node takes. */
const decoded = (check: unknown): MigrationPlanCheckItem | undefined => {
  const parsed = migrationPlanCheckParametersSchema.safeParse({
    items: [check],
  });
  return parsed.success ? parsed.data.items[0] : undefined;
};

const NO_SUCH_ITEM = refuse(
  "invalid_argument",
  "The Node takes no item of this definition.",
  "Check the item's executor, effort, name, instructions and schedule.",
);

const decisionOf = (forecast: MigrationPlanForecast): Refusal | undefined =>
  forecast.forecast === "create"
    ? undefined
    : {
        action: "refuse",
        code: forecast.code,
        fix: forecast.fix,
        ...(forecast.needs === undefined ? {} : { needs: forecast.needs }),
        reason: forecast.reason,
      };

const keyOf = (kind: Checked, sourceId: string) => `${kind}/${sourceId}`;

type Sent = {
  readonly item: MigrationPlanCheckItem;
  readonly kind: Checked;
  readonly sourceId: string;
};

/** The Node's refusals of the items sent; each forecast shares its item's index. */
const refusedOf = (
  sent: readonly Sent[],
  forecasts: readonly MigrationPlanForecast[],
) =>
  sent.flatMap(({ kind, sourceId }, index) => {
    const forecast = forecasts[index];
    const refused = forecast === undefined ? undefined : decisionOf(forecast);
    return refused === undefined
      ? []
      : [[keyOf(kind, sourceId), refused] as const];
  });

/** An answer whose forecasts do not pair one to one with the items sent. */
const MISCOUNTED: ProtocolError = {
  code: "node_unavailable",
  message:
    "The Node answered migration.plan.check with a forecast count other than the items sent.",
  retryable: false,
};

/**
 * The items of one `migration.plan.check` request. The Node takes them one at
 * a time, and a new Project's folder inspection takes about 0.35 s on a fresh
 * Node, so a whole file of them outlasts the 5 s request deadline; 8 stay
 * well inside it.
 */
const CHECK_BATCH = 8;

/** The Node's forecasts of one batch, one per item. */
const batchForecasts = (
  context: PlanContext,
  accountable: string | undefined,
  batch: readonly Sent[],
): Read<readonly MigrationPlanForecast[]> =>
  Effect.flatMap(
    ask(
      context.dependencies.call?.("migration.plan.check", {
        ...(accountable === undefined
          ? {}
          : { accountableActorId: accountable }),
        items: batch.map(({ item }) => item),
      }),
    ),
    ({ items }) =>
      items.length === batch.length
        ? Effect.succeed(items)
        : Effect.fail(MISCOUNTED),
  );

/**
 * The Node's forecasts of the items sent, one per item, in order: one
 * request per batch, one after another. The Node checks each item on its
 * own, so the forecasts match those of a single request.
 */
const forecastsOf = (
  context: PlanContext,
  accountable: string | undefined,
  sent: readonly Sent[],
): Read<readonly MigrationPlanForecast[]> =>
  Effect.map(
    Effect.forEach(
      Array.from({ length: Math.ceil(sent.length / CHECK_BATCH) }, (_, index) =>
        sent.slice(index * CHECK_BATCH, (index + 1) * CHECK_BATCH),
      ),
      (batch) => batchForecasts(context, accountable, batch),
    ),
    (batches) => batches.flat(),
  );

/** The refusals of the Node's checks, by class and source id. */
const refusalsOf = (
  context: PlanContext,
  accountable: string | undefined,
  candidates: readonly Candidate[],
): Read<ReadonlyMap<string, Refusal>> => {
  const parsed = candidates.map((candidate) => ({
    ...candidate,
    item: decoded(candidate.check),
  }));
  const sent = parsed.flatMap(({ item, kind, sourceId }): readonly Sent[] =>
    item === undefined ? [] : [{ item, kind, sourceId }],
  );
  const unfit = parsed
    .filter(({ item }) => item === undefined)
    .map(
      ({ kind, sourceId }) => [keyOf(kind, sourceId), NO_SUCH_ITEM] as const,
    );
  if (sent.length === 0) return Effect.succeed(new Map(unfit));
  return Effect.map(
    forecastsOf(context, accountable, sent),
    (items) => new Map([...unfit, ...refusedOf(sent, items)]),
  );
};

/** The plan item a reference names, when the plan refuses it. */
const refusedRef = (
  items: readonly PlanItem[],
  reference: string | undefined,
): PlanItem | undefined => {
  const item = named(items, reference);
  return item?.action === "refuse" ? item : undefined;
};

const dependencyRefusal = (kind: string, sourceId: string): Refusal =>
  refuse(
    DEPENDENCY_REFUSED,
    `The ${kind} item ${sourceId} it refers to is refused.`,
    `Fix the ${kind} item ${sourceId} first.`,
  );

/** The Project, home Session and Agent a file's item refers to, by source id. */
type References = {
  readonly agent?: string | undefined;
  readonly project?: string | undefined;
  readonly session?: string | undefined;
};

/** A file's item that may name a Project, an Agent and a Session. */
type Referring = {
  readonly agent?: string | undefined;
  readonly project?: string | undefined;
  readonly session?:
    undefined | { readonly id: string } | { readonly sourceId: string };
};

/** What an item refers to; a Session it names by id is no item of the file. */
const referencesOf = (item: Referring | undefined): References => ({
  agent: item?.agent,
  project: item?.project,
  session:
    item?.session !== undefined && "sourceId" in item.session
      ? item.session.sourceId
      : undefined,
});

const REFERENCES: Readonly<
  Record<
    Checked,
    (file: MigrationFile, sourceId: string) => References | undefined
  >
> = {
  agents: (file, sourceId) => referencesOf(fileItem(file.agents, sourceId)),
  projects: () => ({}),
  routines: (file, sourceId) => referencesOf(fileItem(file.routines, sourceId)),
  sessions: (file, sourceId) => fileItem(file.sessions, sourceId),
};

/** The classes an item refers to, in the order the plan checks a reference. */
const REFERRED = [
  ["projects", "project"],
  ["sessions", "session"],
  ["agents", "agent"],
] as const;

/** A create item whose Project, home Session or Agent the plan refuses: an apply never sends it. */
const blockedBy = (
  plans: Plans,
  references: References | undefined,
): Refusal | undefined => {
  const [first] = REFERRED.flatMap(([kind, key]) => {
    const refused = refusedRef(plans[kind], references?.[key]);
    return refused === undefined
      ? []
      : [dependencyRefusal(kind, refused.sourceId)];
  });
  return first;
};

/** Each create item that the Node refuses, or that refers to a refused item, as `refuse`. */
const settle = (
  file: MigrationFile,
  plans: Plans,
  refusals: ReadonlyMap<string, Refusal>,
): Plans =>
  CHECKED.reduce<Plans>(
    (settled, kind) => ({
      ...settled,
      [kind]: settled[kind].map((item): PlanItem => {
        if (item.action !== "create") return item;
        const { clamped, commandId, contentHash, sourceId } = item;
        const refused =
          blockedBy(settled, REFERENCES[kind](file, sourceId)) ??
          refusals.get(keyOf(kind, sourceId));
        return refused === undefined
          ? item
          : {
              ...refused,
              ...(clamped === undefined ? {} : { clamped }),
              ...(commandId === undefined ? {} : { commandId }),
              contentHash,
              sourceId,
            };
      }),
    }),
    plans,
  );

/**
 * Asks the Node, in reads of at most 8 items each, whether it would take each
 * item the plan would create: the checks each class's create runs, with no preview and no
 * write. An item the Node would refuse is `refuse`, with its code, reason,
 * fix and needs, and so is an item that refers to it.
 */
export const checkCreates = (
  context: PlanContext,
  accountable: string | undefined,
  { file, plans }: { readonly file: MigrationFile; readonly plans: Plans },
): Read<Plans> => {
  const candidates = CHECKED.flatMap((kind) =>
    plans[kind].flatMap((item): readonly Candidate[] => {
      if (item.action !== "create") return [];
      const check = CHECKS[kind](file, plans, item);
      return check === undefined || check === null
        ? []
        : [{ check, kind, sourceId: item.sourceId }];
    }),
  );
  return Effect.map(refusalsOf(context, accountable, candidates), (refusals) =>
    settle(file, plans, refusals),
  );
};
