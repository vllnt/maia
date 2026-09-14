import { createHash } from "node:crypto";

import { it } from "@effect/vitest";
import {
  AGENT_DEFINITION_SCHEMA_VERSION,
  AGENT_REQUEST_OPERATION_IDS,
  type AgentDefinition,
  type AgentDefinitionReference,
  type AgentDefinitionSnapshot,
  encodeAgentDefinition,
  LOCAL_NODE_METHOD_EXPOSURE,
} from "@maiaos/protocol/agent-definition";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { AgentDefinitionResolver } from "./definition-resolver.js";

const source = {
  contentDigest: `sha256:${"a".repeat(64)}`,
  key: "source",
  version: "1",
};
const definition: AgentDefinition = {
  key: "research",
  name: "Research",
  prompt: "Read carefully.\n café",
  provenance: { kind: "distribution", source },
  requestedOperationIds: ["session.show", "node.status"],
  schemaVersion: AGENT_DEFINITION_SCHEMA_VERSION,
  skillRefs: [{ ...source, key: "review" }],
  version: "1",
};
const pin = (value: AgentDefinition): AgentDefinitionSnapshot => ({
  definition: value,
  reference: {
    contentDigest: `sha256:${createHash("sha256").update(encodeAgentDefinition(value), "utf8").digest("hex")}`,
    key: value.key,
    version: value.version,
  },
});
const fixture = pin(definition);
const resolve = (
  entries: readonly AgentDefinitionSnapshot[],
  reference: AgentDefinitionReference,
) =>
  Effect.gen(function* () {
    const resolver = yield* AgentDefinitionResolver;
    return yield* resolver.resolve(reference);
  }).pipe(Effect.provide(AgentDefinitionResolver.layer(entries)));
const invalidEntries = (entries: unknown) =>
  resolve(
    entries as readonly AgentDefinitionSnapshot[],
    fixture.reference,
  ).pipe(Effect.flip);

