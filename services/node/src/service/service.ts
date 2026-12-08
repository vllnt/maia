import { dirname, join } from "node:path";

import { nodeApiConnectionDescriptorSchema } from "@maiaos/protocol";
import { resolveLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { Effect, FileSystem, Option, type PlatformError, Schema } from "effect";

import { locateVendorCli } from "../connection/index.js";
import {
  isSymlink,
  launcherScript,
  programPath,
  readSelection,
  type ReleaseLayout,
  replaceAtomically,
  sha256Hex,
} from "../release/index.js";
import { DOORBELL_FILE, updaterFolderOf } from "../remote/install/index.js";

import {
  isRenderable,
  MANAGED_COMMENT,
  pinnedPathOf,
  renderDefinition,
  renderUpdaterConfig,
  renderUpdaterDefinition,
  SERVICE_SCHEMA,
  unsafePathsOf,
  type UpdaterAgent,
  updaterAgent,
  type UserService,
  userService,
} from "./definition.js";
import { refusal, ServiceError } from "./error.js";
import {
  kickstart,
  load,
  readState,
  readTemporaryDirectory,
  restart,
  type ServiceState,
  type ServiceTarget,
  unload,
} from "./manager.js";

/** The vendor CLIs whose directories the service PATH pins, as the Linux plan does. */
const VENDOR_COMMANDS = ["codex", "claude"] as const;

/** The machine a service command works on; a test names each part. */
export type ServiceHost = {
  readonly layout: ReleaseLayout;
  /** `process.platform` of the machine. */
  readonly platform: string;
  /** The PATH of the shell that runs the command, read to find the vendor CLIs. */
  readonly searchPath: string;
  /** Where the vendor CLI lookup looks after the home; the Node's own default when absent. */
  readonly systemDirectories?: readonly string[];
  /**
   * The temporary directory of the shell that runs the command. A definition
   * never pins it; a preview says when the system's own answer differs.
   */
  readonly temporaryDirectory: string;
  readonly uid: number;
  readonly userHome: string;
};

/** One vendor CLI and the directory the service PATH pins for it; none when install did not find it. */
export type ServiceExecutor = {
  readonly directory?: string;
  readonly name: string;
};

/** What an install plan says of the two values its definition pins. */
type PlanPins = {
  readonly executors: readonly ServiceExecutor[];
  /** The PATH the definition gives the Node. */
  readonly pinnedPath: string;
  /** The shell's temporary directory, when a Node started by hand from it would publish elsewhere. */
  readonly shellTemporaryDirectory?: string;
  /** The per-user temporary directory the system names, which the definition gives the Node. */
  readonly temporaryDirectory: string;
};

export type ServiceConfirmation =
  | { readonly digest: string; readonly kind: "digest" }
  | { readonly kind: "none" }
  | { readonly kind: "yes" };

export type ServiceRequest = ServiceHost & {
  readonly confirmation: ServiceConfirmation;
  readonly profile: string;
  /** Install also writes the profile's updater agent (`--updater`); without it, install leaves that agent alone. */
  readonly updater?: boolean;
};

/** One step of a plan: on the Node's definition, or on its updater agent's (`...Updater`). */
export type ServiceAction =
  | "delete"
  | "deleteUpdater"
  | "load"
  | "loadUpdater"
  | "unload"
  | "unloadUpdater"
  | "write"
  | "writeUpdater";

export type ServicePlan = Partial<PlanPins> & {
  /** What applying does, in order; empty when nothing remains to do. */
  readonly actions: readonly ServiceAction[];
  /** The exact text `install` writes. */
  readonly definition?: string;
  readonly definitionPath: string;
  /** The digest of the definition a remove deletes, so a confirmation applies to that file alone. */
  readonly deletes?: string;
  readonly digest: string;
  readonly executable: string;
  readonly label: string;
  readonly logPath: string;
  /** What applying does to the running Node and its Sessions; present when the plan unloads the service. */
  readonly notice?: string;
  readonly operation: "install" | "remove";
  readonly profile: string;
  /** The digest of a definition at the path that differs from the one an install writes over it. */
  readonly replaces?: string;
  /** The exact text of the updater agent an install writes. */
  readonly updaterDefinition?: string;
  readonly updaterDefinitionPath: string;
  readonly updaterLabel: string;
};

export type ServiceResult = {
  readonly applied: boolean;
  readonly plan: ServicePlan;
};

/**
 * What the profile's connection descriptor says. `ready` is the Node's own
 * word for serving its API, read from a file the Node wrote: it says nothing
 * about whether that Node can start a Session.
 */
export type ServiceDescriptor = {
  readonly path: string;
  /** The process the descriptor names, to compare with the service manager's. */
  readonly pid?: number;
  readonly state: "absent" | "invalid" | "ready";
};

/** What the service manager and the descriptor say, and where the parts are. */
export type ServiceStatus = ServiceState & {
  readonly definitionPath: string;
  readonly descriptor: ServiceDescriptor;
  readonly executable: string;
  /** Present when the file at the definition path is one Maia did not write. */
  readonly foreign?: true;
  /** True when the file at the definition path is one Maia wrote. */
  readonly installed: boolean;
  readonly label: string;
  readonly logPath: string;
  /** The PATH the installed definition gives the Node; a vendor CLI outside it runs no Session. */
  readonly pinnedPath?: string;
  readonly profile: string;
};

/** A file step that failed, in the words of the code that ran it. */
const asFileFailure = ({ message }: { readonly message: string }) =>
  new ServiceError({ message, reason: "file_failed" });

const fileFailed = (what: string) => (error: PlatformError.PlatformError) =>
  asFileFailure({ message: `Could not ${what}: ${error.message}` });

const requireSupported = (platform: string) =>
  platform === "darwin"
    ? Effect.void
    : Effect.fail(
        refusal(
          "platform_unsupported",
          `A per-user background service is available on macOS; this machine is ${platform}. On Linux, 'maia-node remote install --local' installs the managed service.`,
        ),
      );

const exists = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) => fileSystem.exists(path)).pipe(
    Effect.mapError(fileFailed(`inspect ${path}`)),
  );

