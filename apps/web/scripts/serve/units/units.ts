import { execFile } from "node:child_process";

import { Context, Data, Effect, Layer } from "effect";

import type { Color } from "../forward/index.ts";

/** A `systemctl --user` call failed or ran out of time. The message holds systemctl's own first line, which names no secret. */
export class UnitError extends Data.TaggedError("UnitError")<{
  readonly message: string;
}> {}

type UnitCall = (color: Color) => Effect.Effect<void, UnitError>;

/** The calls of `Units`; `resetFailed` runs `systemctl reset-failed`. */
type Verb = "disable" | "enable" | "resetFailed" | "start" | "stop";

/** The systemd user units of the two colours, `maia-web@blue` and `maia-web@green`. */
export class Units extends Context.Service<
  Units,
  {
    readonly disable: UnitCall;
    readonly enable: UnitCall;
    /** Clears a failed state and the start-rate limit, so a colour that crashed can start again at once. */
    readonly resetFailed: UnitCall;
    readonly start: UnitCall;
    readonly stop: UnitCall;
  }
>()("maia/web/Units") {}

/** The longest each call may take. A stop waits for the unit's `TimeoutStopSec` (30 s). */
const LIMIT_MS: Readonly<Record<Verb, number>> = {
  disable: 10_000,
  enable: 10_000,
  resetFailed: 10_000,
  start: 10_000,
  stop: 35_000,
};

const SYSTEMCTL_VERB: Readonly<Record<Verb, string>> = {
  disable: "disable",
  enable: "enable",
  resetFailed: "reset-failed",
  start: "start",
  stop: "stop",
};

const firstLine = (text: string): string => text.trim().split("\n")[0] ?? "";

const systemctl =
  (call: Verb): UnitCall =>
  (color) =>
    Effect.callback((resume, signal) => {
      const unit = `maia-web@${color}.service`;
      const verb = SYSTEMCTL_VERB[call];
      execFile(
        "systemctl",
        ["--user", verb, unit],
        { killSignal: "SIGKILL", signal, timeout: LIMIT_MS[call] },
        (error, _output, errorOutput) => {
          if (error === null) {
            resume(Effect.void);
            return;
          }
          const detail = firstLine(errorOutput) || error.message;
          resume(
            Effect.fail(
              new UnitError({
                message: `systemctl --user ${verb} ${unit}: ${detail}`,
              }),
            ),
          );
        },
      );
    });

/** The units as systemd runs them for the operator account. Nothing here asks for more rights than that account has. */
export const systemdUnits = Layer.succeed(Units, {
  disable: systemctl("disable"),
  enable: systemctl("enable"),
  resetFailed: systemctl("resetFailed"),
  start: systemctl("start"),
  stop: systemctl("stop"),
});
