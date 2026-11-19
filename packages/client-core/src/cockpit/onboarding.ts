import {
  ADOPTION_REFUSED_ERROR_CODE,
  type Connection,
  type DiscoveredSession,
  type DiscoveryGroup,
  type DiscoverySessionsListResult,
  EXECUTOR_IDS,
  type SessionAdoptConfirmResult,
  type SessionAdoptPreviewResult,
} from "@maiaos/sdk";
import {
  Clock,
  Effect,
  Option,
  Semaphore,
  type Stream,
  SubscriptionRef,
} from "effect";

import { nextCompactId } from "../id-generator/index.js";

import {
  type CockpitClient,
  CockpitError,
  confirmMutation,
  mutate,
  read,
} from "./client.js";
import {
  type ExecutorKind,
  executorLabel,
  listExecutionWorkspaces,
} from "./creation.js";
import type { PortfolioIndex } from "./portfolio-index.js";

/**
 * Whether a vendor has a usable account, from the Node's own records:
 * `signed-in` when an enabled Connection has a usage read without a
 * sign-in problem, `signed-out` when every Connection reports one,
 * `unchecked` before the Node reads usage and `none` without a Connection.
 */
export type VendorSignIn = "none" | "signed-in" | "signed-out" | "unchecked";

export type VendorAccount = {
  readonly connections: readonly Connection[];
  readonly executor: ExecutorKind;
  /** Adoption runs on the vendor's system-default Connection. */
  readonly hasSystemDefault: boolean;
  readonly label: string;
  /** Signing in needs a terminal; Maia never takes a credential in its UI. */
  readonly loginCommand: string;
  readonly signIn: VendorSignIn;
  readonly systemDefaultCommand: string;
};

/**
 * PLACEHOLDER seam for one-click "use the signed-in CLIs": the Node's
 * `connection.detect` and `connection.system.preview/confirm` are a pending
 * slice. Until this Node offers them, onboarding shows the command that
 * creates a system-default Connection, which uses the signed-in vendor CLI
 * unchanged, and `maia login` as the fallback.
 */
export type CliDetection = { readonly status: "not-on-this-node" };

const VENDORS = [
  { executor: EXECUTOR_IDS.claudeCode, short: "claude" },
  { executor: EXECUTOR_IDS.codex, short: "codex" },
] as const;

const signInOf = (connections: readonly Connection[]): VendorSignIn => {
  if (connections.length === 0) return "none";
  if (
    connections.some(
      (connection) =>
        connection.state === "enabled" &&
        connection.usage !== undefined &&
        connection.usage.unavailable === undefined,
    )
  )
    return "signed-in";
  return connections.every(
    (connection) => connection.usage?.unavailable?.reason === "signed_out",
  )
    ? "signed-out"
    : "unchecked";
};

/** One row per vendor, whatever Connections the Node holds. */
export const projectAccounts = (
  connections: readonly Connection[],
): readonly VendorAccount[] =>
  VENDORS.map(({ executor, short }) => {
    const own = connections.filter(
      (connection) => connection.executor === executor,
    );
    return {
      connections: own,
      executor,
      hasSystemDefault: own.some(
        (connection) =>
          connection.configRoot.kind === "system-default" &&
          connection.state === "enabled",
      ),
      label: executorLabel(executor),
      loginCommand: `maia login ${short}`,
      signIn: signInOf(own),
      systemDefaultCommand: `maia connection create --name ${short} --executor ${executor} --root system-default`,
    };
  });

/**
 * What a person can do with one discovered session: adopt it (`ready`),
 * adopt it after attesting that it ended elsewhere (`attest`, Codex keeps no
 * liveness evidence), nothing while it runs elsewhere (`live`), nothing
 * until its repository is a Project (`no-project`), or nothing because Maia
 * already adopted it (`adopted`).
 */
export type Adoptability =
  "adopted" | "attest" | "live" | "no-project" | "ready";

