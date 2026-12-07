import { Duration, Effect, Option, Schema } from "effect";

import { MaiaClientError } from "../request/index.js";

import { bridgeClientError, shellBridgePolicy } from "./transport.js";

/**
 * The native names every shell answers: its ready command and the version of
 * its capabilities record. `owner` is how a shell that starts its own Node
 * names itself as that Node's owner. Desktop is the one shell that starts a
 * Node, so the tag keeps its name; the SDK reports it as `shell`.
 */
const HOST = {
  capabilitiesVersion: "maia.shell/capabilities/v1",
  owner: "desktop",
  readyCommand: "shell_ready",
} as const;

/** The shell's three boot commands and its capabilities read, as the host's `invoke` offers them; none takes a parameter. */
export type ShellLifecycleInvoke = (
  command:
    | "node_lifecycle_start"
    | "node_lifecycle_status"
    | "shell_capabilities"
    | typeof HOST.readyCommand,
) => Promise<unknown>;

/**
 * Why the shell has no usable Node. The union lists the reasons the shell
 * declares and stays open, so a reason a newer shell adds reaches the caller
 * unchanged. `invalid_response` and `unknown` are the SDK's own: the answer
 * was no lifecycle record, or the record gave no reason of 1 to 128
 * characters. `not_paired` is a shell that reaches a Node by pairing (a
 * phone) and holds no credential yet: the page offers pairing by code.
 */
export type ShellNodeLifecycleReason =
  | "executable_invalid"
  | "exited_after_ready"
  | "exited_before_ready"
  | "identity_mismatch"
  | "install_failed"
  | "invalid_response"
  | "node_not_running"
  | "not_paired"
  | "platform_unsupported"
  | "profile_invalid"
  | "readiness_invalid"
  | "readiness_timeout"
  | "spawn_failed"
  | "unknown"
  | (string & Record<never, never>);

/**
 * What the shell knows about the Node on its machine. `ready` comes from the
 * shell alone, which authenticated that Node: `owner` is `shell` when the
 * shell started it and stops it on exit, `external` when another process
 * did. A page never infers readiness. A `failed` or `unavailable` record
 * carries `profile` when the shell reported one of 1 to 128 characters and
 * none otherwise: an older shell sends none, and the SDK never invents one.
 */
export type ShellNodeLifecycle =
  | {
      readonly instanceId: string;
      readonly owner: "external" | "shell";
      readonly pid: number;
      readonly profile: string;
      readonly state: "ready";
    }
  | { readonly profile: string; readonly state: "starting" }
  | {
      readonly profile?: string;
      readonly reason: ShellNodeLifecycleReason;
      readonly state: "failed" | "unavailable";
    }
  | { readonly state: "detecting" };

const text = Schema.String.check(Schema.isBetweenLength(1, 128));

/** The largest process ID the shell can report: an unsigned 32-bit integer. */
const MAXIMUM_PID = 4_294_967_295;

/** The shell's tagged record. Decoding drops a field it does not list, so a newer shell may add one. */
const recordSchema = Schema.Union([
  Schema.Struct({ state: Schema.Literal("detecting") }),
  Schema.Struct({ profile: text, state: Schema.Literal("starting") }),
  Schema.Struct({
    instanceId: text,
    owner: Schema.Literals([HOST.owner, "external"]),
    pid: Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ maximum: MAXIMUM_PID, minimum: 0 }),
    ),
    profile: text,
    state: Schema.Literal("ready"),
  }),
  Schema.Struct({
    profile: Schema.optional(Schema.Unknown),
    reason: Schema.optional(Schema.Unknown),
    state: Schema.Literals(["failed", "unavailable"]),
  }),
]);

const decodeRecord = Schema.decodeUnknownOption(recordSchema);

/** A `failed` or `unavailable` record's `reason` or `profile`, read apart from the record: an unusable one never fails the record. */
const decodeText = Schema.decodeUnknownOption(text);

/**
 * The shell's answer as a lifecycle. Anything that is not a whole record is
 * `unavailable`, never `ready`: a `ready` lacking a field is no evidence.
 */
const lifecycleOf = (answer: unknown): ShellNodeLifecycle =>
  Option.match(decodeRecord(answer), {
    onNone: () => ({ reason: "invalid_response", state: "unavailable" }),
    onSome: (record): ShellNodeLifecycle => {
      if (record.state === "detecting" || record.state === "starting")
        return record;
      if (record.state === "ready")
        return {
          ...record,
          owner: record.owner === "external" ? "external" : "shell",
        };
      const stopped = {
        reason: Option.getOrElse(decodeText(record.reason), () => "unknown"),
        state: record.state,
      };
      return Option.match(decodeText(record.profile), {
        onNone: () => stopped,
        onSome: (profile) => ({ ...stopped, profile }),
      });
    },
  });

