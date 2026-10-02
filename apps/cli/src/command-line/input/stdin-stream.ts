import type * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

/** Folds every chunk of `input` with an effectful step; a stream failure is a defect. */
export const foldStream = <TChunk, TState, TError>(
  input: Stream.Stream<TChunk, unknown>,
  initial: () => TState,
  step: (state: TState, chunk: TChunk) => Effect.Effect<TState, TError>,
): Effect.Effect<TState, TError> =>
  input.pipe(Stream.orDie, Stream.runFoldEffect(initial, step));