export type DiscoveredRow = {
  readonly adoptability: Adoptability;
  readonly adoptedSessionId?: string;
  readonly executor: ExecutorKind;
  /** `<executor>:<native ID>`, unique within one scan. */
  readonly key: string;
  readonly lastActivityAt: string;
  readonly liveness: DiscoveredSession["liveness"];
  readonly nativeId: string;
  readonly orphaned: boolean;
  /** Present when the scan asked for content fields. */
  readonly title?: string;
};

/** A repository (or a directory outside Git) the scan proposes as a Project. */
export type ProposedProject = {
  readonly branch?: string;
  readonly counts: {
    readonly ended: number;
    readonly live: number;
    readonly orphaned: number;
    readonly unknown: number;
  };
  readonly key: string;
  readonly kind: DiscoveryGroup["kind"];
  readonly name: string;
  readonly path?: string;
  readonly registeredProjectId?: string;
  /** Sessions the Node counted, which may exceed the listed ones. */
  readonly sessionCount: number;
  readonly sessions: readonly DiscoveredRow[];
};

export type DiscoveryView = {
  readonly includesContent: boolean;
  /** The Node has more sessions or groups than this page lists. */
  readonly more: boolean;
  readonly projects: readonly ProposedProject[];
  readonly sourceErrors: DiscoverySessionsListResult["sourceErrors"];
  readonly summary: DiscoverySessionsListResult["summary"];
};

const groupKey = (group: DiscoveryGroup): string =>
  group.repository === undefined
    ? `${group.kind}:${group.cwd ?? ""}`
    : `repository:${group.repository.gitCommonDirectory}`;

/** The Node groups sessions by these same keys. */
const itemKey = (item: DiscoveredSession): string => {
  if (item.repository !== undefined)
    return `repository:${item.repository.gitCommonDirectory}`;
  return `${item.orphaned ? "orphaned" : "directory"}:${item.cwd}`;
};

const baseName = (path: string): string =>
  path.split("/").findLast((part) => part !== "") ?? path;

const adoptability = (
  item: DiscoveredSession,
  registered: boolean,
): Adoptability => {
  if (item.adoptedSessionId !== undefined) return "adopted";
  if (item.liveness === "live") return "live";
  if (!registered) return "no-project";
  return item.liveness === "unknown" ? "attest" : "ready";
};

const row = (item: DiscoveredSession, registered: boolean): DiscoveredRow => ({
  adoptability: adoptability(item, registered),
  ...(item.adoptedSessionId === undefined
    ? {}
    : { adoptedSessionId: item.adoptedSessionId }),
  executor: item.executor,
  key: `${item.executor}:${item.nativeId}`,
  lastActivityAt: item.lastActivityAt,
  liveness: item.liveness,
  nativeId: item.nativeId,
  orphaned: item.orphaned,
  ...(item.content?.title === undefined ? {} : { title: item.content.title }),
});

const proposed = (
  group: DiscoveryGroup,
  items: readonly DiscoveredSession[],
): ProposedProject => {
  const registered = group.registeredProjectId !== undefined;
  const sessions = items.map((item) => row(item, registered));
  const path = group.repository?.rootPath ?? group.cwd;
  return {
    ...(group.repository?.branch === undefined
      ? {}
      : { branch: group.repository.branch }),
    counts: {
      ended: items.filter((item) => item.liveness === "ended").length,
      live: items.filter((item) => item.liveness === "live").length,
      orphaned: items.filter((item) => item.orphaned).length,
      unknown: items.filter((item) => item.liveness === "unknown").length,
    },
    key: groupKey(group),
    kind: group.kind,
    name: path === undefined ? "Unknown directory" : baseName(path),
    ...(path === undefined ? {} : { path }),
    ...(group.registeredProjectId === undefined
      ? {}
      : { registeredProjectId: group.registeredProjectId }),
    sessionCount: group.sessionCount,
    sessions,
  };
};