const isMissing = (error: PlatformError.PlatformError): boolean =>
  error.reason._tag === "NotFound";

/** The text of a file, or nothing when no file is there. */
const readIfPresent = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.readFileString(path),
  ).pipe(
    Effect.map(Option.some),
    Effect.catch((error) =>
      isMissing(error)
        ? Effect.succeedNone
        : Effect.fail(fileFailed(`read ${path}`)(error)),
    ),
  );

const NOT_SELECTED =
  "run 'maia-node release install <version>', then 'maia-node release use <version> --profile <name>'";

/** The version this home selected for the profile, with its launcher in place. */
const requireSelection = ({ layout, profile }: ServiceRequest) =>
  Effect.gen(function* () {
    const selection = yield* readSelection(layout).pipe(
      Effect.mapError(({ message }) =>
        refusal("executable_not_installed", message),
      ),
    );
    const launcher = join(layout.binDirectory, "maia-node");
    if (selection === undefined || !(yield* exists(launcher))) {
      return yield* Effect.fail(
        refusal(
          "executable_missing",
          `No installed Node is selected in ${layout.root}: ${NOT_SELECTED}.`,
        ),
      );
    }
    if (selection.profile !== profile) {
      return yield* Effect.fail(
        refusal(
          "profile_not_served",
          `This Maia home serves profile '${selection.profile}'; it does not run profile '${profile}'.`,
        ),
      );
    }
    return { launcher, selection };
  });

/**
 * The installed Node the service runs: the launcher `release use` wrote for
 * this home, a selected version whose bundle is there, and its pinned
 * interpreter. A Node started any other way has no launcher to pin.
 */
