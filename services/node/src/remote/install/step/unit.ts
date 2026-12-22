import { shellQuote } from "@maiaos/sdk/node/effect";
import { Effect } from "effect";

import type { RemoteCommand } from "../../command/index.js";
import { keyValues, renderServiceStateScript } from "../../host/index.js";

import { RemoteInstallError } from "./error.js";
import { runStep } from "./runner.js";

export type ServiceState = {
  readonly activeState: string;
  readonly linger: string;
  readonly mainPid: number;
  readonly restarts: number;
  readonly unitFileState: string;
};

/**
 * The service state and systemd's `LoadState`, which tells a unit it does
 * not know (`not-found`) from one whose file it cannot read; both print an
 * empty `UnitFileState`.
 */
export const readUnitState = (unitName: string) =>
  runStep("Service state", renderServiceStateScript(unitName)).pipe(
    Effect.map((result) => {
      const values = keyValues(result.stdout);
      const state: ServiceState = {
        activeState: values.get("ActiveState") ?? "unknown",
        linger: values.get("linger") ?? "unknown",
        mainPid: Number(values.get("MainPID") ?? "0") || 0,
        restarts: Number(values.get("NRestarts") ?? "0") || 0,
        unitFileState: values.get("UnitFileState") ?? "unknown",
      };
      return { loadState: values.get("LoadState") ?? "unknown", state };
    }),
  );

export const readServiceState = (unitName: string) =>
  readUnitState(unitName).pipe(Effect.map(({ state }) => state));

/** The command that starts a unit, which a failed start prints for a person to run. */
export const unitStartCommand = (unitName: string): string =>
  `systemctl --user start ${shellQuote(unitName)}`;

/** Asks systemd to start the unit; a failure carries systemd's words. */
export const startUnit = (unitName: string) =>
  runStep("Service start", unitStartCommand(unitName));

/**
 * Whether systemd runs the unit now; a stopped unit has no Sessions to
 * protect. A state systemd did not report fails the step: Maia never treats
 * an unknown unit as stopped.
 */
export const unitIsActive = (
  unitName: string,
): Effect.Effect<boolean, RemoteInstallError, RemoteCommand> =>
  readServiceState(unitName).pipe(
    Effect.flatMap((state) =>
      state.activeState === "unknown"
        ? Effect.fail(
            new RemoteInstallError({
              code: "step_failed",
              message: `systemd did not report whether ${unitName} runs; Maia changed nothing.`,
              remedy: `systemctl --user status ${unitName} shows the state.`,
            }),
          )
        : Effect.succeed(state.activeState === "active"),
    ),
  );
