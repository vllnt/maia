import type { CockpitClient, CockpitError } from "@maiaos/client-core/cockpit";
import type { NodeChanges } from "@maiaos/client-core/presentation";
import type { Effect, Layer } from "effect";

/**
 * What a platform gives the cockpit: the SDK client over its reviewed
 * transport, the answering Node instance and its change feed. A platform
 * without them reports `unavailable`; the cockpit never falls back to
 * sample data.
 */
export type CockpitPlatform =
  | {
      readonly availability: "desktop-local";
      readonly changes: Layer.Layer<NodeChanges>;
      readonly client: CockpitClient;
      readonly instance: Effect.Effect<string, CockpitError>;
    }
  | { readonly availability: "unavailable" };