/** Groups the listed sessions under the Node's repository groups. */
export const projectDiscovery = (
  result: DiscoverySessionsListResult,
): DiscoveryView => ({
  includesContent: result.includesContentFields,
  more: result.nextCursor !== undefined || result.groupsTruncated,
  projects: result.groups.map((group) =>
    proposed(
      group,
      result.items.filter((item) => itemKey(item) === groupKey(group)),
    ),
  ),
  sourceErrors: result.sourceErrors,
  summary: result.summary,
});

/** One step's answer: not asked, in flight, answered or failed. */
export type Pending<T> =
  | { readonly error: CockpitError; readonly status: "failed" }
  | { readonly status: "busy" }
  | { readonly status: "idle" }
  | { readonly status: "ready"; readonly value: T };

/**
 * One repository on its way to a Project. `unknown` means the Node may have
 * registered it; registering it again reuses the same command ID.
 */
export type Registration = {
  readonly commandId: string;
  readonly error?: CockpitError;
  readonly key: string;
  readonly name: string;
  readonly path: string;
  readonly projectId?: string;
  readonly receiptId?: string;
  readonly stage: "failed" | "registered" | "sending" | "unknown";
};

/**
 * One native session on its way to a Maia Session. `unknown` means the
 * confirmation may have committed; confirming again replays its receipt.
 * `expired` means the Node preview lapsed before confirmation; preview again.
 */
export type Adoption = {
  readonly adopted?: SessionAdoptConfirmResult;
  readonly attestEnded: boolean;
  readonly error?: CockpitError;
  readonly executor: ExecutorKind;
  readonly key: string;
  readonly nativeId: string;
  /** A CLI command that fixes the refusal, if Maia knows one. */
  readonly nextStep?: string;
  readonly preview?: SessionAdoptPreviewResult;
  readonly stage:
    | "adopted"
    | "confirming"
    | "declined"
    | "expired"
    | "previewed"
    | "previewing"
    | "refused"
    | "unknown";
};

export type OnboardingState = {
  readonly accounts: Pending<readonly VendorAccount[]>;
  readonly adoptions: readonly Adoption[];
  /** A gated step runs; another one asked for now does nothing. */
  readonly busy: boolean;
  readonly cliDetection: CliDetection;
  readonly discovery: Pending<DiscoveryView>;
  readonly includeContent: boolean;
  readonly registrations: readonly Registration[];
};

/** One adoption batch: each confirmation opens its own native sheet. */
export const MAX_ADOPTION_BATCH = 16;
/** Repositories registered as Projects in one step. */
export const MAX_REGISTRATION_BATCH = 16;
const SCAN_PAGE = 100;
const SCAN_SOURCES = ["claude", "codex"] as const;

export type AdoptionChoice = {
  readonly attestEnded: boolean;
  readonly key: string;
};

/**
 * One gate guards each step but the account read: it answers `true` when it ran,
 * `false` when another step held the gate and nothing happened.
 */
export type Onboarding = {
  readonly changes: Stream.Stream<OnboardingState>;
  /**
   * Confirms every previewed (or unknown) adoption, one sheet each. A
   * decline or an unknown outcome stops the rest; confirming again resends
   * the same preview IDs, which the Node answers once.
   */
  readonly confirmAdoptions: Effect.Effect<boolean>;
  readonly current: Effect.Effect<OnboardingState>;
  /** Previews adopting the chosen sessions; nothing changes on the Node. */
  readonly previewAdoptions: (
    choices: readonly AdoptionChoice[],
  ) => Effect.Effect<boolean>;
  readonly refreshAccounts: Effect.Effect<void>;
  /** Registers the chosen repositories as Projects, then scans again. */
  readonly register: (keys: readonly string[]) => Effect.Effect<boolean>;
  /** Lists native sessions; titles come back when `includeContent` is true. */
  readonly scan: (includeContent: boolean) => Effect.Effect<boolean>;
};

