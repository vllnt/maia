import { Effect, type FileSystem, Option } from "effect";

import type { RemoteCommand } from "../remote/command/index.js";
import { unitNameFor } from "../remote/host/index.js";
import {
  readServiceState,
  startUnit,
  unitStartCommand,
} from "../remote/install/index.js";
import {
  ServiceError,
  type ServiceHost,
  type ServiceManager,
  type ServiceStart,
  startService,
} from "../service/index.js";

/** Which service manager holds the profile's Node on this machine, if any. */
export type ServiceManagerName = "launchd" | "none" | "systemd";

/** What `maia-node service start` found and did. */
export type MachineServiceStart = ServiceStart & {
  readonly manager: ServiceManagerName;
};

/** The unit states in which systemd already runs the Node, or is bringing it up. */
const RUNNING_UNIT_STATES: ReadonlySet<string> = new Set([
  "activating",
  "active",
  "reloading",
]);

const systemdStart = (
  label: string,
  installed: boolean,
  started: boolean,
): MachineServiceStart => ({
  installed,
  label,
  manager: installed ? "systemd" : "none",
  started,
});

/** Starts a unit systemd knows and does not run; a refusal names the command to run by hand. */
const startKnownUnit = (label: string) =>
  startUnit(label).pipe(
    Effect.as(systemdStart(label, true, true)),
    Effect.mapError(
      ({ message }) =>
        new ServiceError({
          message: `${message} Start it by hand: ${unitStartCommand(label)}`,
          reason: "manager_failed",
        }),
    ),
  );

/**
 * Starts the Linux unit that `maia-node remote install --local` wrote for the
 * profile. A user manager that cannot answer holds no unit this command could
 * start, so it counts as no service; a unit file systemd does not know is no
 * service either.
 */
const startSystemdUnit = (
  profile: string,
): Effect.Effect<MachineServiceStart, ServiceError, RemoteCommand> => {
  const label = unitNameFor(profile);
  return readServiceState(label).pipe(
    Effect.option,
    Effect.flatMap((found) => {
      if (Option.isNone(found))
        return Effect.succeed(systemdStart(label, false, false));
      const { activeState, unitFileState } = found.value;
      if (unitFileState === "" || unitFileState === "unknown")
        return Effect.succeed(systemdStart(label, false, false));
      return RUNNING_UNIT_STATES.has(activeState)
        ? Effect.succeed(systemdStart(label, true, false))
        : startKnownUnit(label);
    }),
  );
};

/**
 * Starts the profile's background service on this machine through its
 * service manager: launchd on macOS, the systemd user manager on Linux. With
 * no service installed it changes nothing and says so, so the caller may
 * start the Node itself.
 */
export const startMachineService = (
  request: ServiceHost & { readonly profile: string },
): Effect.Effect<
  MachineServiceStart,
  ServiceError,
  FileSystem.FileSystem | RemoteCommand | ServiceManager
> => {
  if (request.platform === "darwin")
    return Effect.map(startService(request), (start): MachineServiceStart => ({
      ...start,
      manager: start.installed ? "launchd" : "none",
    }));
  if (request.platform === "linux") return startSystemdUnit(request.profile);
  return Effect.succeed<MachineServiceStart>({
    installed: false,
    label: "",
    manager: "none",
    started: false,
  });
};