/**
 * Which Node service steps the shell can offer now. `nodeService` is true
 * when the shell ran the Node's own service check and got a whole answer;
 * `nodeServiceInstalled` is that answer, and false whenever `nodeService`
 * is. False means "not known to be available now", not "no service": the
 * shell also answers false while another check runs. `folderPicker` is
 * true when the shell offers its folder chooser (`folder_pick`); an older
 * shell sends no such field, which reads false. `pairing` is true when the
 * shell reaches a Node by a paired credential it keeps itself, pairs with
 * `shell_pair` (`pairShellNode`) and forgets that pairing with
 * `shell_unpair` (`unpairShellNode`). `secretEntry` is true when the
 * shell lets a person type a secret's value for its own machine's Node
 * (`secret.set.*`) and hides the value in its confirmation (D-356); an
 * older shell sends no such field, which reads false. `channel` is the release channel of the
 * shell's build (`stable`, `nightly` or `dev`); an older shell sends
 * none, and the page then reads it as Stable. `version` is the app's
 * version and `buildCommit` the commit its build records, as About shows
 * them; an older shell, or one whose value is unusable, sends none, and a
 * development build has no commit.
 */
export type ShellCapabilities = {
  readonly buildCommit?: string;
  readonly channel: ShellChannel;
  readonly editorOpen?: true;
  readonly folderPicker: boolean;
  readonly nodeService: boolean;
  readonly nodeServiceInstalled: boolean;
  readonly pairing: boolean;
  readonly secretEntry: boolean;
  readonly version?: string;
};

/** The release channel of a shell's build; the page badges every one but Stable. */
export type ShellChannel = "dev" | "nightly" | "stable";

/** Every capability absent: what a refused or unreadable answer reads as. */
const NONE: ShellCapabilities = {
  channel: "stable",
  folderPicker: false,
  nodeService: false,
  nodeServiceInstalled: false,
  pairing: false,
  secretEntry: false,
};

/**
 * The shell's capabilities record, version 1. `folderPicker`, `pairing` and
 * `secretEntry` are optional, absent meaning false; `channel` is optional, and absent or
 * a value this page does not know reads Stable, so it never costs the
 * other capabilities. Decoding drops a field it does not list, so a newer shell may add
 * one.
 */
const capabilitiesSchema = Schema.Struct({
  buildCommit: Schema.optional(Schema.Unknown),
  channel: Schema.optional(Schema.Unknown),
  editorOpen: Schema.optional(Schema.Boolean),
  folderPicker: Schema.optional(Schema.Boolean),
  nodeService: Schema.Boolean,
  nodeServiceInstalled: Schema.Boolean,
  pairing: Schema.optional(Schema.Boolean),
  schemaVersion: Schema.Literal(HOST.capabilitiesVersion),
  secretEntry: Schema.optional(Schema.Boolean),
  version: Schema.optional(Schema.Unknown),
});

/** A channel this page knows, else Stable. */
const channelOf = (value: unknown): ShellChannel =>
  value === "dev" || value === "nightly" ? value : "stable";

/** A full Git commit, as the shell's build records it. */
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/** The build's version and commit, each read apart: the page drops an unusable one, which never costs the record. */
const buildOf = (
  version: unknown,
  commit: unknown,
): Pick<ShellCapabilities, "buildCommit" | "version"> => ({
  ...Option.match(decodeText(version), {
    onNone: () => ({}),
    onSome: (value) => ({ version: value }),
  }),
  ...(typeof commit === "string" && COMMIT.test(commit)
    ? { buildCommit: commit }
    : {}),
});

const decodeCapabilities = Schema.decodeUnknownOption(capabilitiesSchema);

/**
 * The shell's answer as capabilities. Anything that is not the whole version
 * 1 record reads every capability false; so does a record that says
 * installed without a service the shell could check. A partial answer is no
 * evidence.
 */
const capabilitiesOf = (answer: unknown): ShellCapabilities =>
  Option.match(decodeCapabilities(answer), {
    onNone: () => NONE,
    onSome: ({
      buildCommit,
      channel,
      editorOpen,
      folderPicker,
      nodeService,
      nodeServiceInstalled,
      pairing,
      secretEntry,
      version,
    }) => ({
      ...buildOf(version, buildCommit),
      channel: channelOf(channel),
      ...(editorOpen === true ? { editorOpen: true as const } : {}),
      folderPicker: folderPicker === true,
      nodeService,
      nodeServiceInstalled: nodeService && nodeServiceInstalled,
      pairing: pairing === true,
      secretEntry: secretEntry === true,
    }),
  });

/** One boot command; the shell's refusal becomes the SDK's error. */
const call = (
  invoke: ShellLifecycleInvoke,
  command: Parameters<ShellLifecycleInvoke>[0],
) =>
  Effect.tryPromise({
    catch: bridgeClientError,
    try: () => invoke(command),
  });