const requireInstalledNode = (request: ServiceRequest) =>
  Effect.gen(function* () {
    const { layout } = request;
    const { launcher, selection } = yield* requireSelection(request);
    const linked = yield* isSymlink(launcher).pipe(
      Effect.mapError(asFileFailure),
    );
    const written = yield* readIfPresent(launcher);
    if (
      linked ||
      Option.getOrUndefined(written) !== launcherScript(layout, "maia-node") ||
      !(yield* exists(programPath(layout, selection.current, "maia-node"))) ||
      !(yield* exists(selection.interpreter))
    ) {
      return yield* Effect.fail(
        refusal(
          "executable_not_installed",
          `${launcher} is not the launcher of an installed Node, or version ${selection.current} or its interpreter is gone: ${NOT_SELECTED}.`,
        ),
      );
    }
    return selection;
  });

const targetOf = (service: UserService, uid: number): ServiceTarget => ({
  label: service.unitName,
  uid,
});

/**
 * What a Node does for the Sessions a stop cut, as its start recovery in
 * `session/resume` does it. The words name every outcome of that code: the
 * cut turn that continues with a note, ahead of a queued message, the Run that owns
 * its retry (`ledger_dispatch`), the four that leave it to a person
 * (`written_since`, which a steer, an interrupt request or a cancel request of
 * the turn gives as a later write to the Session does, `waiting_on_person`,
 * `limit_reached`, `refused`), and the queued message that carries the
 * Session on whenever the turn does not continue (`queued_behind`). A cut turn with a later turn that is not queued
 * is no candidate of that code at all, so it waits for a person too.
 */
const CUT_SESSIONS =
  "a turn that a Session of this profile is running is cut off and its result is unknown. When the Node next starts that turn continues as the same turn, with a note to its agent, before any message queued behind it, unless a Run dispatched the turn (the Run owns the retry). The Session waits for a person when the turn was steered or someone asked to interrupt or cancel it, a message sent behind it was cancelled or rejected, the Session changed after the cut, the turn was waiting on a person's answer that the Node cancelled, the Session is past its hourly resume cap, or the Node refuses the resume. In each case the turn ends as cut, and a message queued behind it still runs as written.";

const STOP_NOTICES = {
  install: `Applying restarts the Node: ${CUT_SESSIONS}`,
  remove: `Applying stops the Node: ${CUT_SESSIONS}`,
} as const;

/** What one plan decides; the rest of a plan names the service. */
type PlanChange = Partial<PlanPins> &
  Pick<
    ServicePlan,
    | "actions"
    | "definition"
    | "deletes"
    | "operation"
    | "replaces"
    | "updaterDefinition"
  >;

const planOf = (
  request: ServiceRequest,
  { agent, service }: Parts,
  given: PlanChange,
): ServicePlan => {
  const stops = given.actions.includes("unload");
  const body = stops
    ? { ...given, notice: STOP_NOTICES[given.operation] }
    : given;
  return {
    ...body,
    definitionPath: service.unitPath,
    digest: sha256Hex(
      JSON.stringify({
        ...body,
        label: service.unitName,
        path: service.unitPath,
        schema: SERVICE_SCHEMA,
        uid: request.uid,
      }),
    ),
    executable: service.entryPath,
    label: service.unitName,
    logPath: service.logPath,
    profile: request.profile,
    updaterDefinitionPath: agent.unitPath,
    updaterLabel: agent.label,
  };
};

/**
 * The per-user temporary directory the system names. A definition pins this
 * one and never the shell's, so the service's Node publishes where an app
 * opened from the file manager looks.
 */
const requireTemporaryDirectory = readTemporaryDirectory.pipe(
  Effect.flatMap(
    Option.match({
      onNone: () =>
        Effect.fail(
          refusal(
            "path_unsafe",
            "The system named no per-user temporary directory a service definition can hold, so the Node's connection descriptor has no known folder.",
          ),
        ),
      onSome: (directory) => Effect.succeed(directory),
    }),
  ),
);

