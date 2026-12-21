import { Effect, Option } from "effect";

import type { Fault } from "../../../connection";
import type { Followed, LiveSource } from "../../../host";

/** A read that has nothing to read: the record, transcript or settings of nothing open. */
export const NOTHING = Effect.succeed(Option.none());

/** `program`'s answer while `wanted` holds; nothing otherwise, so no read reaches the Node. */
export const readWhen = <TValue, TFailure, TContext>(
  wanted: boolean,
  program: Effect.Effect<TValue, TFailure, TContext>,
): Effect.Effect<Option.Option<TValue>, TFailure, TContext> =>
  wanted ? program.pipe(Effect.map(Option.some)) : NOTHING;

/** What a followed read of an optional value last answered; none before its first answer or after a failure. */
export const answerOf = <TValue>(
  followed: Followed<Option.Option<TValue>, Fault>,
): TValue | undefined =>
  followed.state.status === "ready"
    ? Option.getOrUndefined(followed.state.value)
    : undefined;

/** `source` read at its own pace while `wanted` holds; nothing otherwise, so the read never reaches the Node. */
export const readingWhen = <TValue>(
  source: LiveSource<TValue, Fault>,
  wanted: boolean,
): LiveSource<Option.Option<TValue>, Fault> => ({
  ...source,
  read: readWhen(wanted, source.read),
});
