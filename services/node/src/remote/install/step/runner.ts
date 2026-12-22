import {
  describeSshFailure,
  SSH_FAILURE_EXIT_CODE,
} from "@maiaos/sdk/node/effect";
import { Duration, Effect } from "effect";

import {
  RemoteCommand,
  type RemoteCommandError,
  type RemoteRunOptions,
  type RemoteScriptResult,
  sshDestination,
} from "../../command/index.js";
import {
  type ExecutableOverrides,
  type HostFacts,
  type InstallLock,
  parseProbeOutput,
  refusalReason,
  renderLockScript,
  renderProbeScript,
  renderUnlockScript,
  type RootSpec,
  scriptNonce,
  unitNameFor,
} from "../../host/index.js";

import { RemoteInstallError } from "./error.js";

/**
 * Every value a step printed for a repeated key, such as `removed`, that the
 * plan named; the filter ignores any other text from the host.
 */
export const listedValues = (
  stdout: string,
  key: string,
  allowed: ReadonlySet<string>,
): readonly string[] =>
  stdout
    .split("\n")
    .filter((line) => line.startsWith(`${key}=`))
    .map((line) => line.slice(key.length + 1))
    .filter((value) => allowed.has(value));

const commandFailure = (step: string) => (error: RemoteCommandError) =>
  new RemoteInstallError({
    code: "step_failed",
    message: `${step}: ${error.message}`,
  });

/** What the operator does about a host key that ssh refuses, which Maia never accepts on first use. */
const hostKeyRemedy = (target: string): string => {
  const destination = sshDestination(target);
  return destination === undefined
    ? ""
    : ` Verify its fingerprint, add it with "ssh ${destination}", then retry.`;
};

const UNEXPLAINED = "The remote command failed; its own output is not shown.";

/**
 * A step that exited non-zero. The report quotes nothing the remote printed:
 * ssh, a proxy, the login shell and every command the script ran share
 * standard error and can echo a path or a token. A refusing Maia script names
 * its reason by ID and Maia words it; exit 255 (ssh failing, or a command that
 * exits so) gets a fixed sentence for the failure it names; any other
 * failure says the command failed.
 */
const stepFailure = (
  step: string,
  target: string,
  result: RemoteScriptResult,
): RemoteInstallError => {
  const failed = `${step} failed on ${target} (exit ${String(result.exitCode)}).`;
  const reason = refusalReason(result.exitCode, result.stderr);
  if (reason !== undefined)
    return new RemoteInstallError({
      code: "step_failed",
      detail: reason,
      message: failed,
    });
  if (result.exitCode !== SSH_FAILURE_EXIT_CODE)
    return new RemoteInstallError({
      code: "step_failed",
      message: `${failed} ${UNEXPLAINED}`,
    });
  const cause = describeSshFailure(result.stderr);
  return new RemoteInstallError({
    code: "step_failed",
    message: `${failed} ${cause.message}${cause.kind === "host_key" ? hostKeyRemedy(target) : ""}`,
  });
};

/** Runs one remote step and fails with its diagnostics on a non-zero exit. */
export const runStep = (
  step: string,
  script: string,
  options?: RemoteRunOptions,
): Effect.Effect<RemoteScriptResult, RemoteInstallError, RemoteCommand> =>
  Effect.gen(function* () {
    const command = yield* RemoteCommand;
    const result = yield* command
      .run(script, options)
      .pipe(Effect.mapError(commandFailure(step)));
    return result.exitCode === 0
      ? result
      : yield* Effect.fail(stepFailure(step, command.target, result));
  });

/** The probe never creates or changes anything on the host. */
export const probeHost = (input: {
  readonly executables?: ExecutableOverrides;
  readonly profile: string;
  readonly root: RootSpec;
}): Effect.Effect<HostFacts, RemoteInstallError, RemoteCommand> =>
  runStep(
    "Probe",
    renderProbeScript({
      ...(input.executables === undefined
        ? {}
        : { executables: input.executables }),
      root: input.root,
      unit: unitNameFor(input.profile),
    }),
    { deadline: Duration.seconds(60) },
  ).pipe(
    Effect.flatMap((result) => {
      const parsed = parseProbeOutput(result.stdout);
      return parsed.ok
        ? Effect.succeed(parsed.facts)
        : Effect.fail(
            new RemoteInstallError({
              code: "probe_failed",
              message: parsed.message,
            }),
          );
    }),
  );

/**
 * Runs `use` while holding the root's install lock under a fresh nonce,
 * which every locked step checks. Taking the lock fails when `install.json`
 * is no longer what the probe read. The nonce-checked unlock step runs after
 * every attempt, so it also frees a lock whose step outcome is unknown (a
 * dropped SSH connection, a deadline); it never touches another caller's
 * lock.
 */
export const withInstallLock = <TValue, TError, TContext>(
  lock: InstallLock & { readonly root: string },
  use: (nonce: string) => Effect.Effect<TValue, TError, TContext>,
): Effect.Effect<
  TValue,
  RemoteInstallError | TError,
  RemoteCommand | TContext
> =>
  scriptNonce.pipe(
    Effect.flatMap((nonce) =>
      Effect.uninterruptible(
        runStep("Lock", renderLockScript({ ...lock, nonce })),
      ).pipe(
        Effect.andThen(use(nonce)),
        Effect.ensuring(
          runStep(
            "Unlock",
            renderUnlockScript({ nonce, root: lock.root }),
          ).pipe(Effect.ignore),
        ),
      ),
    ),
  );