/** How long the page waits on a quick shell command: the bridge's deadline, then its cancellation deadline. */
export const ANSWER_DEADLINE = Duration.sum(
  Duration.millis(shellBridgePolicy.deadlineMs),
  Duration.fromInputUnsafe(shellBridgePolicy.cancellationDeadline),
);

/** A boot command the shell answers at once or within its own short bound; a host that never settles fails as a transport failure. */
const answered = (
  invoke: ShellLifecycleInvoke,
  command: Parameters<ShellLifecycleInvoke>[0],
) =>
  Effect.timeoutOrElse(call(invoke, command), {
    duration: ANSWER_DEADLINE,
    orElse: () =>
      Effect.fail(
        new MaiaClientError(
          "transport_failure",
          "The shell did not answer the boot command.",
        ),
      ),
  });

/** The three boot calls and the capabilities read as Effect values; each Promise function below runs one once. */
export const shellLifecycle = {
  capabilities: (invoke: ShellLifecycleInvoke) =>
    Effect.map(answered(invoke, "shell_capabilities"), capabilitiesOf),
  read: (invoke: ShellLifecycleInvoke) =>
    Effect.map(answered(invoke, "node_lifecycle_status"), lifecycleOf),
  ready: (invoke: ShellLifecycleInvoke) =>
    Effect.flatMap(answered(invoke, HOST.readyCommand), (answer) =>
      answer === null
        ? Effect.void
        : Effect.fail(
            new MaiaClientError(
              "invalid_response",
              "The shell answered the ready report with a value.",
              { cause: answer },
            ),
          ),
    ),
  /** Not bounded here: the shell answers once its Node is ready or failed, which it bounds itself and may take far longer than a request. */
  start: (invoke: ShellLifecycleInvoke) =>
    Effect.map(call(invoke, "node_lifecycle_start"), lifecycleOf),
};

/**
 * Reads what the shell knows about its Node, through `node_lifecycle_status`.
 * The shell sends no event, so a page that waits for `ready` calls this
 * again. A refused call rejects with a `MaiaClientError`: `invalid_request`
 * when the shell denied this window or origin, `transport_failure` otherwise,
 * also when the host has not answered after 6 seconds.
 *
 * @param invoke - The host's command call.
 * @returns The shell's lifecycle record, decoded.
 * @example
 * const lifecycle = await readShellNodeLifecycle(invoke);
 */
export const readShellNodeLifecycle = (
  invoke: ShellLifecycleInvoke,
): Promise<ShellNodeLifecycle> =>
  Effect.runPromise(shellLifecycle.read(invoke));

/**
 * Asks the shell to start its Node, through `node_lifecycle_start`, and
 * answers the lifecycle the shell reports once it tried. It rejects as
 * `readShellNodeLifecycle` does, except that the page sets it no deadline:
 * the shell waits for its Node under a bound of its own.
 *
 * @param invoke - The host's command call.
 * @returns The shell's lifecycle record after the start, decoded.
 * @example
 * const lifecycle = await startShellNode(invoke);
 */
export const startShellNode = (
  invoke: ShellLifecycleInvoke,
): Promise<ShellNodeLifecycle> =>
  Effect.runPromise(shellLifecycle.start(invoke));

/**
 * Tells the shell that the page mounted. The shell records the report when
 * its launcher named a ready file, does nothing otherwise, and answers `null`
 * either way; any other answer rejects with `invalid_response`, and a
 * refusal or no answer after 6 seconds with `transport_failure`.
 *
 * @param invoke - The host's command call.
 * @returns Nothing, once the shell answered `null`.
 * @example
 * await reportShellReady(invoke);
 */
export const reportShellReady = (invoke: ShellLifecycleInvoke): Promise<void> =>
  Effect.runPromise(shellLifecycle.ready(invoke));

/**
 * Reads which Node service steps the shell can offer now, through
 * `shell_capabilities`, asking the shell once, with no retry and no cache.
 * False means "not known to be available now", not "no service": the shell
 * answers false whenever it could not finish its check, also while another
 * read runs, and the SDK reads every capability false from any answer that
 * is not the whole version 1 record. Read it at boot and after a service
 * step, never in a loop. It rejects as `readShellNodeLifecycle` does; a shell
 * without the command rejects too, which a caller treats like all false.
 *
 * @param invoke - The host's command call.
 * @returns The shell's capabilities, decoded.
 * @example
 * const { nodeService } = await readShellCapabilities(invoke);
 */
export const readShellCapabilities = (
  invoke: ShellLifecycleInvoke,
): Promise<ShellCapabilities> =>
  Effect.runPromise(shellLifecycle.capabilities(invoke));