/** Each vendor CLI where a Node with the shell's home and PATH finds it: the running Node's own lookup. */
const locateExecutors = (request: ServiceRequest) =>
  Effect.forEach(VENDOR_COMMANDS, (name) =>
    locateVendorCli(
      {
        home: request.userHome,
        path: request.searchPath,
        ...(request.systemDirectories === undefined
          ? {}
          : { systemDirectories: request.systemDirectories }),
      },
      name,
    ).pipe(
      Effect.map((found): ServiceExecutor =>
        Option.isSome(found)
          ? { directory: dirname(found.value.path), name }
          : { name },
      ),
    ),
  );

/**
 * The directories in the order the shell's PATH lists them, so the service's
 * PATH resolves each name to the binary the shell's does; the ones found off
 * that PATH follow.
 */
const inResolutionOrder = (
  executors: readonly ServiceExecutor[],
  searchPath: string,
): readonly string[] => {
  const order = searchPath.split(":");
  const rankOf = (directory: string): number =>
    order.includes(directory) ? order.indexOf(directory) : order.length;
  return executors
    .flatMap(({ directory }) => directory ?? [])
    .toSorted((first, second) => rankOf(first) - rankOf(second));
};

const UNSAFE_PATH =
  "A path of this install holds characters a service definition cannot hold: the Maia home, the user home, the interpreter and each vendor CLI need a path of letters, digits, '.', '_', '-' and '/'.";

/** The refusal with each path that is not plain, so a person knows which folder to move. */
const unsafePath = (service: UserService): ServiceError => {
  const named = unsafePathsOf(service).map(
    (path) => `'${path.replaceAll(/\p{C}/gu, "�")}'`,
  );
  return refusal(
    "path_unsafe",
    `${UNSAFE_PATH} Not plain: ${named.join(", ")}.`,
  );
};

/** The service of an installed Node and what its definition pins, when a definition can hold each path. */
const describeInstall = (request: ServiceRequest) =>
  Effect.gen(function* () {
    const selection = yield* requireInstalledNode(request);
    const temporaryDirectory = yield* requireTemporaryDirectory;
    const executors = yield* locateExecutors(request);
    const service = userService({
      ...request,
      pins: {
        pathDirectories: [
          ...inResolutionOrder(executors, request.searchPath),
          dirname(selection.interpreter),
        ],
        temporaryDirectory,
      },
    });
    if (!isRenderable(service)) return yield* Effect.fail(unsafePath(service));
    const pins = {
      executors,
      pinnedPath: service.environment[0]?.[1] ?? "",
      temporaryDirectory,
      ...(request.temporaryDirectory === temporaryDirectory
        ? {}
        : { shellTemporaryDirectory: request.temporaryDirectory }),
    } satisfies PlanPins;
    return { pins, service };
  });

/**
 * Maia follows no link where it writes a service: a link at the definition,
 * the log or one of their two folders would send the definition or the Node's
 * output to wherever it points. A preview refuses like an apply.
 */
const requireNoLink = ({ agent, service }: Parts, withAgent: boolean) =>
  Effect.forEach(
    [
      dirname(service.unitPath),
      service.unitPath,
      dirname(service.logPath),
      service.logPath,
      ...(withAgent ? [agent.unitPath, agent.logPath] : []),
    ],
    (path) =>
      isSymlink(path).pipe(
        Effect.mapError(asFileFailure),
        Effect.filterOrFail(
          (linked) => !linked,
          () =>
            refusal(
              "path_linked",
              `${path} is a symbolic link; Maia does not follow links where it writes a service. Replace the link with a real file or folder, or remove it, then run the command again.`,
            ),
        ),
      ),
    { discard: true },
  );

/** The definition already at the path, unless a hand other than Maia's wrote it. */
const requireOwnDefinition = (path: string, otherwise: ServiceError) =>
  readIfPresent(path).pipe(
    Effect.map(Option.getOrUndefined),
    Effect.filterOrFail(
      (existing) =>
        existing === undefined || existing.includes(MANAGED_COMMENT),
      () => otherwise,
    ),
  );

