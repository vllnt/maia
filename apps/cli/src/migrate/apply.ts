import {
  type AgentsChangeConfirmParameters,
  type AgentsChangeConfirmResult,
  type AgentsChangePreviewParameters,
  type AgentsChangePreviewResult,
  agentSpecSchema,
  type GoalSetParameters,
  type GoalSetResult,
  type ProjectRegisterResult,
  type ProtocolError,
  type RemoteNodeRegisterConfirmParameters,
  type RemoteNodeRegisterConfirmResult,
  type RemoteNodeRegisterPreviewParameters,
  remoteNodeRegisterPreviewParametersSchema,
  type RemoteNodeRegisterPreviewResult,
  type RoutineCreateConfirmParameters,
  type RoutineCreateConfirmResult,
  type RoutineCreatePreviewParameters,
  type RoutineCreatePreviewResult,
  type SessionAdoptConfirmParameters,
  type SessionAdoptConfirmResult,
  type SessionAdoptPreviewOutcome,
  type SessionAdoptPreviewParameters,
  sessionAdoptPreviewParametersSchema,
  type WorkspaceListResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { LOCAL_NODE } from "../command-line/input/index.js";
import type { CliNodeEffect } from "../local-node/index.js";

import type { MigrationFile } from "./format/index.js";
import { inputOf } from "./plan/index.js";
import {
  ask,
  type Clamp,
  migrationCommandId,
  pages,
  type PlanContext,
  type PlanItem,
  type Read,
} from "./plan/index.js";
import { type MigrationPlan, PLAN_CLASSES } from "./plan/index.js";

type Operation<TInput, TResult> = (input: TInput) => CliNodeEffect<TResult>;

type Items<
  TName extends "agents" | "hosts" | "projects" | "routines" | "sessions",
> = NonNullable<MigrationFile[TName]>[number];

/**
 * What an apply needs of the CLI's context beyond a plan: each class's own
 * preview and confirmation, `project.register`, and the Workspace read an
 * adoption names its Workspace from. The type stays structural, as the
 * plan's does.
 */
export type ApplyContext = PlanContext & {
  readonly dependencies: PlanContext["dependencies"] & {
    readonly confirmAgentChange?: Operation<
      AgentsChangeConfirmParameters,
      AgentsChangeConfirmResult
    >;
    readonly confirmRemoteNodeRegister?: Operation<
      RemoteNodeRegisterConfirmParameters,
      RemoteNodeRegisterConfirmResult
    >;
    readonly confirmRoutineCreate?: Operation<
      RoutineCreateConfirmParameters,
      RoutineCreateConfirmResult
    >;
    readonly confirmSessionAdopt?: Operation<
      SessionAdoptConfirmParameters,
      SessionAdoptConfirmResult
    >;
    readonly listWorkspaces?: Operation<
      {
        readonly afterCursor: string;
        readonly limit: number;
        readonly projectId: string;
      },
      WorkspaceListResult
    >;
    readonly previewAgentChange?: Operation<
      AgentsChangePreviewParameters,
      AgentsChangePreviewResult
    >;
    readonly previewRemoteNodeRegister?: Operation<
      RemoteNodeRegisterPreviewParameters,
      RemoteNodeRegisterPreviewResult
    >;
    readonly previewRoutineCreate?: Operation<
      RoutineCreatePreviewParameters,
      RoutineCreatePreviewResult
    >;
    readonly previewSessionAdopt?: Operation<
      SessionAdoptPreviewParameters,
      SessionAdoptPreviewOutcome
    >;
    readonly registerProject?: Operation<
      {
        readonly commandId?: string;
        readonly name?: string;
        readonly path: string;
      },
      ProjectRegisterResult
    >;
    readonly setGoal?: Operation<GoalSetParameters, GoalSetResult>;
  };
};

type ClassName = (typeof PLAN_CLASSES)[number];

/**
 * What an apply did with one item. `applied`: the Node confirmed it, with
 * its receipt. `exists`: the Node held it already. `skipped`: the plan left
 * it out, with the reason. `refused`: the Node refused it, with its `code`.
 * `unknown`: the Node may have made it; an apply again settles it with the
 * same command ID. `not-attempted`: an item it refers to was not applied in
 * this run (`code` is `dependency_not_applied`). `pending`: a `--dry-run`
 * would ask the Node to create it. `paused`: the Node holds the routine
 * paused, as an import creates every routine; `resume` is the command that
 * starts one the file enables. `clamped`: the import raised the routine's
 * interval to the shortest one the Node takes, as the plan said.
 */
export type AppliedItem = {
  readonly clamped?: Clamp;
  readonly class: ClassName;
  readonly code?: string;
  readonly commandId?: string;
  readonly delivery?: "duplicate" | "new";
  readonly drift?: true;
  readonly id?: string;
  readonly matchedBy?: "name" | "native-id" | "source-id";
  readonly outcome:
    | "applied"
    | "exists"
    | "not-attempted"
    | "pending"
    | "refused"
    | "skipped"
    | "unknown";
  readonly paused?: true;
  readonly reason?: string;
  readonly receiptId?: string;
  readonly resume?: string;
  readonly sourceId: string;
};

/** What `maia migrate apply` reports: the plan's digest and Node, and every item in the plan's order. */
export type MigrationApply = {
  readonly applied: number;
  readonly digest: string;
  readonly items: readonly AppliedItem[];
  readonly node: MigrationPlan["node"];
};

type Outcome = Omit<AppliedItem, "class" | "sourceId">;

/** The Node's answers that leave an outcome unknown: it may have committed. */
const AMBIGUOUS_CODES: ReadonlySet<string> = new Set([
  "deadline_exceeded",
  "outcome_unknown",
  "transport_failed",
]);

/** The code of an item whose reference names an item this run did not apply: the apply never sent it. */
const DEPENDENCY_NOT_APPLIED = "dependency_not_applied";

const failed = ({ code, message }: ProtocolError): Outcome => {
  if (code === DEPENDENCY_NOT_APPLIED)
    return { code, outcome: "not-attempted", reason: message };
  return AMBIGUOUS_CODES.has(code)
    ? {
        code,
        outcome: "unknown",
        reason: `${code}: ${message} Apply again: the same command ID settles it.`,
      }
    : { code, outcome: "refused", reason: `${code}: ${message}` };
};

const refused = (reason: string): Read<never> =>
  Effect.fail({ code: "invalid_argument", message: reason, retryable: false });

/** A confirmed item, with the receipt the Node gave it. */
const done = (
  id: string,
  {
    delivery,
    receipt,
  }: {
    readonly delivery: "duplicate" | "new";
    readonly receipt: { readonly receiptId: string };
  },
): Outcome => ({
  delivery,
  id,
  outcome: "applied",
  receiptId: receipt.receiptId,
});

/** What an apply holds while it creates one item. */
type Run = {
  readonly accountable?: string;
  readonly commandId: string;
  /** The Connection the plan found to serve an agent's model. */
  readonly connectionId?: string;
  readonly context: ApplyContext;
  readonly file: MigrationFile;
  /** The Node's id for an item of the file: one the plan found, or one this apply made. */
  readonly ids: ReadonlyMap<string, string>;
};

const keyOf = (kind: ClassName, sourceId: string | undefined) =>
  `${kind}/${sourceId ?? ""}`;

/** The id of the item a reference names; an item this run did not apply leaves the referring item unsent. */
const idFor = (
  { ids }: Run,
  kind: ClassName,
  sourceId: string | undefined,
): Read<string> => {
  const id = ids.get(keyOf(kind, sourceId));
  return id === undefined
    ? Effect.fail({
        code: DEPENDENCY_NOT_APPLIED,
        message: `The ${kind} item ${sourceId ?? ""} it refers to was not applied; fix that item and apply again.`,
        retryable: false,
      })
    : Effect.succeed(id);
};

const project = (
  { commandId, context }: Run,
  { name, path }: Items<"projects">,
): Read<Outcome> =>
  path === undefined
    ? refused("A Project registers from a folder: give 'path'.")
    : Effect.map(
        ask(context.dependencies.registerProject?.({ commandId, name, path })),
        (value) => done(value.project.id, value),
      );

/** The Agent definition an item makes, with its accountable actor, home Session and the Connection of its model, as the protocol checks it. */
const specOf = (
  item: Items<"agents">,
  { accountable, connectionId }: Pick<Run, "accountable" | "connectionId">,
  homeSessionId?: string,
) =>
  agentSpecSchema.safeParse({
    accountableActorId: accountable,
    ...(connectionId === undefined ? {} : { connectionId }),
    ...(item.effort === undefined ? {} : { effort: item.effort }),
    ...(item.model === undefined ? {} : { model: item.model }),
    harness: item.executor,
    ...(homeSessionId === undefined ? {} : { homeSessionId }),
    instruction: item.instructions,
    name: item.name,
    placement: "local",
  });

/** The Node's id of an agent's home Session: the one named, or the session of this file the apply adopted. */
const homeOf = (
  run: Run,
  { session: home }: Pick<Items<"agents">, "session">,
): Read<string | undefined> =>
  home === undefined || "id" in home
    ? Effect.succeed(home?.id)
    : idFor(run, "sessions", home.sourceId);

/**
 * Sets the agent's goal on its home Session with `goal.set`, under a command
 * ID of its own, so an apply again settles an unknown outcome. A refusal
 * says the Agent exists already.
 */
const setGoal = (
  run: Run,
  { goal: text, sourceId }: Items<"agents">,
  sessionId: string | undefined,
): Read<void> =>
  text === undefined || sessionId === undefined
    ? Effect.void
    : ask(
        run.context.dependencies.setGoal?.({
          commandId: migrationCommandId(
            run.file.origin,
            "agents.goal",
            sourceId,
          ),
          sessionId,
          text,
        }),
      ).pipe(
        Effect.asVoid,
        Effect.mapError((error) => ({
          ...error,
          message: `The Agent was created and its goal was not set: ${error.message} Set it with 'maia goal set ${sessionId}'.`,
        })),
      );

const agent = (run: Run, item: Items<"agents">): Read<Outcome> =>
  Effect.gen(function* () {
    const homeSessionId = yield* homeOf(run, item);
    const spec = specOf(item, run, homeSessionId);
    if (!spec.success)
      return yield* refused(
        "The Node takes no Agent of this definition: check its executor, its effort (one its executor takes), its model, its name and instructions, and '--accountable'.",
      );
    const projectId = yield* idFor(run, "projects", item.project);
    const { commandId, context } = run;
    const change = { kind: "create", projectId, spec: spec.data } as const;
    const { inputDigest, proof } = yield* ask(
      context.dependencies.previewAgentChange?.({ change, commandId }),
    );
    const value = yield* ask(
      context.dependencies.confirmAgentChange?.({
        change,
        commandId,
        inputDigest,
        proof,
      }),
    );
    yield* setGoal(run, item, homeSessionId);
    return done(value.agent.id, value);
  });

/** The Node's create input of a routine, once its Project, Agent and target Session have records. */
const routineInput = (run: Run, item: Items<"routines">) =>
  Effect.gen(function* () {
    const projectId = yield* idFor(run, "projects", item.project);
    const agentId =
      item.agent === undefined
        ? undefined
        : yield* idFor(run, "agents", item.agent);
    const sessionId = yield* homeOf(run, item);
    const input = inputOf(item, run.commandId, {
      projectId,
      ...(agentId === undefined ? {} : { agentId }),
      ...(sessionId === undefined ? {} : { sessionId }),
    });
    return input.success
      ? input.data
      : yield* refused(
          "The routine does not fit a Node routine: check its name, executor and prompt.",
        );
  });

/**
 * A routine the Node holds paused, and the command that resumes it unless
 * the file keeps it paused: an apply that made it says so, and so does every
 * apply after it, while the routine waits.
 */
const pausedOf = (
  { context, file }: Pick<Run, "context" | "file">,
  sourceId: string,
  id: string,
): Pick<Outcome, "paused" | "resume"> => {
  const node = context.node ?? LOCAL_NODE;
  const maia = node === LOCAL_NODE ? "maia" : `maia --node ${node}`;
  const kept = file.routines?.find((item) => item.sourceId === sourceId);
  return {
    paused: true,
    ...(kept?.enabled === false
      ? {}
      : { resume: `${maia} routine resume ${id}` }),
  };
};

const routine = (run: Run, item: Items<"routines">): Read<Outcome> =>
  Effect.gen(function* () {
    const input = yield* routineInput(run, item);
    const { dependencies } = run.context;
    const { inputDigest, proof } = yield* ask(
      dependencies.previewRoutineCreate?.(input),
    );
    const value = yield* ask(
      dependencies.confirmRoutineCreate?.({ ...input, inputDigest, proof }),
    );
    const { id, state } = value.routine;
    return {
      ...done(id, value),
      ...(state === "paused" ? pausedOf(run, item.sourceId, id) : {}),
    };
  });

/** The ready main Workspace of a Project: an adoption runs in its checkout. */
const mainWorkspace = (run: Run, projectId: string): Read<string> =>
  Effect.flatMap(
    pages((afterCursor = "0") =>
      ask(
        run.context.dependencies.listWorkspaces?.({
          afterCursor,
          limit: 100,
          projectId,
        }),
      ),
    ),
    (workspaces) => {
      const main = workspaces.find(
        ({ kind, state }) => kind === "local-main" && state === "ready",
      );
      return main === undefined
        ? refused("The Project has no ready main Workspace to adopt into.")
        : Effect.succeed(main.id);
    },
  );

/** The adoption's preview input: the native session, in its Project's main Workspace. */
const adoptionInput = (run: Run, item: Items<"sessions">) =>
  Effect.gen(function* () {
    const { transcript } = item;
    if (!("executor" in transcript))
      return yield* refused("No importer reads a transcript file yet.");
    const projectId = yield* idFor(run, "projects", item.project);
    const input = sessionAdoptPreviewParametersSchema.safeParse({
      commandId: run.commandId,
      executor: transcript.executor,
      nativeId: transcript.nativeId,
      workspaceId: yield* mainWorkspace(run, projectId),
    });
    return input.success
      ? input.data
      : yield* refused("The Node adopts no native session of this executor.");
  });

const session = (run: Run, item: Items<"sessions">): Read<Outcome> =>
  Effect.gen(function* () {
    const input = yield* adoptionInput(run, item);
    const { dependencies } = run.context;
    const preview = yield* ask(dependencies.previewSessionAdopt?.(input));
    if ("alreadyAdopted" in preview)
      return {
        id: preview.alreadyAdopted.sessionId,
        matchedBy: "native-id",
        outcome: "exists",
      } satisfies Outcome;
    const { inputDigest, previewId } = preview;
    const value = yield* ask(
      dependencies.confirmSessionAdopt?.({ inputDigest, previewId }),
    );
    return done(value.session.id, value);
  });

const host = (run: Run, { name, reach }: Items<"hosts">): Read<Outcome> =>
  Effect.gen(function* () {
    const input = remoteNodeRegisterPreviewParametersSchema.safeParse({
      commandId: run.commandId,
      host: reach.address,
      name,
    });
    if (!input.success)
      return yield* refused(
        "The host does not fit a remote Node: check its name and address.",
      );
    const { dependencies } = run.context;
    const { inputDigest, planDigest, proof } = yield* ask(
      dependencies.previewRemoteNodeRegister?.(input.data),
    );
    const value = yield* ask(
      dependencies.confirmRemoteNodeRegister?.({
        ...input.data,
        inputDigest,
        planDigest,
        proof,
      }),
    );
    return done(value.node.name, value);
  });

/** The file's item a plan item names. */
const itemOf = <TItem extends { readonly sourceId: string }>(
  items: readonly TItem[] | undefined,
  sourceId: string,
): Read<TItem> => {
  const item = items?.find((candidate) => candidate.sourceId === sourceId);
  return item === undefined
    ? refused("The file holds no item of this source id.")
    : Effect.succeed(item);
};

type Applier = (run: Run, sourceId: string) => Read<Outcome>;

/** Each importable class and how an apply creates one of its items; memory and skills have no operation yet. */
const APPLIERS: Partial<Record<ClassName, Applier>> = {
  agents: (run, sourceId) =>
    Effect.flatMap(itemOf(run.file.agents, sourceId), (item) =>
      agent(run, item),
    ),
  hosts: (run, sourceId) =>
    Effect.flatMap(itemOf(run.file.hosts, sourceId), (item) => host(run, item)),
  projects: (run, sourceId) =>
    Effect.flatMap(itemOf(run.file.projects, sourceId), (item) =>
      project(run, item),
    ),
  routines: (run, sourceId) =>
    Effect.flatMap(itemOf(run.file.routines, sourceId), (item) =>
      routine(run, item),
    ),
  sessions: (run, sourceId) =>
    Effect.flatMap(itemOf(run.file.sessions, sourceId), (item) =>
      session(run, item),
    ),
};

/** What the plan already settles for an item: one it found, one it skips, or one the Node's checks refuse. */
const carried = (item: PlanItem): Outcome => {
  const commandId =
    item.commandId === undefined ? {} : { commandId: item.commandId };
  if (item.action === "refuse")
    return {
      ...commandId,
      code: item.code,
      outcome: "refused",
      reason: `${item.code}: ${item.reason} Fix: ${item.fix}`,
    };
  if (item.action === "exists")
    return {
      ...commandId,
      ...(item.drift === true ? { drift: true } : {}),
      id: item.id,
      matchedBy: item.matchedBy,
      outcome: "exists",
    };
  return item.action === "skip"
    ? { ...commandId, outcome: "skipped", reason: item.reason }
    : { ...commandId, outcome: "pending" };
};

type Planned = readonly [ClassName, PlanItem];

const plannedOf = (plan: MigrationPlan): readonly Planned[] =>
  PLAN_CLASSES.flatMap((kind) =>
    plan.classes[kind].items.map((item): Planned => [kind, item]),
  );

/** The result of an apply, or of a `--dry-run`, over its items. */
const resultOf = (
  plan: MigrationPlan,
  items: readonly AppliedItem[],
): MigrationApply => ({
  applied: items.filter(({ outcome }) => outcome === "applied").length,
  digest: plan.digest,
  items,
  node: plan.node,
});

/** What a `--dry-run` reports: the plan, with each item to create `pending`. */
export const pendingOf = (plan: MigrationPlan): MigrationApply =>
  resultOf(
    plan,
    plannedOf(plan).map(([kind, item]) => ({
      ...(item.clamped === undefined ? {} : { clamped: item.clamped }),
      class: kind,
      sourceId: item.sourceId,
      ...carried(item),
    })),
  );

type Progress = {
  readonly ids: ReadonlyMap<string, string>;
  readonly items: readonly AppliedItem[];
};

/** Progress after one more item: its outcome, with the plan's clamp, and the record it names for later items. */
const advance = (
  progress: Progress,
  [kind, { clamped, sourceId }]: Planned,
  outcome: Outcome,
): Progress => ({
  ids:
    outcome.id === undefined
      ? progress.ids
      : new Map([...progress.ids, [keyOf(kind, sourceId), outcome.id]]),
  items: [
    ...progress.items,
    {
      ...(clamped === undefined ? {} : { clamped }),
      class: kind,
      sourceId,
      ...outcome,
    },
  ],
});

/** One item of the plan: carried as the plan settles it, or created through its class's operations. */
const stepOf =
  (base: Omit<Run, "commandId" | "connectionId" | "ids">) =>
  (progress: Progress, planned: Planned): Read<Progress> => {
    const [kind, item] = planned;
    const apply = APPLIERS[kind];
    if (item.action === "exists" && item.paused === true)
      return Effect.succeed(
        advance(progress, planned, {
          ...carried(item),
          ...pausedOf(base, item.sourceId, item.id),
        }),
      );
    if (item.action !== "create" || item.commandId === undefined)
      return Effect.succeed(advance(progress, planned, carried(item)));
    const { commandId, connectionId, sourceId } = item;
    if (apply === undefined)
      return Effect.succeed(
        advance(progress, planned, { commandId, outcome: "not-attempted" }),
      );
    const route = connectionId === undefined ? {} : { connectionId };
    return apply(
      { ...base, commandId, ids: progress.ids, ...route },
      sourceId,
    ).pipe(
      Effect.catch((error: ProtocolError) => Effect.succeed(failed(error))),
      Effect.map((outcome) =>
        advance(progress, planned, { commandId, ...outcome }),
      ),
    );
  };

/**
 * Applies a plan: each item to create, in the plan's class order, through
 * its class's own preview and confirmation, with the item's command ID, so
 * the Node keeps one receipt per item and a second apply finds that receipt.
 * An item the Node refuses stops no other item: the apply goes on with every
 * item that does not refer to it, and an item that does is `not-attempted`.
 * An apply again finds what the first one made and asks again for the
 * items it has still to create.
 */
export const applyPlan = (
  plan: MigrationPlan,
  base: Omit<Run, "commandId" | "connectionId" | "ids">,
): Read<MigrationApply> => {
  const steps = plannedOf(plan);
  const ids = new Map(
    steps.flatMap(([kind, item]) =>
      item.action === "exists"
        ? [[keyOf(kind, item.sourceId), item.id] as const]
        : [],
    ),
  );
  return Effect.map(
    Effect.reduce(steps, (): Progress => ({ ids, items: [] }), stepOf(base)),
    ({ items }) => resultOf(plan, items),
  );
};