describe("explicit Agent definition resolver", () => {
  it.effect("uses the same eligible catalog for two ordinary definitions", () =>
    Effect.gen(function* () {
      const entries = ["reader", "writer"].map((key) =>
        pin({
          ...definition,
          key,
          requestedOperationIds: [...AGENT_REQUEST_OPERATION_IDS],
        }),
      );
      yield* Effect.forEach(entries, (entry) =>
        Effect.gen(function* () {
          expect(yield* resolve(entries, entry.reference)).toEqual(entry);
        }),
      );
    }),
  );

  it.effect(
    "rejects every unsupported and human-only authored request at admission",
    () =>
      Effect.gen(function* () {
        yield* Effect.forEach(
          Object.entries(LOCAL_NODE_METHOD_EXPOSURE),
          ([method, eligibility]) =>
            Effect.gen(function* () {
              if (eligibility === "eligible") return;
              // Canonical authored data remains valid; admission is Node-owned.
              const entry = pin({
                ...definition,
                requestedOperationIds: [
                  method as AgentDefinition["requestedOperationIds"][number],
                ],
              });
              const error = yield* resolve([entry], entry.reference).pipe(
                Effect.flip,
              );
              expect(error.code).toBe("resource_not_found");
              expect(error.message).toBe(
                `Requested operation ${method} is not eligible for Agent definitions (${eligibility}).`,
              );
              expect(error.retryable).toBe(false);
            }),
        );
      }),
  );
  it.effect(
    "verifies pinned canonical UTF-8 SHA-256 and two ordinary Agents",
    () =>
      Effect.gen(function* () {
        expect(fixture.reference.contentDigest).toBe(
          "sha256:f9cd9a1294079c804b022c13c11c59fe57a607238be211bc0a0a8f75a9ec4ed0",
        );
        const second = pin({
          ...definition,
          key: "writer",
          name: "Writer",
          prompt: "Write clearly.",
        });
        yield* Effect.forEach([fixture, second], (entry) =>
          Effect.gen(function* () {
            const snapshot = yield* resolve([fixture, second], entry.reference);
            expect(snapshot).toEqual(entry);
            expect(Object.keys(snapshot).sort()).toEqual([
              "definition",
              "reference",
            ]);
            expect(snapshot.definition.requestedOperationIds).toEqual([
              "session.show",
              "node.status",
            ]);
            expect(snapshot.definition).not.toHaveProperty("grants");
            expect(snapshot).not.toHaveProperty("sessionId");
          }),
        );
        const reordered = Object.fromEntries(
          Object.entries(definition).reverse(),
        ) as AgentDefinition;
        expect(
          yield* resolve(
            [{ ...fixture, definition: reordered }],
            fixture.reference,
          ),
        ).toEqual(fixture);
      }),
  );

  it.effect(
    "rejects tampered content, identity, version, text and operations",
    () =>
      Effect.gen(function* () {
        yield* Effect.forEach(
          [
            { prompt: "Changed" },
            { prompt: "Read carefully.\n café" },
            { key: "other" },
            { version: "2" },
            { name: "Other" },
            { requestedOperationIds: ["node.status", "session.show"] },
            { requestedOperationIds: ["shell.execute"] },
            { skillRefs: [{ ...source, key: "changed" }] },
            { provenance: { kind: "user", source } },
            { schemaVersion: "maia.agent-definition/v2" },
            { version: undefined },
            { grants: ["node.status"] },
            { prompt: "s".repeat(16_385) },
          ],
          (patch) =>
            Effect.gen(function* () {
              const error = yield* invalidEntries([
                { ...fixture, definition: { ...definition, ...patch } },
              ]);
              expect(error.code).toBe("configuration_invalid");
              expect(error.message).toBe("Agent definition input is invalid.");
              expect(error.retryable).toBe(false);
            }),
        );
        expect(
          (yield* invalidEntries([
            {
              ...fixture,
              reference: {
                ...fixture.reference,
                contentDigest: source.contentDigest,
              },
            },
          ])).code,
        ).toBe("configuration_invalid");
      }),
  );

  it.effect("requires an exact reference with no fallback or default", () =>
    Effect.gen(function* () {
      yield* Effect.forEach(
        [
          { key: "missing" },
          { version: "2" },
          { contentDigest: source.contentDigest },
        ],
        (patch) =>
          Effect.gen(function* () {
            expect(
              (yield* resolve([fixture], {
                ...fixture.reference,
                ...patch,
              }).pipe(Effect.flip)).code,
            ).toBe("resource_not_found");
          }),
      );
      yield* Effect.forEach(
        [
          undefined,
          { ...fixture.reference, version: undefined },
          { ...fixture.reference, grants: [] },
        ],
        (reference) =>
          Effect.gen(function* () {
            expect(
              (yield* resolve(
                [fixture],
                reference as AgentDefinitionReference,
              ).pipe(Effect.flip)).code,
            ).toBe("configuration_invalid");
          }),
      );
      expect(
        (yield* resolve([], fixture.reference).pipe(Effect.flip)).code,
      ).toBe("resource_not_found");
    }),
  );

  it.effect("rejects duplicate identities, including identical content", () =>
    Effect.gen(function* () {
      yield* Effect.forEach(
        [fixture, pin({ ...definition, prompt: "Other content" })],
        (duplicate) =>
          Effect.gen(function* () {
            expect((yield* invalidEntries([fixture, duplicate])).code).toBe(
              "configuration_conflict",
            );
          }),
      );
      const secondVersion = pin({ ...definition, version: "2" });
      expect(
        yield* resolve([fixture, secondVersion], secondVersion.reference),
      ).toEqual(secondVersion);
    }),
  );

  it.effect("bounds the collection at 32 and rejects malformed entries", () =>
    Effect.gen(function* () {
      const entries = [
        fixture,
        ...Array.from({ length: 31 }, (_, index) =>
          pin({ ...definition, key: `agent${String(index)}` }),
        ),
      ];
      expect(yield* resolve(entries, fixture.reference)).toEqual(fixture);
      yield* Effect.forEach(
        [
          undefined,
          {},
          [...entries, fixture],
          [undefined],
          [{ ...fixture, grants: [] }],
        ],
        (value) =>
          Effect.gen(function* () {
            expect((yield* invalidEntries(value)).code).toBe(
              "configuration_invalid",
            );
          }),
      );
    }),
  );

  it.effect(
    "owns a deeply frozen clone independent of supplied references",
    () => {
      const mutable = JSON.parse(JSON.stringify(fixture)) as {
        definition: {
          prompt: string;
          provenance: { source: { key: string } };
          requestedOperationIds: string[];
          skillRefs: [{ key: string }];
        };
        reference: { key: string };
      };
      const entries = [mutable] as unknown as AgentDefinitionSnapshot[];
      return Effect.gen(function* () {
        const resolver = yield* AgentDefinitionResolver;
        const snapshot = yield* resolver.resolve(fixture.reference);
        mutable.definition.prompt = "tampered";
        mutable.definition.provenance.source.key = "tampered";
        mutable.definition.skillRefs[0].key = "tampered";
        mutable.definition.requestedOperationIds.length = 0;
        mutable.reference.key = "tampered";
        entries.length = 0;
        expect(yield* resolver.resolve(fixture.reference)).toEqual(fixture);
        [
          snapshot,
          snapshot.reference,
          snapshot.definition,
          snapshot.definition.provenance,
          snapshot.definition.provenance.source,
          snapshot.definition.skillRefs,
          ...snapshot.definition.skillRefs,
          snapshot.definition.requestedOperationIds,
        ].forEach((value) => {
          expect(Object.isFrozen(value)).toBe(true);
        });
        expect(snapshot.definition).not.toBe(mutable.definition);
      }).pipe(Effect.provide(AgentDefinitionResolver.layer(entries)));
    },
  );
});