/**
 * The current definition needs loading at most. Install writes again a
 * missing one, or one Maia wrote with other pins (a vendor CLI installed or
 * moved since), after the manager lets go of what it holds.
 */
const installActions = (current: boolean, loaded: boolean) => {
  if (current) return loaded ? [] : (["load"] as const);
  return [...(loaded ? (["unload"] as const) : []), "write", "load"] as const;
};

/** A profile's Node service and the updater agent beside it. */
type Parts = { readonly agent: UpdaterAgent; readonly service: UserService };

const partsOf = (request: ServiceRequest, service: UserService): Parts => ({
  agent: updaterAgent(service, {
    doorbellPath: join(
      updaterFolderOf(request.userHome, request.profile),
      DOORBELL_FILE,
    ),
    profile: request.profile,
    userHome: request.userHome,
  }),
  service,
});

const agentTargetOf = (agent: UpdaterAgent, uid: number): ServiceTarget => ({
  label: agent.label,
  uid,
});

/** The updater agent's own steps, as `installActions` decides the Node's. */
const updaterActions = (current: boolean, loaded: boolean) => {
  if (current) return loaded ? [] : (["loadUpdater"] as const);
  return [
    ...(loaded ? (["unloadUpdater"] as const) : []),
    "writeUpdater",
    "loadUpdater",
  ] as const;
};

/** The Node's definition at its path, when there is one, and whether the manager holds the service. */
type HeldNode = { readonly existing?: string; readonly loaded: boolean };

/** The updater agent at its path: its text when Maia wrote it, whether another hand did, and whether the manager holds it. */
type HeldAgent = {
  readonly foreign: boolean;
  readonly loaded: boolean;
  readonly text?: string;
};

/** The Node's definition and its state; a definition Maia did not write fails with `foreign`. */
const readNode = (
  request: ServiceRequest,
  service: UserService,
  foreign: ServiceError,
) =>
  Effect.gen(function* () {
    const existing = yield* requireOwnDefinition(service.unitPath, foreign);
    const { loaded } = yield* readState(targetOf(service, request.uid));
    const held: HeldNode = {
      ...(existing === undefined ? {} : { existing }),
      loaded,
    };
    return held;
  });

/** The updater agent as the machine holds it; a link at its path counts as another hand's. */
const readAgent = (request: ServiceRequest, agent: UpdaterAgent) =>
  Effect.gen(function* () {
    const linked = yield* isSymlink(agent.unitPath).pipe(
      Effect.mapError(asFileFailure),
    );
    const text = linked
      ? undefined
      : Option.getOrUndefined(yield* readIfPresent(agent.unitPath));
    const foreign =
      linked || (text !== undefined && !text.includes(MANAGED_COMMENT));
    const { loaded } = yield* readState(agentTargetOf(agent, request.uid));
    const held: HeldAgent = {
      foreign,
      loaded,
      ...(text === undefined || foreign ? {} : { text }),
    };
    return held;
  });

/** The steps and texts of an install over what the machine holds; `agent` is absent without `--updater`. */
const installChange = (
  parts: Parts,
  { existing, loaded }: HeldNode,
  agent: HeldAgent | undefined,
): PlanChange => {
  const definition = renderDefinition(parts.service);
  const updaterDefinition =
    agent === undefined ? undefined : renderUpdaterDefinition(parts.agent);
  return {
    actions: [
      ...installActions(existing === definition, loaded),
      ...(agent === undefined
        ? []
        : updaterActions(agent.text === updaterDefinition, agent.loaded)),
    ],
    definition,
    operation: "install",
    ...(existing === undefined || existing === definition
      ? {}
      : { replaces: sha256Hex(existing) }),
    ...(updaterDefinition === undefined ? {} : { updaterDefinition }),
  };
};