type Ref = SubscriptionRef.SubscriptionRef<OnboardingState>;

const initialState: OnboardingState = {
  accounts: { status: "idle" },
  adoptions: [],
  busy: false,
  cliDetection: { status: "not-on-this-node" },
  discovery: { status: "idle" },
  includeContent: false,
  registrations: [],
};

const settle = <T>(
  effect: Effect.Effect<T, CockpitError>,
): Effect.Effect<Pending<T>> =>
  effect.pipe(
    Effect.match({
      onFailure: (error): Pending<T> => ({ error, status: "failed" }),
      onSuccess: (value): Pending<T> => ({ status: "ready", value }),
    }),
  );

const refusal = (operation: string, detail: string): CockpitError =>
  new CockpitError({
    code: "precondition",
    detail,
    message: "The Node refused this request.",
    operation,
    reason: "refused",
  });

const readAccounts = (client: CockpitClient) =>
  read("connection.list", (options) =>
    client.listConnections({ limit: 100 }, options),
  ).pipe(Effect.map((page) => projectAccounts(page.items)));

const refreshAccounts = (client: CockpitClient, ref: Ref) =>
  SubscriptionRef.update(ref, (state): OnboardingState => ({
    ...state,
    accounts: { status: "busy" },
  })).pipe(
    Effect.andThen(settle(readAccounts(client))),
    Effect.flatMap((accounts) =>
      SubscriptionRef.update(ref, (state): OnboardingState => ({
        ...state,
        accounts,
      })),
    ),
  );

const scan = (client: CockpitClient, ref: Ref, includeContent: boolean) =>
  SubscriptionRef.update(ref, (state): OnboardingState => ({
    ...state,
    discovery: { status: "busy" },
    includeContent,
  })).pipe(
    Effect.andThen(
      settle(
        read("discovery.sessions.list", (options) =>
          client.listDiscoveredSessions(
            {
              ...(includeContent ? { includeContentFields: true } : {}),
              limit: SCAN_PAGE,
              sources: [...SCAN_SOURCES],
            },
            options,
          ),
        ).pipe(Effect.map(projectDiscovery)),
      ),
    ),
    Effect.flatMap((discovery) =>
      SubscriptionRef.update(ref, (state): OnboardingState => ({
        ...state,
        discovery,
      })),
    ),
  );

const rescan = (client: CockpitClient, ref: Ref) =>
  Effect.flatMap(SubscriptionRef.get(ref), (state) =>
    scan(client, ref, state.includeContent),
  );

const shownProjects = (state: OnboardingState) =>
  state.discovery.status === "ready" ? state.discovery.value.projects : [];

const setRegistration = (ref: Ref, next: Registration) =>
  SubscriptionRef.update(ref, (state): OnboardingState => ({
    ...state,
    registrations: state.registrations.map((item) =>
      item.key === next.key ? next : item,
    ),
  }));

/** Without a Node answer the registration may have committed. */
const registrationFailed = (
  item: Registration,
  error: CockpitError,
): Registration => ({
  ...item,
  error,
  stage:
    error.reason === "outcome_unknown" || error.reason === "offline"
      ? "unknown"
      : "failed",
});

const registerOne = (client: CockpitClient, ref: Ref, item: Registration) =>
  Effect.gen(function* () {
    const outcome = yield* mutate("project.register", (options) =>
      client.registerProject(
        {
          commandId: item.commandId,
          expectedRevision: "0",
          name: item.name,
          rootPath: item.path,
        },
        options,
      ),
    ).pipe(
      Effect.match({
        onFailure: (error) => registrationFailed(item, error),
        onSuccess: (result): Registration => ({
          ...item,
          projectId: result.project.id,
          receiptId: result.receipt.receiptId,
          stage: "registered",
        }),
      }),
    );
    yield* setRegistration(ref, outcome);
  });

