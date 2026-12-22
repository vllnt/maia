import {
  ADOPTION_REFUSED_ERROR_CODE,
  MAX_AGENT_PAGE_SIZE,
  MAX_DISCOVERY_PAGE_SIZE,
  MAX_DISCOVERY_WINDOW_DAYS,
  MIN_ROUTINE_INTERVAL_MINUTES,
  remoteNodeRegisterPreviewParametersSchema,
  type Routine,
  routineCreatePreviewParametersSchema,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { SOURCES } from "../../import/batch/index.js";
import { classify, listLive, readyOf } from "../../routine/portable/index.js";
import type { MigrationFile } from "../format/index.js";

import {
  ask,
  type Clamp,
  CREATE,
  type Decision,
  held,
  idOf,
  listedIn,
  named,
  pages,
  type PlanItem,
  planned,
  type PlanScope,
  type Read,
  skip,
  unmatched,
} from "./item.js";

type ClassName = "agents" | "hosts" | "projects" | "routines" | "sessions";
type Items<TName extends ClassName> = NonNullable<MigrationFile[TName]>;
type Item<TName extends ClassName> = Items<TName>[number];
type Plans = Read<readonly PlanItem[]>;

/** True when the plan skips the item a reference names. */
const skips = (
  items: readonly PlanItem[],
  reference: string | undefined,
): boolean => named(items, reference)?.action === "skip";

/**
 * A Node keys a Project by its folder, and no read gives that folder: a
 * Project of the same name may be this repository or another one, so the
 * plan skips the item instead of binding anything to it.
 */
const projectDecision =
  (live: readonly { readonly name: string }[]) =>
  ({ name, path }: Item<"projects">): Decision => {
    if (path === undefined)
      return skip(
        "A Project registers from a folder on the Node's machine: give 'path'.",
      );
    return live.some((item) => item.name === name)
      ? unmatched(
          "A Project of this name exists; the plan cannot tell whether it is the same repository.",
        )
      : CREATE;
  };

/**
 * Projects: the receipt of an earlier apply is the one match, while the Node
 * lists its Project; that Project holds the item while it keeps the name.
 */
export const planProjects = (
  context: PlanScope,
  projects: Items<"projects">,
): Plans =>
  Effect.flatMap(
    projects.length === 0
      ? Effect.succeed([])
      : pages((afterCursor = "0") =>
          ask(context.dependencies.listProjects?.({ afterCursor, limit: 100 })),
        ),
    (live) =>
      Effect.map(
        planned(
          context,
          [
            "projects",
            projects,
            undefined,
            ({ name }, id) =>
              live.some((item) => item.id === id && item.name === name),
          ],
          projectDecision(live),
        ),
        (items) => items.map(listedIn(live.map(({ id }) => id))),
      ),
  );

/** What the Node holds in each Project the references resolve to, read once per Project. */
const perProject = <TLive>(
  references: readonly (string | undefined)[],
  projects: readonly PlanItem[],
  read: (projectId: string) => Read<readonly TLive[]>,
): Read<ReadonlyMap<string, readonly TLive[]>> =>
  Effect.map(
    Effect.forEach(
      [
        ...new Set(
          references.flatMap(
            (reference) => idOf(named(projects, reference)) ?? [],
          ),
        ),
      ],
      (projectId) =>
        Effect.map(read(projectId), (live) => [projectId, live] as const),
    ),
    (entries) => new Map(entries),
  );

/** The ids of every record the reads returned, in any Project. */
const idsOf = (
  lives: ReadonlyMap<string, readonly { readonly id: string }[]>,
): readonly string[] =>
  [...lives.values()].flatMap((live) => live.map(({ id }) => id));

type LiveAgent = {
  readonly id: string;
  readonly spec: {
    readonly effort?: string;
    readonly harness: string;
    readonly homeSessionId?: string;
    readonly instruction: string;
    readonly model?: string;
    readonly name: string;
  };
  readonly state: string;
};

type Persona = Omit<Item<"agents">, "memory">;

const active = ({ state }: LiveAgent): boolean => state === "active";

/** Every Agent of a Project, page by page. */
const agentsOf =
  (context: PlanScope) =>
  (projectId: string): Read<readonly LiveAgent[]> =>
    pages((afterCursor) =>
      ask(
        context.dependencies.listAgents?.({
          ...(afterCursor === undefined ? {} : { afterCursor }),
          limit: MAX_AGENT_PAGE_SIZE,
          projectId,
        }),
      ),
    );

/** The ids of the active Agents the reads returned, in any Project. */
const activeIn = (
  lives: ReadonlyMap<string, readonly LiveAgent[]>,
): readonly string[] =>
  idsOf(
    new Map(
      [...lives].map(([project, live]) => [project, live.filter(active)]),
    ),
  );

/** The session plan item an agent's home names, when it names one of the file. */
const homeItem = (
  { session: home }: Persona,
  sessions: readonly PlanItem[],
): PlanItem | undefined =>
  home !== undefined && "sourceId" in home
    ? named(sessions, home.sourceId)
    : undefined;

/** The Node's id of an agent's home Session; undefined with no home, or one still to adopt. */
const homeIdOf = (
  persona: Persona,
  sessions: readonly PlanItem[],
): string | undefined => {
  const { session: home } = persona;
  if (home === undefined) return undefined;
  return "id" in home ? home.id : idOf(homeItem(persona, sessions));
};

/** What each home Session the plan read holds: its goal text, when it has one. A Session the Node does not hold has no entry. */
type Goals = ReadonlyMap<string, { readonly text?: string }>;

/** The home Sessions whose goal the plan compares: those of agents with a goal. */
const goalHomes = (
  personas: readonly Persona[],
  sessions: readonly PlanItem[],
): readonly string[] => [
  ...new Set(
    personas.flatMap((persona) =>
      persona.goal === undefined ? [] : (homeIdOf(persona, sessions) ?? []),
    ),
  ),
];

/** One Session's goal as an entry of `Goals`; none when the Node holds no such Session. */
const goalEntry =
  (context: PlanScope) =>
  (
    sessionId: string,
  ): Read<readonly (readonly [string, { readonly text?: string }])[]> =>
    ask(context.dependencies.showGoal?.({ sessionId })).pipe(
      Effect.map(({ goal }) => [
        [sessionId, goal === null ? {} : { text: goal.text }] as const,
      ]),
      Effect.catch((error) =>
        error.code === "resource_not_found"
          ? Effect.succeed([])
          : Effect.fail(error),
      ),
    );

/** The goal of each home Session an agent with a goal names, read once per Session. */
const goalsOf = (
  context: PlanScope,
  personas: readonly Persona[],
  sessions: readonly PlanItem[],
): Read<Goals> =>
  Effect.map(
    Effect.forEach(goalHomes(personas, sessions), goalEntry(context)),
    (entries) => new Map(entries.flat()),
  );

type AgentPlans = Readonly<
  Record<"projects" | "sessions", readonly PlanItem[]>
>;

/** Whether a live Agent is the persona: its definition, effort, model, home Session and that Session's goal. */
const sameAgent =
  (persona: Persona, homeId: string | undefined, goals: Goals) =>
  ({ spec }: LiveAgent): boolean =>
    spec.instruction === persona.instructions &&
    spec.harness === persona.executor &&
    spec.effort === persona.effort &&
    spec.model === persona.model &&
    spec.homeSessionId === homeId &&
    (persona.goal === undefined ||
      (homeId !== undefined && goals.get(homeId)?.text === persona.goal));

/** Why an agent cannot import as written, before the plan looks for its Agent. */
const unplaced = (
  persona: Persona,
  homeId: string | undefined,
  goals: Goals,
): Decision | undefined => {
  if (persona.project === undefined)
    return skip("An Agent lives in a Project: give 'project'.");
  if (persona.executor === undefined)
    return skip("An Agent names its executor: give 'executor'.");
  return persona.goal !== undefined &&
    homeId !== undefined &&
    !goals.has(homeId)
    ? skip("The Node holds no Session of the id the agent names.")
    : undefined;
};

const agentDecision =
  (
    { projects, sessions }: AgentPlans,
    lives: ReadonlyMap<string, readonly LiveAgent[]>,
    goals: Goals,
  ) =>
  (persona: Persona): Decision => {
    const homeId = homeIdOf(persona, sessions);
    const early = unplaced(persona, homeId, goals);
    if (early !== undefined) return early;
    const home = idOf(named(projects, persona.project));
    const same = (lives.get(home ?? "") ?? []).filter(
      ({ spec }) => spec.name === persona.name,
    );
    const match = same.find(
      (live) => active(live) && sameAgent(persona, homeId, goals)(live),
    );
    if (match !== undefined) return held(match.id, "name");
    return same.length === 0
      ? CREATE
      : unmatched(
          "An Agent of this name is disabled, or holds another instruction, executor, effort, model, home Session or goal.",
        );
  };

/** An agent waits on its project and on a home Session of the file: the plan skips it when it skips either. */
const blockedBy =
  ({ projects, sessions }: AgentPlans) =>
  (persona: Persona): boolean =>
    skips(projects, persona.project) ||
    homeItem(persona, sessions)?.action === "skip";

/**
 * Agents, without their memory: an active Agent of the same name,
 * instruction, executor, effort, model and home Session in the Project, whose home
 * Session holds the agent's goal, is the same Agent. A receipt counts while
 * its Agent is active in a Project the plan read; a change of any of them is
 * drift.
 */
export const planAgents = (
  context: PlanScope,
  agents: Items<"agents">,
  plans: AgentPlans,
): Plans => {
  const personas = agents.map(({ memory: _memory, ...persona }) => persona);
  return Effect.flatMap(
    Effect.all([
      perProject(
        personas.map(({ project }) => project),
        plans.projects,
        agentsOf(context),
      ),
      goalsOf(context, personas, plans.sessions),
    ]),
    ([lives, goals]) =>
      Effect.map(
        planned(
          context,
          ["agents", personas, blockedBy(plans)],
          agentDecision(plans, lives, goals),
        ),
        (items) => items.map(listedIn(activeIn(lives))),
      ),
  );
};

type Planned = Readonly<
  Record<"agents" | "projects" | "sessions", readonly PlanItem[]>
>;

/** The Project that holds a routine, its live routines, the Agent that runs it and the Session it targets, when it names them. */
type Home = {
  readonly agentId?: string;
  readonly live: readonly Routine[];
  readonly projectId: string;
  readonly sessionId?: string;
};

/** The Node's id of the Session a routine targets: undefined with no target, or one still to adopt. */
const targetIdOf = (
  { session: target }: Item<"routines">,
  sessions: readonly PlanItem[],
): string | undefined => {
  if (target === undefined) return undefined;
  return "id" in target ? target.id : idOf(named(sessions, target.sourceId));
};

/** Where a routine goes on the Node, once its Project, Agent and target Session have records. */
export const placeOf = (
  routine: Item<"routines">,
  { agents, projects, sessions }: Planned,
): Omit<Home, "live"> | undefined => {
  const projectId = idOf(named(projects, routine.project));
  const agentId = idOf(named(agents, routine.agent));
  const sessionId = targetIdOf(routine, sessions);
  const placed =
    projectId !== undefined &&
    (routine.agent === undefined || agentId !== undefined) &&
    (routine.session === undefined || sessionId !== undefined);
  return placed ? { projectId, ...defined({ agentId, sessionId }) } : undefined;
};

/**
 * Where a routine stands: a decision already, or its place on the Node. A
 * Project still to create holds no routine, so its routine has no match. With
 * an Agent still to create, a live routine of the same name is another
 * routine.
 */
const homeOf = (
  routine: Item<"routines">,
  plans: Planned,
  lives: ReadonlyMap<string, readonly Routine[]>,
): Decision | Home => {
  const { agent, executor, name, project, session } = routine;
  if (agent === undefined && executor === undefined && session === undefined)
    return skip(
      "A routine names who runs it: give 'agent', 'executor' or 'session'.",
    );
  const projectId = idOf(named(plans.projects, project));
  if (projectId === undefined) return CREATE;
  const live = lives.get(projectId) ?? [];
  const place = placeOf(routine, plans);
  if (place !== undefined) return { ...place, live };
  const pending =
    agent !== undefined && idOf(named(plans.agents, agent)) === undefined
      ? "Agent"
      : "Session";
  return live.some((item) => item.name === name)
    ? unmatched(
        `A live routine has this name, and its ${pending} is still to create.`,
      )
    : CREATE;
};

/** The fields that hold a value; an absent one names nothing. */
const defined = <T extends Record<string, string | undefined>>(value: T) =>
  Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as { readonly [K in keyof T]?: string };

/** The `sourceId` of the file's session a routine targets, when it names one. */
const targetSourceOf = ({ session: target }: Item<"routines">) =>
  target !== undefined && "sourceId" in target ? target.sourceId : undefined;

/** How an import changes a routine's schedule: an interval shorter than the Node takes rises to the shortest it takes. */
export const clampOf = ({
  schedule,
}: Pick<Item<"routines">, "schedule">): Clamp | undefined =>
  "everyMinutes" in schedule &&
  schedule.everyMinutes < MIN_ROUTINE_INTERVAL_MINUTES
    ? {
        everyMinutes: {
          from: schedule.everyMinutes,
          to: MIN_ROUTINE_INTERVAL_MINUTES,
        },
      }
    : undefined;

/** The schedule an import sends: the file's, with an interval shorter than the Node takes clamped to the shortest it takes. */
export const scheduleOf = (
  routine: Pick<Item<"routines">, "schedule">,
): Item<"routines">["schedule"] => {
  const clamp = clampOf(routine);
  return clamp === undefined
    ? routine.schedule
    : { ...routine.schedule, everyMinutes: clamp.everyMinutes.to };
};

/**
 * The routine as the Node's create input, the shape `routine import` maps a
 * file onto, with its schedule as `scheduleOf` clamps it. An import creates
 * every routine paused, so none fires before a person resumes it.
 */
export const inputOf = (
  routine: Item<"routines">,
  commandId: string,
  { agentId, projectId, sessionId }: Omit<Home, "live">,
) =>
  routineCreatePreviewParametersSchema.safeParse({
    commandId,
    name: routine.name,
    paused: true,
    schedule: scheduleOf(routine),
    template: {
      ...(agentId === undefined && sessionId === undefined
        ? { executor: routine.executor }
        : {}),
      ...defined({ agentId, sessionId }),
      ...(sessionId === undefined ? {} : { mode: "continue" }),
      projectId,
      prompt: routine.prompt,
    },
  });

/** A fitting routine against the live routines of its Project, as `routine import` classifies a file. */
const liveDecision = (
  draft: Parameters<typeof classify>[0],
  live: readonly Routine[],
): Decision => {
  const { entry } = classify(draft, live);
  if (entry.action === "create") return CREATE;
  return entry.action === "unchanged" && entry.routineId !== undefined
    ? held(entry.routineId, "name")
    : unmatched(entry.error?.message ?? "A live routine has this name.");
};

const routineDecision =
  (
    context: PlanScope,
    plans: Planned,
    lives: ReadonlyMap<string, readonly Routine[]>,
  ) =>
  (routine: Item<"routines">, commandId: string): Decision => {
    const home = homeOf(routine, plans, lives);
    if ("action" in home) return home;
    const input = inputOf(routine, commandId, home);
    return input.success
      ? liveDecision(
          readyOf(context, { input: input.data, name: routine.name }),
          home.live,
        )
      : skip(
          "The routine does not fit a Node routine: check its name, executor and prompt.",
        );
  };

/** A routine the Node holds paused, marked so: an import creates each routine paused. */
const pausedIn = (lives: ReadonlyMap<string, readonly Routine[]>) => {
  const paused = new Set(
    [...lives.values()]
      .flat()
      .flatMap(({ id, state }) => (state === "paused" ? [id] : [])),
  );
  return (item: PlanItem): PlanItem =>
    item.action === "exists" && paused.has(item.id)
      ? { ...item, paused: true }
      : item;
};

/** A routine whose interval the import clamps, marked with the clamp, whatever the plan decides for it. */
const clampedIn =
  (routines: Items<"routines">) =>
  (item: PlanItem): PlanItem => {
    const routine = routines.find(({ sourceId }) => sourceId === item.sourceId);
    const clamped = routine === undefined ? undefined : clampOf(routine);
    return clamped === undefined ? item : { ...item, clamped };
  };

/** A planned routine as it stands on the Node: listed, paused and clamped. */
const standingIn = (
  lives: ReadonlyMap<string, readonly Routine[]>,
  routines: Items<"routines">,
) => {
  const [listed, paused, clamped] = [
    listedIn(idsOf(lives)),
    pausedIn(lives),
    clampedIn(routines),
  ];
  return (item: PlanItem): PlanItem => clamped(paused(listed(item)));
};

/**
 * Routines, by the classification `routine import` uses: a live routine of
 * the same name and definition is the same routine. A receipt counts while
 * its routine is live in a Project the plan read.
 */
export const planRoutines = (
  context: PlanScope,
  routines: Items<"routines">,
  plans: Planned,
): Plans =>
  Effect.flatMap(
    perProject(
      routines.map(({ project }) => project),
      plans.projects,
      (projectId) => ask(listLive(context, projectId)),
    ),
    (lives) =>
      Effect.map(
        planned(
          context,
          [
            "routines",
            routines,
            (item) =>
              skips(plans.projects, item.project) ||
              skips(plans.agents, item.agent) ||
              skips(plans.sessions, targetSourceOf(item)),
          ],
          routineDecision(context, plans, lives),
        ),
        (items) => items.map(standingIn(lives, routines)),
      ),
  );

type Native = {
  readonly adoptedSessionId?: string;
  readonly executor: string;
  readonly liveness: string;
  readonly livenessEvidence: string;
  readonly nativeId: string;
};

/** The native sessions the Node listed; not `complete` when a source failed or left sessions out. */
type Listing = {
  readonly complete: boolean;
  readonly listed: readonly Native[];
};

const INCOMPLETE = unmatched(
  "The Node did not list every native session, so the plan cannot place this one: plan again.",
);

/** A native session still running elsewhere, which an adoption refuses. */
const running = ({ livenessEvidence }: Native): Decision => ({
  action: "refuse",
  code: ADOPTION_REFUSED_ERROR_CODE,
  fix: "End it in the app that runs it, then plan again.",
  reason: `The session is running (${livenessEvidence}).`,
});

/** A native session against the Node's own listing: adopted, running, there to adopt, or not there. */
const nativeDecision = (
  pointer: Pick<Native, "executor" | "nativeId">,
  { complete, listed }: Listing,
): Decision => {
  const match = listed.find(
    ({ executor, nativeId }) =>
      executor === pointer.executor && nativeId === pointer.nativeId,
  );
  if (match?.adoptedSessionId !== undefined)
    return held(match.adoptedSessionId, "native-id");
  if (match?.liveness === "live") return running(match);
  if (match !== undefined) return CREATE;
  return complete
    ? unmatched(
        `The Node does not list this native session among those of the last ${String(MAX_DISCOVERY_WINDOW_DAYS)} days.`,
      )
    : INCOMPLETE;
};

const sessionDecision =
  (listing: Listing) =>
  ({ project, transcript }: Item<"sessions">): Decision => {
    if ("location" in transcript)
      return skip("No importer reads a transcript file yet.");
    return project === undefined
      ? skip("An adoption runs in the Workspace of a Project: give 'project'.")
      : nativeDecision(transcript, listing);
  };

/** Every native session the Node lists, adopted or not, page by page, and whether each page was complete. */
const natives = (context: PlanScope): Read<Listing> =>
  Effect.map(
    pages((cursor) =>
      Effect.map(
        ask(
          context.dependencies.listDiscoveredSessions?.({
            ...(cursor === undefined ? {} : { cursor }),
            limit: MAX_DISCOVERY_PAGE_SIZE,
            sinceDays: MAX_DISCOVERY_WINDOW_DAYS,
            sources: SOURCES,
          }),
        ),
        ({ nextCursor, ...page }) => ({
          items: [page],
          ...(nextCursor === undefined ? {} : { nextCursor }),
        }),
      ),
    ),
    (listed) => ({
      complete: listed.every(
        ({ sourceErrors, truncatedSources = [] }) =>
          sourceErrors.length === 0 && truncatedSources.length === 0,
      ),
      listed: listed.flatMap(({ items }) => items),
    }),
  );

/** The Maia Sessions that hold a native session of the listing. */
const adoptedIn = ({ listed }: Listing): readonly string[] =>
  listed.flatMap(({ adoptedSessionId }) => adoptedSessionId ?? []);

/**
 * Session pointers: a native session a Maia Session adopted is the same
 * session, one the Node lists is there to adopt, and one it does not list is
 * skipped. A receipt counts while the listing shows its Session.
 */
export const planSessions = (
  context: PlanScope,
  sessions: Items<"sessions">,
  projects: readonly PlanItem[],
): Plans =>
  Effect.flatMap(
    sessions.some(({ transcript }) => "executor" in transcript)
      ? natives(context)
      : Effect.succeed({ complete: true, listed: [] }),
    (listing) =>
      Effect.map(
        planned(
          context,
          ["sessions", sessions, ({ project }) => skips(projects, project)],
          sessionDecision(listing),
        ),
        (items) =>
          items.map(
            listedIn(
              adoptedIn(listing),
              listing.complete ? undefined : INCOMPLETE,
            ),
          ),
      ),
  );

type Registered = {
  readonly host: string;
  readonly name: string;
  readonly state: string;
};

/** A registry record stays while a host installs, fails or goes: `ready` alone is a host the Node reaches. */
const ready = ({ state }: Registered): boolean => state === "ready";

const NOT_READY = unmatched(
  "The registry holds a remote Node of this name that is not ready.",
);

const hostDecision =
  (local: boolean, nodes: readonly Registered[]) =>
  ({ name, reach }: Item<"hosts">, commandId: string): Decision => {
    if (!local)
      return skip(
        "A host registers on this machine's Node: plan it without '--node'.",
      );
    if (reach.transport !== "ssh")
      return skip("A Node reaches another machine over ssh.");
    const host = reach.address;
    const input = { commandId, host, name };
    if (!remoteNodeRegisterPreviewParametersSchema.safeParse(input).success)
      return skip(
        "The host does not fit a remote Node: check its name and address.",
      );
    const match = nodes.find((node) => node.name === name);
    if (match === undefined) return CREATE;
    if (!ready(match)) return NOT_READY;
    return match.host === host
      ? held(name, "name")
      : unmatched(
          "A remote Node of this name is registered at another address.",
        );
  };

/**
 * Hosts: a ready remote Node of the same name and address in this machine's
 * registry is the same host. A receipt counts while the registry lists its
 * name as ready.
 */
export const planHosts = (context: PlanScope, hosts: Items<"hosts">): Plans => {
  const local = context.node === undefined;
  const registered: Read<readonly Registered[]> =
    local && hosts.length > 0
      ? Effect.map(
          ask(context.dependencies.listRemoteNodes?.({})),
          ({ nodes }) => nodes,
        )
      : Effect.succeed([]);
  return Effect.flatMap(registered, (nodes) =>
    Effect.map(
      planned(context, ["hosts", hosts], hostDecision(local, nodes)),
      (items) =>
        items.map(listedIn(nodes.filter(ready).map(({ name }) => name))),
    ),
  );
};