const differs = (path: string, profile: string) =>
  refusal(
    "definition_differs",
    `${path} holds a definition Maia did not write. Move the file, then run 'maia-node service install --profile ${profile}' again.`,
  );

/** The updater agent an install with `--updater` writes over: none of another hand's. */
const agentToWrite = (request: ServiceRequest, agent: UpdaterAgent) =>
  readAgent(request, agent).pipe(
    Effect.filterOrFail(
      ({ foreign }) => !foreign,
      () => differs(agent.unitPath, request.profile),
    ),
  );

const planInstall = (request: ServiceRequest) =>
  Effect.gen(function* () {
    yield* requireSupported(request.platform);
    const { pins, service } = yield* describeInstall(request);
    const parts = partsOf(request, service);
    const withAgent = request.updater === true;
    yield* requireNoLink(parts, withAgent);
    const node = yield* readNode(
      request,
      service,
      differs(service.unitPath, request.profile),
    );
    const agent = withAgent
      ? yield* agentToWrite(request, parts.agent)
      : undefined;
    return {
      parts,
      plan: planOf(request, parts, {
        ...installChange(parts, node, agent),
        ...pins,
      }),
    };
  });

/** The agent's steps of a remove: Maia's agent goes first, another hand's stays untouched. */
const removeAgentActions = ({ foreign, loaded, text }: HeldAgent) =>
  foreign
    ? []
    : [
        ...(loaded ? (["unloadUpdater"] as const) : []),
        ...(text === undefined ? [] : (["deleteUpdater"] as const)),
      ];

const planRemove = (request: ServiceRequest) =>
  Effect.gen(function* () {
    yield* requireSupported(request.platform);
    const parts = partsOf(request, userService(request));
    yield* requireNoLink(parts, false);
    const { existing, loaded } = yield* readNode(
      request,
      parts.service,
      refusal(
        "definition_foreign",
        `Maia did not write ${parts.service.unitPath}, so it does not remove it.`,
      ),
    );
    const actions = [
      ...removeAgentActions(yield* readAgent(request, parts.agent)),
      ...(loaded ? (["unload"] as const) : []),
      ...(existing === undefined ? [] : (["delete"] as const)),
    ];
    return {
      parts,
      plan: planOf(request, parts, {
        actions,
        operation: "remove",
        ...(existing === undefined ? {} : { deletes: sha256Hex(existing) }),
      }),
    };
  });

const makePrivateDirectory = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.makeDirectory(path, { mode: 0o700, recursive: true }),
  ).pipe(Effect.mapError(fileFailed(`create ${path}`)));

/** The log exists and is private before the manager opens it, so the manager never picks its mode. */
const ensureLog = (path: string) =>
  makePrivateDirectory(dirname(path)).pipe(
    Effect.andThen(
      FileSystem.FileSystem.use((fileSystem) =>
        Effect.scoped(fileSystem.open(path, { flag: "a", mode: 0o600 })),
      ).pipe(Effect.mapError(fileFailed(`create ${path}`))),
    ),
  );

const removeFile = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) => fileSystem.remove(path)).pipe(
    Effect.mapError(fileFailed(`remove ${path}`)),
  );

const writeDefinition = (path: string, text: string) =>
  makePrivateDirectory(dirname(path)).pipe(
    Effect.andThen(
      replaceAtomically(path, text, 0o600).pipe(Effect.mapError(asFileFailure)),
    ),
  );

/** Writes the home's updater config where the home has none; a config a person wrote stays untouched. */
const writeConfigOnce = (agent: UpdaterAgent) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.writeFileString(agent.configPath, renderUpdaterConfig(agent), {
      flag: "wx",
      mode: 0o600,
    }),
  ).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "AlreadyExists",
      () => Effect.void,
    ),
    Effect.mapError(fileFailed(`create ${agent.configPath}`)),
  );

