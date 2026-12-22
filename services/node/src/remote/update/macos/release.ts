import { shellQuote } from "@maiaos/sdk/node/effect";
import {
  Data,
  Duration,
  Effect,
  type FileSystem,
  Option,
  Schema,
} from "effect";

import { readSelection } from "../../../release/index.js";
import {
  readTemporaryDirectory,
  type ServiceError,
  type ServiceManager,
  type ServiceNode,
} from "../../../service/index.js";
import { RemoteCommand } from "../../command/index.js";
import {
  type DrainOptions,
  RemoteInstallError,
  type RemoteInstallErrorCode,
} from "../../install/index.js";

/**
 * A `local` updater Node on macOS: the Maia home whose launcher runs it, its
 * profile and the signed-in user whose launchd agent runs it.
 */
export type MacNode = ServiceNode;

/** What the updater gets on this machine's own world: every step goes through ports a test replaces. */
export type MacPlatform =
  FileSystem.FileSystem | RemoteCommand | ServiceManager;

/** A release step that may download and unpack a whole release. */
const RELEASE_DEADLINE = Duration.minutes(30);

/** How long a restarted Node gets to answer ready on its version, as on Linux. */
export const READY_DEADLINE = Duration.minutes(2);

export const READY_POLL = Duration.seconds(1);

const MESSAGE_LIMIT = 512;

/** The Node's newest journal events the crash watch reads: enough for 50 restarts. */
export const JOURNAL_EVENTS = 100;

export const NODE_SUBJECT = {
  aggregateId: "node",
  aggregateType: "node",
} as const;

/** The Node that answered ready after a start: the run's `ProcessInfo`. */
export type ProcessInfo = { readonly instanceId: string };

/** What an install gives back, as the run's `InstalledProcess`: after a restart while busy, the count of busy Sessions too. */
export type InstalledProcess = ProcessInfo & { readonly busySessions?: number };

/** What one install on a Mac needs besides the Node: the parts of the run's `StagedInstall` it reads. */
export type MacRelease = {
  readonly idleWait: Duration.Duration;
  readonly restartBusy: boolean;
  readonly version: string;
};

/** What the updater reads of a Node's hello: the version that serves it and the Node's process. */
export type MacNodeHello = {
  readonly status: {
    readonly instanceId: string;
    readonly lifecycle: string;
    readonly pid: number;
  };
  readonly version: string;
};

/** How the updater reaches a macOS Node: its bridge for its hello and its drain, its journal for crashes. A test replaces it. */
export type MacNodeAccess = {
  readonly drain: (
    node: MacNode,
    temporary: string,
    options: Pick<DrainOptions, "busyRestart" | "idleWait">,
  ) => Effect.Effect<void, RemoteInstallError, RemoteCommand>;
  readonly hello: (
    node: MacNode,
    temporary: string,
  ) => Effect.Effect<MacNodeHello, RemoteInstallError, RemoteCommand>;
  /** When the Node came up after a run that ended without a clean stop, in epoch milliseconds. */
  readonly uncleanStarts: (
    profile: string,
  ) => Effect.Effect<readonly number[], RemoteInstallError>;
};

export class NotReadyYet extends Data.TaggedError("NotReadyYet")<{
  readonly message: string;
}> {}

export const failure = (code: RemoteInstallErrorCode, message: string) =>
  new RemoteInstallError({ code, message });

/** A refusal of the service code changed nothing; a failed manager step may have. */
export const fromService = ({ message, reason }: ServiceError) =>
  failure(
    reason === "manager_failed" || reason === "file_failed"
      ? "step_failed"
      : "blocked",
    message,
  );

/** One command of the home's launcher, with the environment its Node runs with. */
export const scriptOf = (
  node: MacNode,
  temporary: string,
  words: readonly string[],
): string =>
  `exec ${[
    "/usr/bin/env",
    `TMPDIR=${temporary}`,
    `MAIA_HOME=${node.layout.root}`,
    `${node.layout.binDirectory}/maia-node`,
    ...words,
  ]
    .map(shellQuote)
    .join(" ")}`;

const decodeRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
  ),
);

/** What a failed `--json` command said, cut short and without control characters. */
const messageOf = (stderr: string): string => {
  const line = stderr.trim().split("\n")[0] ?? "";
  const said = Option.match(decodeRefusal(line), {
    onNone: () => line,
    onSome: ({ error }) => error.message,
  });
  return said.slice(0, MESSAGE_LIMIT).replaceAll(/\p{C}/gu, "�");
};

/** Runs one `maia-node release` command of the home and fails with what it said. */
export const releaseStep = (
  node: MacNode,
  temporary: string,
  words: readonly string[],
) =>
  Effect.gen(function* () {
    const command = yield* RemoteCommand;
    const named = `'maia-node release ${words.join(" ")}'`;
    const result = yield* command
      .run(scriptOf(node, temporary, ["release", ...words, "--json"]), {
        deadline: RELEASE_DEADLINE,
      })
      .pipe(
        Effect.mapError(({ message }) =>
          failure("step_failed", `${named} did not run: ${message}`),
        ),
      );
    if (result.exitCode !== 0) {
      return yield* Effect.fail(
        failure(
          "step_failed",
          `${named} failed (exit ${String(result.exitCode)}): ${messageOf(result.stderr)}`,
        ),
      );
    }
  });

/** The per-user temporary directory the service pins, where the Node publishes its connection. */
export const temporaryOf = readTemporaryDirectory.pipe(
  Effect.flatMap(
    Option.match({
      onNone: () =>
        Effect.fail(
          failure(
            "blocked",
            "The system named no per-user temporary directory, so the Node's connection cannot be found.",
          ),
        ),
      onSome: Effect.succeed,
    }),
  ),
);

/** The version the home selects for the profile; none before its first selection. */
export const selectedOnMac = (
  node: MacNode,
): Effect.Effect<
  string | undefined,
  RemoteInstallError,
  FileSystem.FileSystem
> =>
  readSelection(node.layout).pipe(
    Effect.mapError(({ message }) => failure("probe_failed", message)),
    Effect.flatMap((selection) =>
      selection === undefined || selection.profile === node.profile
        ? Effect.succeed(selection?.current)
        : Effect.fail(
            failure(
              "not_installed",
              `${node.layout.root} serves profile ${selection.profile}, not ${node.profile}.`,
            ),
          ),
    ),
  );

/** The Node a step acts on, and the temporary directory its service pins. */
export type MacStep = { readonly node: MacNode; readonly temporary: string };
