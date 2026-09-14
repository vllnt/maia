import { it } from "@effect/vitest";
import type { Session } from "@maiaos/protocol";
import { Effect } from "effect";
import { expect } from "vitest";

import { preflightAgentPermissions } from "./permission-preflight.js";

const reference = {
  contentDigest: `sha256:${"a".repeat(64)}`,
  key: "reader",
  version: "1",
};
const session: Session = {
  agentDefinitionRef: reference,
  createdAt: "2026-08-01T00:00:00.000Z",
  id: "session_1",
  projectId: "project_1",
  revision: "2",
  schemaVersion: 4,
  state: "starting",
  updatedAt: "2026-08-01T00:00:00.000Z",
  workspaceId: "workspace_1",
  workspaceRevision: "3",
};
const database = (value: Session) => ({
  showSession: (id: string) =>
    Effect.sync(() => {
      expect(id).toBe("session_1");
      return { method: "session.show" as const, session: value };
    }),
});
const activation = { sessionId: "session_1", workspaceId: "workspace_1" };

it.effect(
  "captures an immutable exact pin and revisions without implicit grants",
  () =>
    Effect.gen(function* () {
      const input = {
        ...session,
        agentDefinitionRef: { ...reference },
      };
      const result = yield* preflightAgentPermissions(
        database(input),
        activation,
      );
      expect(result).toMatchObject({
        definitionRef: session.agentDefinitionRef,
        grantedOperationIds: [],
        reason: "explicit_agent_grant_unavailable",
        sessionRevision: "2",
        status: "denied",
        workspaceRevision: "3",
      });
      input.agentDefinitionRef.version = "2";
      input.revision = "4";
      expect(result?.definitionRef.version).toBe("1");
      expect(result?.sessionRevision).toBe("2");
      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result?.definitionRef)).toBe(true);
      expect(Object.isFrozen(result?.grantedOperationIds)).toBe(true);
    }),
);

it.effect("rejects cross-Session and cross-Workspace activation bindings", () =>
  Effect.forEach(
    [{ id: "session_other" }, { workspaceId: "workspace_other" }],
    (patch) =>
      Effect.gen(function* () {
        const error = yield* preflightAgentPermissions(
          database({ ...session, ...patch }),
          activation,
        ).pipe(Effect.flip);
        expect(error.code).toBe("storage_corrupt");
      }),
  ),
);

it.effect(
  "preserves unbound behavior but does not admit a malformed bound pin",
  () =>
    Effect.gen(function* () {
      const { agentDefinitionRef: _, ...unbound } = session;
      expect(
        yield* preflightAgentPermissions(database(unbound), activation),
      ).toBeUndefined();
      const error = yield* preflightAgentPermissions(
        database({
          ...session,
          agentDefinitionRef: {
            ...reference,
            contentDigest: "invalid",
          },
        }),
        activation,
      ).pipe(Effect.flip);
      expect(error.code).toBe("storage_corrupt");
    }),
);
