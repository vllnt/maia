import {
  MAX_REMOTE_NODE_WAIT_MS,
  REMOTE_NODE_PATH_PATTERN,
  type RemoteNodeRegisterPlan,
  remoteNodeRegisterPlanSchema,
} from "@maiaos/protocol";
import {
  type BridgeError,
  type BridgeHello,
  bridgeScript,
  NO_SSH_STDERR,
  openNodeBridge,
  readSshStderr,
  type SshStderrReader,
} from "@maiaos/sdk/node/effect";
import { Duration, Effect, Fiber, Stream } from "effect";
import type { ChildProcessHandle } from "effect/process/ChildProcessSpawner";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { RemoteCommand, type RemoteCommandError } from "../command/index.js";
import {
  DEFAULT_INSTALL_PROFILE,
  DEFAULT_INSTALL_ROOT,
  serviceLocation,
} from "../host/index.js";

/** The Node a register greets: a host, and its launcher once known. */
export type GreetingTarget = {
  readonly host: string;
  /** Absent: install's layout under the remote HOME, read once. */
  readonly launcherPath?: string;
  /** The profile the Node must greet as, when the caller named one. */
  readonly profile?: string;
};

type Launched = GreetingTarget & { readonly launcherPath: string };

/**
 * The HOME read and the greeting share this budget, so a preview answers
 * within one Node API request (5 s).
 */
const GREETING_DEADLINE = Duration.millis(MAX_REMOTE_NODE_WAIT_MS);
/** How long a failed bridge's ssh may take to finish printing why. */
const STDERR_GRACE = Duration.millis(500);

/** A Node that never greeted; install reports the same failures with this code. */
const transportFailed = (message: string, retryable = true) =>
  makeNodeRuntimeError("transport_failed", message, retryable);

/**
 * The refusal for ssh or a bridge that did not greet. ssh's text never
 * appears; a host key ssh does not trust names its remedy, since Maia never
 * trusts one on first use.
 */
const refusal = (
  host: string,
  reader: SshStderrReader,
  cause: string,
): NodeRuntimeError =>
  reader.failure?.kind === "host_key"
    ? transportFailed(
        `ssh does not trust the host key of ${host}, and Maia never trusts one on first use. Verify its fingerprint, add it with "ssh ${host}", then retry.`,
        false,
      )
    : transportFailed(
        `${cause}${reader.failure === undefined ? "" : ` ${reader.failure.message}`}`,
      );

/** The launcher install's default layout gives the profile under this HOME. */
const layoutLauncher = (home: string, profile: string): string =>
  serviceLocation({
    home,
    profile,
    root: DEFAULT_INSTALL_ROOT.replace(/^~/u, () => home),
  }).launcherPath;

/** The remote HOME, read once over the same ssh arguments as the bridge. */
const readHome = (
  host: string,
): Effect.Effect<string, NodeRuntimeError, RemoteCommand> =>
  Effect.flatMap(RemoteCommand, (command) =>
    command.run(`printf '%s\\n' "$HOME"`, { deadline: GREETING_DEADLINE }),
  ).pipe(
    Effect.mapError((error) =>
      transportFailed(`${host} did not answer: ${error.message}`),
    ),
    Effect.flatMap((result) =>
      result.exitCode === 0
        ? Effect.succeed(result.stdout.trim())
        : Effect.fail(
            refusal(
              host,
              readSshStderr(NO_SSH_STDERR, result.stderr),
              `Reading HOME on ${host} failed (exit ${String(result.exitCode)}).`,
            ),
          ),
    ),
  );

/** The launcher to greet: the one named, or install's layout under HOME. */
const launcherOf = (
  target: GreetingTarget,
): Effect.Effect<string, NodeRuntimeError, RemoteCommand> => {
  const { host, launcherPath, profile } = target;
  if (launcherPath !== undefined) return Effect.succeed(launcherPath);
  return Effect.flatMap(readHome(host), (home) =>
    REMOTE_NODE_PATH_PATTERN.test(home)
      ? Effect.succeed(layoutLauncher(home, profile ?? DEFAULT_INSTALL_PROFILE))
      : Effect.fail(
          transportFailed(
            `${host} has no plain absolute HOME; name the bridge launcher with --launcher.`,
            false,
          ),
        ),
  );
};