const STEPS = {
  delete: ({ service }: Parts) => removeFile(service.unitPath),
  deleteUpdater: ({ agent }: Parts) => removeFile(agent.unitPath),
  load: ({ service }: Parts, uid: number) =>
    ensureLog(service.logPath).pipe(
      Effect.andThen(load(targetOf(service, uid), service.unitPath)),
    ),
  loadUpdater: ({ agent }: Parts, uid: number) =>
    ensureLog(agent.logPath).pipe(
      Effect.andThen(load(agentTargetOf(agent, uid), agent.unitPath)),
    ),
  unload: ({ service }: Parts, uid: number) => unload(targetOf(service, uid)),
  unloadUpdater: ({ agent }: Parts, uid: number) =>
    unload(agentTargetOf(agent, uid)),
  write: ({ service }: Parts) =>
    writeDefinition(service.unitPath, renderDefinition(service)),
  writeUpdater: ({ agent }: Parts) =>
    makePrivateDirectory(dirname(agent.doorbellPath)).pipe(
      Effect.andThen(writeConfigOnce(agent)),
      Effect.andThen(
        writeDefinition(agent.unitPath, renderUpdaterDefinition(agent)),
      ),
    ),
} as const satisfies Record<
  ServiceAction,
  (parts: Parts, uid: number) => Effect.Effect<void, ServiceError, unknown>
>;

/**
 * Previews, or with a confirmation applies, one plan. Applying makes the plan
 * again from the machine's current state and refuses a digest bound to
 * another one. A plan with nothing to do changes nothing.
 */
const settle = (
  request: ServiceRequest,
  makePlan: typeof planInstall | typeof planRemove,
) =>
  Effect.gen(function* () {
    const { parts, plan } = yield* makePlan(request);
    const { confirmation, uid } = request;
    if (confirmation.kind === "none") return { applied: false, plan };
    if (confirmation.kind === "digest" && confirmation.digest !== plan.digest) {
      return yield* Effect.fail(
        refusal(
          "plan_changed",
          "The plan changed since it was previewed. Preview it again.",
        ),
      );
    }
    yield* Effect.forEach(plan.actions, (action) => STEPS[action](parts, uid), {
      discard: true,
    });
    return { applied: plan.actions.length > 0, plan } satisfies ServiceResult;
  });

/**
 * Installs the per-user background service of one profile: it writes the
 * definition and hands it to the service manager, which starts the Node now
 * and at each login. It replaces a definition Maia wrote with other pins,
 * never one another hand wrote, and a second run changes nothing.
 */
export const installService = (request: ServiceRequest) =>
  settle(request, planInstall);

/**
 * Stops the service and removes its definition. The Node's state, its log and
 * the installed versions stay, so `installService` brings it back.
 */
export const removeService = (request: ServiceRequest) =>
  settle(request, planRemove);

const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
);

/** The process a descriptor names, when the text is a descriptor a client accepts. */
const descriptorPid = (content: string): number | undefined => {
  const parsed = nodeApiConnectionDescriptorSchema.safeParse(
    Option.getOrUndefined(decodeJson(content)),
  );
  return parsed.success ? parsed.data.pid : undefined;
};

/**
 * Reads the descriptor where the service's Node publishes it: the folder the
 * Node, `maia` and the Desktop app each derive from the per-user temporary
 * directory, the user and the profile. It sends no request, so it repeats
 * the file's word and vouches for nothing.
 */
const readDescriptor = (request: ServiceHost & { readonly profile: string }) =>
  Effect.gen(function* () {
    const path = resolveLocalNodeProfileLocation({
      effectiveUserIdentity: String(request.uid),
      platform: "darwin",
      profile: request.profile,
      systemTemporaryDirectory: yield* requireTemporaryDirectory,
    }).connectionDescriptorPath;
    const content = Option.getOrUndefined(yield* readIfPresent(path));
    if (content === undefined) return { path, state: "absent" } as const;
    const pid = descriptorPid(content);
    return pid === undefined
      ? ({ path, state: "invalid" } as const)
      : ({ path, pid, state: "ready" } as const);
  });

