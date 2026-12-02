import { Effect, type FileSystem } from "effect";

import type { RemoteCommand } from "../remote/command/index.js";
import { unitNameFor } from "../remote/host/index.js";
import {
  readUnitState,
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
 * A user manager that did not answer (no user bus in an SSH login, say) may
 * still hold the unit, so the start fails closed: a caller that read it as no
 * service would start a second Node beside the unit.
 */
const unreadUnit = (label: string) =>
  new ServiceError({
    message: `The systemd user manager did not say whether ${label} is installed, so nothing was started. Start it by hand: ${unitStartCommand(label)}`,
    reason: "manager_failed",
  });

/**
 * Starts the Linux unit that `maia-node remote install --local` wrote for the
 * profile. An answer in which systemd does not know the unit
 * (`LoadState=not-found` with an empty `UnitFileState`) means no service. An
 * empty `UnitFileState` alone does not: systemd prints it too for a unit
 * whose file it cannot read. Every other read that names no unit file state
 * fails closed.
 */
const startSystemdUnit = (
  profile: string,
): Effect.Effect<MachineServiceStart, ServiceError, RemoteCommand> => {
  const label = unitNameFor(profile);
  return readUnitState(label).pipe(
    Effect.mapError(() => unreadUnit(label)),
    Effect.flatMap(({ loadState, state: { activeState, unitFileState } }) => {
      if (unitFileState === "" && loadState === "not-found")
        return Effect.succeed(systemdStart(label, false, false));
      if (unitFileState === "" || unitFileState === "unknown")
        return Effect.fail(unreadUnit(label));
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