/** Unregistered repository groups on screen that the person chose, bounded. */
const registrable = (state: OnboardingState, wanted: ReadonlySet<string>) =>
  shownProjects(state)
    .filter(
      (project) =>
        wanted.has(project.key) &&
        project.kind === "repository" &&
        project.registeredProjectId === undefined &&
        project.path !== undefined,
    )
    .slice(0, MAX_REGISTRATION_BATCH);

/** A new registration, or the uncertain one again with its command ID. */
const registrationsFor = (state: OnboardingState, keys: readonly string[]) => {
  const uncertain = new Map(
    state.registrations
      .filter((item) => item.stage === "unknown")
      .map((item) => [item.key, item.commandId] as const),
  );
  return Effect.forEach(registrable(state, new Set(keys)), (project) =>
    Effect.map(
      Option.match(Option.fromUndefinedOr(uncertain.get(project.key)), {
        onNone: () => nextCompactId("command"),
        onSome: Effect.succeed,
      }),
      (commandId): Registration => ({
        commandId,
        key: project.key,
        name: project.name,
        path: project.path ?? "",
        stage: "sending",
      }),
    ),
  );
};

/** Registers the unregistered repository groups on screen and skips the rest. */
const register = (client: CockpitClient, ref: Ref, keys: readonly string[]) =>
  Effect.gen(function* () {
    const items = yield* registrationsFor(
      yield* SubscriptionRef.get(ref),
      keys,
    );
    if (items.length === 0) return;
    yield* SubscriptionRef.update(ref, (state): OnboardingState => ({
      ...state,
      registrations: items,
    }));
    yield* Effect.forEach(items, (item) => registerOne(client, ref, item), {
      discard: true,
    });
    yield* rescan(client, ref);
  });

type Target = {
  readonly key: string;
  readonly projectId: string;
  readonly session: DiscoveredRow;
};

/** The listed sessions the person chose that Maia can still adopt. */
const targetsOf = (
  state: OnboardingState,
  choices: readonly AdoptionChoice[],
): readonly (Target & { readonly attestEnded: boolean })[] =>
  choices.flatMap((choice) =>
    shownProjects(state).flatMap((project) =>
      project.sessions.flatMap((session) =>
        session.key === choice.key &&
        project.registeredProjectId !== undefined &&
        (session.adoptability === "ready" ||
          (session.adoptability === "attest" && choice.attestEnded))
          ? [
              {
                attestEnded: session.adoptability === "attest",
                key: session.key,
                projectId: project.registeredProjectId,
                session,
              },
            ]
          : [],
      ),
    ),
  );

const nextStepFor = (
  state: OnboardingState,
  executor: ExecutorKind,
): string | undefined => {
  if (state.accounts.status !== "ready") return undefined;
  const account = state.accounts.value.find(
    (candidate) => candidate.executor === executor,
  );
  return account === undefined || account.hasSystemDefault
    ? undefined
    : account.systemDefaultCommand;
};

const setAdoption = (ref: Ref, next: Adoption) =>
  SubscriptionRef.update(ref, (state): OnboardingState => ({
    ...state,
    adoptions: state.adoptions.map((item) =>
      item.key === next.key ? next : item,
    ),
  }));

/** The Node refused because the vendor has no system-default Connection. */
const missingConnection = (error: CockpitError): boolean =>
  error.code === ADOPTION_REFUSED_ERROR_CODE &&
  (error.detail ?? "").includes("system-default");

const refuseAdoption = (ref: Ref, item: Adoption, error: CockpitError) =>
  Effect.flatMap(SubscriptionRef.get(ref), (state) => {
    const nextStep = missingConnection(error)
      ? nextStepFor(state, item.executor)
      : undefined;
    return setAdoption(ref, {
      ...item,
      error,
      ...(nextStep === undefined ? {} : { nextStep }),
      stage: "refused",
    });
  });

