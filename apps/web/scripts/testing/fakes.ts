import { Effect, Layer } from "effect";

import type { Color } from "../serve/forward/index.ts";
import { Health, HealthError } from "../serve/state/index.ts";
import { UnitError, Units } from "../serve/units/index.ts";

/** One unit call as the fake records it, such as `start green`. */
export type UnitCall =
  `${"disable" | "enable" | "resetFailed" | "start" | "stop"} ${Color}`;

/** Units that record their calls and fail the calls named in `failing`. */
export const fakeUnits = (failing: readonly UnitCall[] = []) => {
  const calls: UnitCall[] = [];
  const unit =
    (verb: "disable" | "enable" | "resetFailed" | "start" | "stop") =>
    (color: Color) =>
      Effect.suspend(() => {
        const call: UnitCall = `${verb} ${color}`;
        calls.push(call);
        return failing.includes(call)
          ? Effect.fail(new UnitError({ message: `${call} failed` }))
          : Effect.void;
      });
  return {
    calls,
    layer: Layer.succeed(Units, {
      disable: unit("disable"),
      enable: unit("enable"),
      resetFailed: unit("resetFailed"),
      start: unit("start"),
      stop: unit("stop"),
    }),
  };
};

type FakeHealthOptions = {
  /** The health check of a port; every port passes by default. */
  readonly check?: (port: number) => Effect.Effect<void, HealthError>;
  /** Ports that already take a connection. */
  readonly taken?: readonly number[];
};

/** A health check that asks no server. */
export const fakeHealth = (options: FakeHealthOptions = {}) =>
  Layer.succeed(Health, {
    check: options.check ?? (() => Effect.void),
    vacant: (port) =>
      options.taken?.includes(port) === true
        ? Effect.fail(
            new HealthError({ message: `port ${String(port)} is in use` }),
          )
        : Effect.void,
  });

/** A health check that fails `count` times and then passes. */
export const failingFirst = (count: number) => {
  const attempts = { made: 0 };
  return (): Effect.Effect<void, HealthError> =>
    Effect.suspend(() => {
      attempts.made += 1;
      return attempts.made > count
        ? Effect.void
        : Effect.fail(new HealthError({ message: "not yet" }));
    });
};
