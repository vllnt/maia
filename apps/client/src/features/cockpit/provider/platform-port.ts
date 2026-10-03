import type { CockpitClient, CockpitError } from "@maiaos/client-core/cockpit";
import type { NodeChanges } from "@maiaos/client-core/presentation";
import type { SessionAttach } from "@maiaos/client-core/session-view";
import type { Effect, Layer } from "effect";

/** One Node's SDK client, change feed and optional live Session stream. */
export type NodePlatform = {
  readonly attach?: SessionAttach;
  readonly changes: Layer.Layer<NodeChanges>;
  readonly client: CockpitClient;
  readonly instance: Effect.Effect<string, CockpitError>;
};

/** The local Node and registered remote Nodes, each with its own transport. */
export type CockpitPlatform =
  | (NodePlatform & {
      readonly availability: "desktop-local";
      readonly remote: (name: string) => NodePlatform;
    })
  | { readonly availability: "unavailable" };
