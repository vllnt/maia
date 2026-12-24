import { createHash } from "node:crypto";

import {
  type AgentDefinitionReference,
  agentDefinitionReferenceSchema,
  type AgentDefinitionSnapshot,
  agentDefinitionSnapshotSchema,
  encodeAgentDefinition,
} from "@maiaos/protocol/agent-definition";
import { agentExposureOf } from "@maiaos/protocol/feature-registry";
import { Context, Effect, Layer } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

// One explicitly supplied collection; no discovery, defaults, or registration.
const MAX_DEFINITIONS = 32;
const invalid = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "Agent definition input is invalid.",
  );

const immutableSnapshot = (
  snapshot: AgentDefinitionSnapshot,
): AgentDefinitionSnapshot => {
  const definition = snapshot.definition;
  Object.freeze(definition.provenance.source);
  Object.freeze(definition.provenance);
  definition.skillRefs.forEach(Object.freeze);
  Object.freeze(definition.skillRefs);
  Object.freeze(definition.requestedOperationIds);
  Object.freeze(definition);
  Object.freeze(snapshot.reference);
  return Object.freeze(snapshot);
};

const admitRequests = (snapshot: AgentDefinitionSnapshot) => {
  const ineligible = snapshot.definition.requestedOperationIds.find(
    (method) => agentExposureOf(method).access !== "eligible",
  );
  return ineligible === undefined
    ? Effect.succeed(snapshot)
    : Effect.fail(
        makeNodeRuntimeError(
          "resource_not_found",
          `Requested operation ${ineligible} is not eligible for Agent definitions (${agentExposureOf(ineligible).access}).`,
        ),
      );
};

const verify = (
  input: unknown,
): Effect.Effect<AgentDefinitionSnapshot, NodeRuntimeError> =>
  Effect.try({
    catch: invalid,
    try: () => {
      // The protocol facade invokes the strict Effect Schema decoder. Decode
      // before encoding/cloning to reject unknown authority fields.
      const parsed = agentDefinitionSnapshotSchema.parse(input);
      const canonical = encodeAgentDefinition(parsed.definition);
      const contentDigest = `sha256:${createHash("sha256").update(canonical, "utf8").digest("hex")}`;
      if (contentDigest !== parsed.reference.contentDigest) throw invalid();
      return immutableSnapshot({
        definition: JSON.parse(
          canonical,
        ) as AgentDefinitionSnapshot["definition"],
        reference: { ...parsed.reference },
      });
    },
  }).pipe(Effect.flatMap(admitRequests));

const resolveSnapshot = (
  snapshots: readonly AgentDefinitionSnapshot[],
  input: AgentDefinitionReference,
) =>
  Effect.try({
    catch: invalid,
    try: () => agentDefinitionReferenceSchema.parse(input),
  }).pipe(
    Effect.flatMap((reference) => {
      const snapshot = snapshots.find(
        ({ reference: candidate }) =>
          candidate.key === reference.key &&
          candidate.version === reference.version &&
          candidate.contentDigest === reference.contentDigest,
      );
      return snapshot
        ? Effect.succeed(snapshot)
        : Effect.fail(
            makeNodeRuntimeError(
              "resource_not_found",
              "Exact Agent definition reference is unavailable.",
            ),
          );
    }),
  );

const prepare = (entries: readonly AgentDefinitionSnapshot[]) =>
  Effect.suspend(() => {
    if (!Array.isArray(entries) || entries.length > MAX_DEFINITIONS) {
      return Effect.fail(invalid());
    }
    return Effect.forEach(entries, verify).pipe(
      Effect.flatMap((snapshots) => {
        const identities = snapshots.map(({ reference }) =>
          JSON.stringify([reference.key, reference.version]),
        );
        return new Set(identities).size === snapshots.length
          ? Effect.succeed(snapshots)
          : Effect.fail(
              makeNodeRuntimeError(
                "configuration_conflict",
                "Duplicate Agent definition key and version.",
              ),
            );
      }),
    );
  });

export class AgentDefinitionResolver extends Context.Service<
  AgentDefinitionResolver,
  {
    readonly resolve: (
      reference: AgentDefinitionReference,
    ) => Effect.Effect<AgentDefinitionSnapshot, NodeRuntimeError>;
  }
>()("@maiaos/node/agent/AgentDefinitionResolver") {
  static readonly layer = (entries: readonly AgentDefinitionSnapshot[]) =>
    Layer.effect(
      AgentDefinitionResolver,
      prepare(entries).pipe(
        Effect.map((snapshots) =>
          AgentDefinitionResolver.of({
            resolve: Effect.fn("AgentDefinitionResolver.resolve")((input) =>
              resolveSnapshot(snapshots, input),
            ),
          }),
        ),
      ),
    );
}
