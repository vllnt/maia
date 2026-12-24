import { createHash } from "node:crypto";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { AgentDefinitionResolver } from "../definition-resolver/index.js";

import {
  SHIPPED_AGENT_DEFINITIONS,
  SHIPPED_MAIA,
} from "./shipped-definitions.js";

it.effect("resolves ordinary Maia through the exact generic catalog", () =>
  Effect.gen(function* () {
    const resolver = yield* AgentDefinitionResolver;
    const snapshot = yield* resolver.resolve(SHIPPED_MAIA.reference);
    expect(snapshot).toEqual(SHIPPED_MAIA);
    expect(Object.isFrozen(snapshot.definition)).toBe(true);
    expect(Object.isFrozen(snapshot.definition.requestedOperationIds)).toBe(
      true,
    );
    expect(snapshot.definition.provenance.source.contentDigest).toBe(
      `sha256:${createHash("sha256").update(snapshot.definition.prompt, "utf8").digest("hex")}`,
    );
    expect(snapshot.definition.skillRefs).toEqual([]);
    expect(snapshot.definition.requestedOperationIds).toEqual([
      "session.list",
      "session.show",
      "turn.show",
      "voice.managed-turn.preview",
    ]);
    const error = yield* resolver
      .resolve({ ...SHIPPED_MAIA.reference, version: "2" })
      .pipe(Effect.flip);
    expect(error.code).toBe("resource_not_found");
  }).pipe(
    Effect.provide(AgentDefinitionResolver.layer(SHIPPED_AGENT_DEFINITIONS)),
  ),
);

it.effect("an explicitly empty catalog does not inherit shipped Maia", () =>
  Effect.gen(function* () {
    const resolver = yield* AgentDefinitionResolver;
    const error = yield* resolver
      .resolve(SHIPPED_MAIA.reference)
      .pipe(Effect.flip);
    expect(error.code).toBe("resource_not_found");
  }).pipe(Effect.provide(AgentDefinitionResolver.layer([]))),
);
