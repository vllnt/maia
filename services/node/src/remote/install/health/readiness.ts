import { type BridgeHello, openNodeBridge } from "@maiaos/sdk/node/effect";
import { Data, Duration, Effect, Schedule } from "effect";

import { RemoteCommand, sshDestination } from "../../command/index.js";
import {
  renderBridgeScript,
  type ServiceDefinition,
} from "../../host/index.js";
import {
  readServiceState,
  RemoteInstallError,
  type ServiceState,
} from "../step/index.js";

const READY_DEADLINE = Duration.seconds(90);

export class NotReadyYet extends Data.TaggedError("NotReadyYet")<{
  readonly message: string;
}> {}

/**
 * A readiness failure that names the command showing why. The Node's journal
 * can carry credentials, so Maia never reads it; the operator runs it.
 */
const unitFailure = (unitName: string, problem: string) =>
  Effect.flatMap(RemoteCommand, (command) => {
    const journal = `journalctl --user -u ${unitName} -n 50`;
    const destination = sshDestination(command.target);
    return Effect.fail(
      new RemoteInstallError({
        code: "not_ready",
        detail: `Inspect it with: ${destination === undefined ? journal : `ssh ${destination} ${journal}`}`,
        message: `${unitName} ${problem}`,
      }),
    );
  });

const notReady = (error: { readonly message: string }) =>
  new NotReadyYet({ message: error.message });

/** Opens the bridge through the launcher and returns its ready frame. */
const greet = (launcherPath: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const command = yield* RemoteCommand;
      const handle = yield* command
        .spawn(renderBridgeScript(launcherPath))
        .pipe(Effect.mapError(notReady));
      const bridge = yield* openNodeBridge(handle).pipe(
        Effect.mapError(notReady),
      );
      return bridge.hello;
    }),
  );

export type ReadyReport = {
  readonly hello: BridgeHello;
  readonly service: ServiceState;
};

const attemptReady = (service: ServiceDefinition, version: string) =>
  Effect.gen(function* () {
    const state = yield* readServiceState(service.unitName);
    if (state.activeState === "failed") {
      return yield* unitFailure(service.unitName, "failed to start.");
    }
    if (state.activeState !== "active" || state.mainPid === 0) {
      return yield* Effect.fail(
        notReady({ message: `${service.unitName} is not active yet.` }),
      );
    }
    const hello = yield* greet(service.launcherPath);
    if (hello.version !== version) {
      return yield* Effect.fail(
        new RemoteInstallError({
          code: "not_ready",
          message: `The bridge does not serve maia-node ${version}.`,
        }),
      );
    }
    return hello.status.pid === state.mainPid &&
      hello.status.lifecycle === "ready"
      ? { hello, service: state }
      : yield* Effect.fail(
          notReady({
            message: "The answering Node is not the unit's process.",
          }),
        );
  });

const requireHardContainment = (report: ReadyReport) => {
  const mode = report.hello.status.processResources.capability.mode;
  return mode === "hard_containment"
    ? Effect.succeed(report)
    : Effect.fail(
        new RemoteInstallError({
          code: "not_ready",
          message: `The Node runs but reports ${mode} process containment, not hard containment.`,
        }),
      );
};

/**
 * A Node that runs but would not start again after a reboot: the unit is not
 * enabled, or the user's services stop at logout (no linger). The host keeps
 * the new release, so this is not a reason to roll back.
 */
export const rebootProblem = (
  service: ServiceState,
  unitName: string,
): undefined | { readonly message: string; readonly remedy: string } => {
  if (service.unitFileState !== "enabled") {
    return {
      message: `The unit file state is ${service.unitFileState}, not enabled, so the Node does not start at boot.`,
      remedy: `Enable the unit persistently on the host with \`systemctl --user enable ${unitName}\`, then run the install again.`,
    };
  }
  return service.linger === "yes"
    ? undefined
    : {
        message:
          "Linger is off for this user, so its services stop at logout and do not start at boot.",
        remedy:
          'Enable linger once as an administrator with `sudo loginctl enable-linger "$USER"`, then run the install again.',
      };
};

const requireRebootSurvival = (unitName: string) => (report: ReadyReport) => {
  const problem = rebootProblem(report.service, unitName);
  return problem === undefined
    ? Effect.succeed(report)
    : Effect.fail(
        new RemoteInstallError({
          code: "reboot_unsafe",
          message: `The Node runs but would not survive a reboot. ${problem.message}`,
          remedy: problem.remedy,
        }),
      );
};

/**
 * Waits until systemd reports the unit active and the Node that answers
 * node.status through the SSH bridge is that unit's main process, ready and
 * under hard containment, with a bridge of the expected maia-node version.
 */
export const awaitNodeReady = (
  service: ServiceDefinition,
  version: string,
): Effect.Effect<ReadyReport, RemoteInstallError, RemoteCommand> =>
  attemptReady(service, version).pipe(
    Effect.retry({
      schedule: Schedule.spaced(Duration.seconds(1)),
      while: (error) => error._tag === "NotReadyYet",
    }),
    Effect.catchTag("NotReadyYet", (error) =>
      Effect.fail(
        new RemoteInstallError({ code: "not_ready", message: error.message }),
      ),
    ),
    Effect.timeoutOrElse({
      duration: READY_DEADLINE,
      orElse: () =>
        unitFailure(
          service.unitName,
          `did not become ready within ${Duration.format(READY_DEADLINE)}.`,
        ),
    }),
    Effect.flatMap(requireHardContainment),
    Effect.flatMap(requireRebootSurvival(service.unitName)),
  );
