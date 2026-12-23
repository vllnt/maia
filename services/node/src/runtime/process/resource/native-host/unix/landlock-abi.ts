import { Clock, Context, Effect, Layer, Ref, Semaphore } from "effect";

import {
  type NativeProcessHostArtifactExpectation,
  openNativeProcessHostArtifact,
} from "../artifact/index.js";

import { probeHelperLandlockAbi } from "./posix-bootstrap.js";

/** The first Landlock ABI with signal and socket scopes (Linux 6.12). */
export const SCOPED_LANDLOCK_ABI = 6;
const PROBE_PATTERN = /^\d{1,3}\n$/u;

/**
 * Whether the kernel offers the Landlock scopes the Linux helper requires.
 * Below them the helper refuses every hard-contained launch with `landlock_unavailable`. A
 * probe that fails also reports unavailable and runs again after 30 seconds.
 */
export type LandlockScopedState = "landlock_scoped_unavailable" | "scoped";

/** The state a probe's output means. Anything but an ABI number fails closed. */
export const landlockScopedState = (output: string): LandlockScopedState =>
  PROBE_PATTERN.test(output) &&
  Number.parseInt(output, 10) >= SCOPED_LANDLOCK_ABI
    ? "scoped"
    : "landlock_scoped_unavailable";

/** One read of the helper: the state belongs to the kernel. */
const probe = (expectation: NativeProcessHostArtifactExpectation) =>
  openNativeProcessHostArtifact(expectation).pipe(
    Effect.flatMap((artifact) => probeHelperLandlockAbi(artifact)),
    Effect.scoped,
    Effect.map(landlockScopedState),
  );

/** After a failed probe, the cached failure answers reads for this long. */
const FAILURE_RETRY_MILLISECONDS = 30_000;

type Reading =
  | { readonly at: number; readonly kind: "failed" }
  | { readonly kind: "none" }
  | { readonly kind: "read"; readonly state: LandlockScopedState };

/**
 * Reports whether a Linux launch can get scoped containment, so Node status
 * never claims hard containment the helper would refuse. A successful read
 * stays cached. A failed or slow probe logs one warning and reports
 * unavailable; reads in the next 30 seconds reuse that answer, and one probe
 * runs at a time.
 */
export class LandlockAbi extends Context.Service<
  LandlockAbi,
  { readonly state: Effect.Effect<LandlockScopedState> }
>()("@maiaos/node/runtime/process/LandlockAbi") {}

const UNAVAILABLE: LandlockScopedState = "landlock_scoped_unavailable";

/** One probe: its answer, or the unavailable state after one warning. */
const warnedProbe = <TError>(
  probe: Effect.Effect<LandlockScopedState, TError>,
): Effect.Effect<Reading> =>
  probe.pipe(
    Effect.map((state): Reading => ({ kind: "read", state })),
    Effect.catchCause((cause) =>
      Effect.logWarning("The Landlock ABI probe failed.", cause).pipe(
        Effect.andThen(Clock.currentTimeMillis),
        Effect.map((at): Reading => ({ at, kind: "failed" })),
      ),
    ),
  );

/** The cache, retry window and single permit around one probe effect. */
export const makeLandlockAbiFrom = <TError>(
  probe: Effect.Effect<LandlockScopedState, TError>,
) =>
  Effect.gen(function* () {
    const kept = yield* Ref.make<Reading>({ kind: "none" });
    const permit = yield* Semaphore.make(1);
    const attempt = Effect.gen(function* () {
      const reading = yield* Ref.get(kept);
      if (reading.kind === "read") return reading.state;
      const now = yield* Clock.currentTimeMillis;
      if (
        reading.kind === "failed" &&
        now - reading.at < FAILURE_RETRY_MILLISECONDS
      ) {
        return UNAVAILABLE;
      }
      const next = yield* warnedProbe(probe);
      yield* Ref.set(kept, next);
      return next.kind === "read" ? next.state : UNAVAILABLE;
    });
    return LandlockAbi.of({ state: permit.withPermits(1)(attempt) });
  });

/** Asks the verified helper for its kernel's ABI on first read. */
export const landlockAbiLayer = (
  expectation: NativeProcessHostArtifactExpectation,
): Layer.Layer<LandlockAbi> =>
  Layer.effect(
    LandlockAbi,
    expectation.targetTriple.startsWith("linux-")
      ? makeLandlockAbiFrom(probe(expectation))
      : Effect.succeed(LandlockAbi.of({ state: Effect.succeed("scoped") })),
  );