/** What a register records: the greeting, checked against the profile asked. */
const planOf = (
  target: Launched,
  hello: BridgeHello,
): Effect.Effect<RemoteNodeRegisterPlan, NodeRuntimeError> => {
  const plan = remoteNodeRegisterPlanSchema.safeParse({
    host: target.host,
    instanceId: hello.status.instanceId,
    launcherPath: target.launcherPath,
    maiaVersion: hello.version,
    profile: hello.status.profile,
  });
  if (!plan.success)
    return Effect.fail(
      transportFailed(
        `The Node on ${target.host} greets with a profile or version Maia cannot record.`,
        false,
      ),
    );
  return target.profile === undefined || plan.data.profile === target.profile
    ? Effect.succeed(plan.data)
    : Effect.fail(
        makeNodeRuntimeError(
          "profile_mismatch",
          `The Node on ${target.host} greets as profile ${plan.data.profile}, not ${target.profile}.`,
        ),
      );
};

/** Why a bridge did not greet; another bridge protocol names the launcher. */
const bridgeCause = (
  target: Launched,
  error: BridgeError | RemoteCommandError,
): string =>
  error._tag === "BridgeError" && error.reason === "protocol_invalid"
    ? `${target.launcherPath} on ${target.host} does not greet as a Maia Node this version reads.`
    : `The bridge on ${target.host} did not greet: ${error.message}`;

/** A bridge's ssh standard error, folded into the most specific failure. */
type StderrRead = { reader: SshStderrReader };

const readStderr = (opened: ChildProcessHandle, read: StderrRead) =>
  opened.stderr.pipe(
    Stream.decodeText(),
    Stream.runForEach((chunk) =>
      Effect.sync(() => {
        read.reader = readSshStderr(read.reader, chunk);
      }),
    ),
    Effect.ignore,
    Effect.forkScoped,
  );

/** Opens the bridge, reads the greeting and closes it. */
const greet = (
  target: Launched,
): Effect.Effect<RemoteNodeRegisterPlan, NodeRuntimeError, RemoteCommand> => {
  const read: StderrRead = { reader: NO_SSH_STDERR };
  return Effect.gen(function* () {
    const command = yield* RemoteCommand;
    const opened = yield* command.spawn(bridgeScript(target.launcherPath));
    const stderr = yield* readStderr(opened, read);
    return yield* openNodeBridge(opened, {
      helloDeadline: GREETING_DEADLINE,
    }).pipe(
      Effect.tapError(() =>
        Fiber.join(stderr).pipe(Effect.timeoutOption(STDERR_GRACE)),
      ),
    );
  }).pipe(
    Effect.scoped,
    Effect.mapError((error) =>
      refusal(target.host, read.reader, bridgeCause(target, error)),
    ),
    Effect.flatMap((bridge) => planOf(target, bridge.hello)),
  );
};

/**
 * Greets a running Node over the bridge `--node <name>` opens later: the same
 * ssh arguments (batch mode, strict host keys) and launcher script. Without a
 * launcher, it reads the remote HOME first and greets install's layout.
 */
export const greetRemoteNode = (
  target: GreetingTarget,
): Effect.Effect<RemoteNodeRegisterPlan, NodeRuntimeError, RemoteCommand> =>
  Effect.flatMap(launcherOf(target), (launcherPath) =>
    greet({ ...target, launcherPath }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: GREETING_DEADLINE,
      orElse: () =>
        Effect.fail(
          transportFailed(
            `${target.host} did not greet within ${String(Duration.toSeconds(GREETING_DEADLINE))} seconds.`,
          ),
        ),
    }),
  );
