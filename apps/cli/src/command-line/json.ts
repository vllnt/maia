import * as Effect from "effect/Effect";

/**
 * The decoder loads with the first decode. The command-line scope is on the
 * startup path, and evaluating Effect Schema there would cost every
 * invocation, `help` and `version` included, about 15 ms.
 */
const loadDecoder = () => import("./json-decoder.js");

/** JSON text as an unknown value; malformed text fails with `failure()`. */
export const decodeJsonText = <TError>(
  text: string,
  failure: () => TError,
): Effect.Effect<unknown, TError> =>
  Effect.promise(loadDecoder).pipe(
    Effect.flatMap((decoder) => decoder.decodeJson(text)),
    Effect.mapError(failure),
  );