/**
 * What the service manager says of a profile's service (loaded, running),
 * what the profile's connection descriptor says and the PATH the installed
 * definition pins, with where the parts are. None of it says the Node can
 * start a Session.
 */
export const showService = (
  request: ServiceHost & { readonly profile: string },
) =>
  Effect.gen(function* () {
    yield* requireSupported(request.platform);
    const service = userService(request);
    const state = yield* readState(targetOf(service, request.uid));
    const found = yield* readIfPresent(service.unitPath);
    const text = Option.getOrElse(found, () => "");
    const installed = text.includes(MANAGED_COMMENT);
    const pinnedPath = installed ? pinnedPathOf(text) : undefined;
    return {
      ...state,
      definitionPath: service.unitPath,
      descriptor: yield* readDescriptor(request),
      executable: service.entryPath,
      ...(Option.isSome(found) && !installed ? { foreign: true as const } : {}),
      installed,
      label: service.unitName,
      logPath: service.logPath,
      ...(pinnedPath === undefined ? {} : { pinnedPath }),
      profile: request.profile,
    } satisfies ServiceStatus;
  });

/** What a start found and did: whether Maia's definition is in place, and whether this start asked the manager to run it. */
export type ServiceStart = {
  readonly installed: boolean;
  readonly label: string;
  readonly started: boolean;
};

/**
 * Starts the profile's installed service through the service manager: loads
 * a definition the manager does not hold, or starts a loaded one whose
 * process does not run. Without Maia's definition it changes nothing, so the
 * caller may start the Node another way.
 */
export const startService = (
  request: ServiceHost & { readonly profile: string },
) =>
  Effect.gen(function* () {
    const { definitionPath, installed, label, loaded, running } =
      yield* showService(request);
    if (!installed || running) return { installed, label, started: false };
    const target = { label, uid: request.uid };
    yield* loaded ? kickstart(target) : load(target, definitionPath);
    return { installed, label, started: true } satisfies ServiceStart;
  });

/** A profile's service as the updater stops and restarts it: the Maia home, the profile and the signed-in user. */
export type ServiceNode = Pick<ServiceHost, "layout" | "uid" | "userHome"> & {
  readonly profile: string;
};

/** The target of the profile's service, once Maia's definition is in place; the updater acts on no other. */
const installedTarget = (node: ServiceNode) =>
  Effect.gen(function* () {
    const service = userService(node);
    const text = Option.getOrElse(
      yield* readIfPresent(service.unitPath),
      () => "",
    );
    if (!text.includes(MANAGED_COMMENT)) {
      return yield* Effect.fail(
        refusal(
          "service_missing",
          `Profile ${node.profile} has no background service, so the updater cannot stop or start its Node: run 'maia-node service install --profile ${node.profile}'.`,
        ),
      );
    }
    return {
      definitionPath: service.unitPath,
      target: targetOf(service, node.uid),
    };
  });

/** Fails unless Maia's definition of the profile's service is in place. */
export const requireService = (node: ServiceNode) =>
  Effect.asVoid(installedTarget(node));

/** What the manager says of the profile's service: loaded, running and its process. */
export const readServiceState = (node: ServiceNode) =>
  readState(targetOf(userService(node), node.uid));

/** Stops the profile's Node through the service manager and waits until it has stopped. */
export const stopService = (node: ServiceNode) =>
  Effect.gen(function* () {
    const { target } = yield* installedTarget(node);
    if ((yield* readState(target)).loaded) yield* unload(target);
  });

/**
 * Starts the profile's Node on the version selected now: a loaded service
 * restarts with `kickstart -k`, which stops a process it still runs; one the
 * manager does not hold loads and starts at once.
 */
export const restartService = (node: ServiceNode) =>
  Effect.gen(function* () {
    const { definitionPath, target } = yield* installedTarget(node);
    yield* (yield* readState(target)).loaded
      ? restart(target)
      : load(target, definitionPath);
  });
