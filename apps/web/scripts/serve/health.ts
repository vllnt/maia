import { request } from "node:http";

import { Context, Data, Effect, Layer } from "effect";

import { LOOPBACK } from "./forward.ts";
import { acceptsConnections } from "./probe.ts";

/** A colour does not serve the app, or its port is not free. */
export class HealthError extends Data.TaggedError("HealthError")<{
  readonly message: string;
}> {}

/** What the swap asks of a colour's port. */
export class Health extends Context.Service<
  Health,
  {
    /** Succeeds once the app on the port answers its health route with 200. */
    readonly check: (port: number) => Effect.Effect<void, HealthError>;
    /** Succeeds while nothing takes a connection on the port, so a stranger's answer cannot pass as the app's. */
    readonly vacant: (port: number) => Effect.Effect<void, HealthError>;
  }
>()("maia/web/Health") {}

/**
 * The cheapest route that proves the app serves: the Sessions page, which
 * Next prerenders. It needs no Node, so a Node that is down never fails a swap.
 */
export const HEALTH_PATH = "/sessions";

/** How long one health request may take. */
const ATTEMPT_MS = 3000;

const check = (port: number): Effect.Effect<void, HealthError> =>
  Effect.callback((resume, signal) => {
    const fail = (message: string) => {
      resume(Effect.fail(new HealthError({ message })));
    };
    const attempt = request(
      {
        agent: false,
        host: LOOPBACK,
        method: "GET",
        path: HEALTH_PATH,
        port,
        signal,
        timeout: ATTEMPT_MS,
      },
      (answer) => {
        answer.resume();
        if (answer.statusCode === 200) resume(Effect.void);
        else fail(`${HEALTH_PATH} answered ${String(answer.statusCode)}`);
      },
    );
    attempt.on("timeout", () => {
      attempt.destroy();
      fail(`${HEALTH_PATH} did not answer in time`);
    });
    attempt.on("error", () => {
      fail(`nothing answers on port ${String(port)}`);
    });
    attempt.end();
  });

const vacant = (port: number): Effect.Effect<void, HealthError> =>
  acceptsConnections(port).pipe(
    Effect.flatMap((taken) =>
      taken
        ? Effect.fail(
            new HealthError({
              message: `port ${String(port)} is already in use`,
            }),
          )
        : Effect.void,
    ),
  );

/** The health check over HTTP on the loopback address. */
export const httpHealth = Layer.succeed(Health, { check, vacant });