/** The ready Workspace an adopted Session runs in: the Project's main checkout. */
const adoptionWorkspace = (client: CockpitClient, projectId: string) =>
  listExecutionWorkspaces(client, projectId).pipe(
    Effect.flatMap(([workspace]) =>
      workspace === undefined
        ? Effect.fail(
            refusal(
              "session.adopt.preview",
              "The Project has no ready Workspace checkout to run the Session in.",
            ),
          )
        : Effect.succeed(workspace.id),
    ),
  );

const requestPreview = (
  client: CockpitClient,
  item: Adoption,
  workspaceId: string,
) =>
  Effect.flatMap(nextCompactId("command"), (commandId) =>
    mutate("session.adopt.preview", (options) =>
      client.previewSessionAdopt(
        {
          ...(item.attestEnded ? { attestEnded: true } : {}),
          commandId,
          executor: item.executor,
          nativeId: item.nativeId,
          workspaceId,
        },
        options,
      ),
    ),
  ).pipe(
    Effect.flatMap((outcome) =>
      "alreadyAdopted" in outcome
        ? Effect.fail(
            refusal(
              "session.adopt.preview",
              `Maia Session ${outcome.alreadyAdopted.sessionId} already adopted this session.`,
            ),
          )
        : Effect.succeed(outcome),
    ),
  );

const previewOne = (
  client: CockpitClient,
  ref: Ref,
  { item, projectId }: { readonly item: Adoption; readonly projectId: string },
) =>
  adoptionWorkspace(client, projectId).pipe(
    Effect.flatMap((workspaceId) => requestPreview(client, item, workspaceId)),
    Effect.matchEffect({
      onFailure: (error) => refuseAdoption(ref, item, error),
      onSuccess: (preview) =>
        setAdoption(ref, { ...item, preview, stage: "previewed" }),
    }),
  );

const previewAdoptions = (
  client: CockpitClient,
  ref: Ref,
  choices: readonly AdoptionChoice[],
) =>
  Effect.gen(function* () {
    const targets = targetsOf(yield* SubscriptionRef.get(ref), choices)
      .slice(0, MAX_ADOPTION_BATCH)
      .map((target) => ({
        item: {
          attestEnded: target.attestEnded,
          executor: target.session.executor,
          key: target.key,
          nativeId: target.session.nativeId,
          stage: "previewing",
        } satisfies Adoption,
        projectId: target.projectId,
      }));
    if (targets.length === 0) return;
    yield* SubscriptionRef.update(ref, (state): OnboardingState => ({
      ...state,
      adoptions: targets.map(({ item }) => item),
    }));
    yield* Effect.forEach(
      targets,
      (target) => previewOne(client, ref, target),
      { discard: true },
    );
  });

/**
 * Where a failed confirmation leaves an adoption, and whether the batch goes
 * on. Desktop reports a declined sheet through the SDK as an uncertain
 * mutation, so an unknown outcome stops the batch like a decline; a busy
 * sheet keeps the preview for another try and stops it too.
 */
const confirmFailed = (ref: Ref, item: Adoption, error: CockpitError) => {
  if (error.reason === "sheet_busy")
    return setAdoption(ref, { ...item, error, stage: "previewed" }).pipe(
      Effect.as(false),
    );
  if (error.reason === "declined" || error.reason === "outcome_unknown")
    return setAdoption(ref, {
      ...item,
      error,
      stage: error.reason === "declined" ? "declined" : "unknown",
    }).pipe(Effect.as(false));
  return refuseAdoption(ref, item, error).pipe(Effect.as(true));
};

/** Whether the Node's preview lapsed, by the client clock, before the sheet opens. */
const lapsed = (preview: { readonly expiresAt: string }) =>
  Effect.map(
    Clock.currentTimeMillis,
    (now) => now >= Date.parse(preview.expiresAt),
  );

/** Confirms one previewed adoption; says whether the batch may go on. */
const confirmOne = (client: CockpitClient, ref: Ref, item: Adoption) => {
  const { preview } = item;
  if (preview === undefined) return Effect.succeed(true);
  return Effect.flatMap(lapsed(preview), (expired) =>
    expired
      ? setAdoption(ref, { ...item, stage: "expired" }).pipe(Effect.as(true))
      : sendConfirmation(client, ref, { ...item, preview }),
  );
};

const sendConfirmation = (
  client: CockpitClient,
  ref: Ref,
  item: Adoption & { readonly preview: SessionAdoptPreviewResult },
) => {
  const { preview } = item;
  return setAdoption(ref, { ...item, stage: "confirming" }).pipe(
    Effect.andThen(
      confirmMutation("session.adopt.confirm", (options) =>
        client.confirmSessionAdopt({ previewId: preview.previewId }, options),
      ),
    ),
    Effect.matchEffect({
      onFailure: (error) => confirmFailed(ref, item, error),
      onSuccess: (adopted) =>
        setAdoption(ref, { ...item, adopted, stage: "adopted" }).pipe(
          Effect.as(true),
        ),
    }),
  );
};

/** An adoption a confirmation can (re)send: previewed, declined or uncertain. */
export const isConfirmableAdoption = (item: Adoption): boolean =>
  item.preview !== undefined &&
  (item.stage === "previewed" ||
    item.stage === "declined" ||
    item.stage === "unknown");

/** One sheet at a time, in order, until a person declines or the outcome is uncertain. */
const confirmInOrder = (
  client: CockpitClient,
  ref: Ref,
  items: readonly Adoption[],
): Effect.Effect<void> => {
  const [first, ...rest] = items;
  return first === undefined
    ? Effect.void
    : Effect.flatMap(confirmOne(client, ref, first), (goOn) =>
        goOn ? confirmInOrder(client, ref, rest) : Effect.void,
      );
};

const confirmAdoptions = (client: CockpitClient, ref: Ref) =>
  Effect.gen(function* () {
    const items = (yield* SubscriptionRef.get(ref)).adoptions.filter(
      isConfirmableAdoption,
    );
    if (items.length === 0) return;
    yield* confirmInOrder(client, ref, items);
    yield* rescan(client, ref);
  });

const setBusy = (ref: Ref, busy: boolean) =>
  SubscriptionRef.update(ref, (state): OnboardingState => ({ ...state, busy }));

/** Runs one step at a time and says whether this one ran. */
const makeGate = (ref: Ref) =>
  Effect.map(
    Semaphore.make(1),
    (gate) => (effect: Effect.Effect<void>) =>
      gate
        .withPermitsIfAvailable(1)(
          setBusy(ref, true).pipe(
            Effect.andThen(effect),
            Effect.ensuring(setBusy(ref, false)),
          ),
        )
        .pipe(Effect.map(Option.isSome)),
  );

/**
 * First-run onboarding over one Node: its accounts, the native sessions it
 * can find (metadata unless a person asks for titles), Projects for their
 * repositories, and adoption as a preview, then one native
 * confirmation per confirm request. One step runs at a time; a second
 * request while one runs does nothing and answers `false`.
 */
export const makeOnboarding = (
  client: CockpitClient,
): Effect.Effect<Onboarding> =>
  Effect.gen(function* () {
    const ref = yield* SubscriptionRef.make(initialState);
    const once = yield* makeGate(ref);
    return {
      changes: SubscriptionRef.changes(ref),
      confirmAdoptions: once(confirmAdoptions(client, ref)),
      current: SubscriptionRef.get(ref),
      previewAdoptions: (choices) =>
        once(previewAdoptions(client, ref, choices)),
      refreshAccounts: refreshAccounts(client, ref),
      register: (keys) => once(register(client, ref, keys)),
      scan: (includeContent) => once(scan(client, ref, includeContent)),
    };
  });

/** A first Session needs a Project the Node reports. */
export const firstSessionReady = (index: PortfolioIndex): boolean =>
  index.projects.size > 0;
