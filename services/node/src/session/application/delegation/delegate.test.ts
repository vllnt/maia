import { it } from "@effect/vitest";
import {
  EXECUTOR_IDS,
  type Session,
  SESSION_SPAWN_WIDER_ERROR_CODE,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import {
  type DelegationServices,
  requireDelegationAdmission,
  spawnCreateRequest,
  spawnDelegation,
  spawnDigest,
} from "./delegate.js";

const actorId = "actor_local_user";
const createdAt = "2026-11-24T10:00:00.000Z";

/** A parent with no children yet, at the root: well inside the default caps. */
const standing = {
  children: { live: 0, total: 0 },
  depth: 0,
  role: "worker",
} as const;

const child = {
  commandId: "command_spawn",
  executor: EXECUTOR_IDS.codex,
  hostAuthority: true,
  parent: {
    ...standing,
    hostAuthority: true,
    permission: "default",
    sessionId: "session_parent",
  },
  permission: "untrusted",
  workspaceId: "workspace_b",
} as const;

const confirmation = { ...child, expectedRevision: "0" } as const;

const heldSession = (fields: Partial<Session>): Session => ({
  createdAt,
  id: "session_parent",
  projectId: "project_b",
  revision: "3",
  schemaVersion: 4,
  state: "idle",
  updatedAt: createdAt,
  workspaceId: "workspace_b",
  workspaceRevision: "1",
  ...fields,
});

/** A Node that holds no Session, the way a destination Node sees a parent on another Node. */
const holdsNothing: DelegationServices["database"] = {
  checkSpawnCaps: () => Effect.void,
  showSession: () =>
    Effect.fail(
      makeNodeRuntimeError("resource_not_found", "The Session is not here."),
    ),
};

const holding = (held: Session): DelegationServices["database"] => ({
  checkSpawnCaps: () => Effect.void,
  showSession: () =>
    Effect.succeed({ method: "session.show" as const, session: held }),
});

const enabled = (database: DelegationServices["database"]) => ({
  database,
  hostAuthority: "enabled" as const,
});

describe("spawn digest", () => {
  it("is 64 hex digits and ignores key order", () => {
    const digest = spawnDigest(actorId, confirmation);
    expect(digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(
      spawnDigest(actorId, {
        commandId: confirmation.commandId,
        executor: confirmation.executor,
        expectedRevision: "0",
        hostAuthority: true,
        parent: {
          children: { live: 0, total: 0 },
          depth: 0,
          hostAuthority: true,
          permission: "default",
          role: "worker",
          sessionId: "session_parent",
        },
        permission: confirmation.permission,
        workspaceId: confirmation.workspaceId,
      }),
    ).toBe(digest);
  });

  it("binds the actor, command, executor, account, Workspace, grant, parent grant and parent standing, its role among them", () => {
    const changed = [
      spawnDigest("actor_other", confirmation),
      spawnDigest(actorId, { ...confirmation, connectionId: "connection_b" }),
      spawnDigest(actorId, { ...confirmation, commandId: "command_other" }),
      spawnDigest(actorId, {
        ...confirmation,
        executor: EXECUTOR_IDS.claudeCode,
      }),
      spawnDigest(actorId, { ...confirmation, workspaceId: "workspace_c" }),
      spawnDigest(actorId, { ...confirmation, permission: "on-request" }),
      spawnDigest(actorId, {
        commandId: confirmation.commandId,
        executor: confirmation.executor,
        expectedRevision: "0",
        parent: confirmation.parent,
        permission: confirmation.permission,
        workspaceId: confirmation.workspaceId,
      }),
      spawnDigest(actorId, {
        ...confirmation,
        parent: { ...confirmation.parent, sessionId: "session_other" },
      }),
      spawnDigest(actorId, {
        ...confirmation,
        parent: { ...confirmation.parent, permission: "bypassPermissions" },
      }),
      spawnDigest(actorId, {
        ...confirmation,
        parent: { ...standing, sessionId: confirmation.parent.sessionId },
      }),
      spawnDigest(actorId, {
        ...confirmation,
        parent: { ...confirmation.parent, depth: 1 },
      }),
      spawnDigest(actorId, {
        ...confirmation,
        parent: { ...confirmation.parent, role: "orchestrator" },
      }),
      spawnDigest(actorId, {
        ...confirmation,
        parent: { ...confirmation.parent, children: { live: 0, total: 1 } },
      }),
      spawnDigest(actorId, {
        ...confirmation,
        parent: { ...confirmation.parent, children: { live: 1, total: 1 } },
      }),
    ];
    expect(new Set([spawnDigest(actorId, confirmation), ...changed]).size).toBe(
      changed.length + 1,
    );
  });
});

describe("spawn create and delegation", () => {
  it("creates the child in the Workspace on this Node with its own grant, not the parent's", () => {
    expect(spawnCreateRequest(child)).toEqual({
      method: "session.create",
      parameters: {
        commandId: "command_spawn",
        executor: EXECUTOR_IDS.codex,
        expectedRevision: "0",
        hostAuthority: true,
        permission: "untrusted",
        workspaceId: "workspace_b",
      },
    });
  });

  it("creates a sandboxed child without a host-authority or permission field", () => {
    const { parameters } = spawnCreateRequest({
      commandId: "command_spawn",
      executor: EXECUTOR_IDS.codex,
      parent: { ...standing, sessionId: "session_parent" },
      workspaceId: "workspace_b",
    });
    expect(parameters).not.toHaveProperty("connectionId");
    expect(parameters).not.toHaveProperty("hostAuthority");
    expect(parameters).not.toHaveProperty("permission");
  });

  it("creates the child on the account the spawn names, with the executor it serves", () => {
    expect(
      spawnCreateRequest({ ...child, connectionId: "connection_gateway" })
        .parameters,
    ).toMatchObject({
      connectionId: "connection_gateway",
      executor: EXECUTOR_IDS.codex,
    });
  });

  it("records the parent, the ceiling its grant gave and the standing it claimed", () => {
    const claim = { ...standing, sessionId: "session_parent" };
    expect(spawnDelegation(child)).toEqual({
      boundHostAuthority: true,
      boundPermission: "default",
      claim,
      parentSessionId: "session_parent",
    });
    expect(
      spawnDelegation({
        ...child,
        parent: { ...standing, sessionId: "session_parent" },
      }),
    ).toEqual({
      boundHostAuthority: false,
      claim,
      parentSessionId: "session_parent",
    });
  });
});

describe("delegation admission of a parent on another Node", () => {
  it.effect("admits a child at or below the carried grant", () =>
    Effect.forEach(
      ["untrusted", "plan"] as const,
      (permission) =>
        requireDelegationAdmission(enabled(holdsNothing), {
          ...child,
          permission,
        }),
      { discard: true },
    ),
  );

  it.effect(
    "admits a sandboxed child under any parent, even one in the sandbox",
    () =>
      Effect.gen(function* () {
        yield* requireDelegationAdmission(
          { database: holdsNothing },
          {
            commandId: "command_spawn",
            executor: EXECUTOR_IDS.codex,
            parent: { ...standing, sessionId: "session_parent" },
            workspaceId: "workspace_b",
          },
        );
      }),
  );

  it.effect.each([
    ["a wider permission tier", { ...child, permission: "never" }],
    [
      "an unnamed permission under a named one",
      { ...child, permission: undefined },
    ],
    [
      "host authority under a sandboxed parent",
      { ...child, parent: { ...standing, sessionId: "session_parent" } },
    ],
  ] as const)("refuses %s as a wider grant", ([, wider]) =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(
        requireDelegationAdmission(enabled(holdsNothing), wider),
      );
      expect(refused.code).toBe(SESSION_SPAWN_WIDER_ERROR_CODE);
    }),
  );

  it.effect(
    "refuses a host-authority child where the Node's owner has not enabled the mode",
    () =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(
          requireDelegationAdmission({ database: holdsNothing }, child),
        );
        expect(refused.code).toBe("host_authority_disabled");
      }),
  );
});

describe("delegation admission of a parent this Node holds", () => {
  const recorded = heldSession({ containment: "none", permission: "default" });

  it.effect("admits a child inside the parent's recorded grant", () =>
    requireDelegationAdmission(enabled(holding(recorded)), child),
  );

  it.effect(
    "refuses a child wider than the parent's record, however the request names the grant",
    () =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(
          requireDelegationAdmission(enabled(holding(recorded)), {
            ...child,
            permission: "never",
          }),
        );
        expect(refused.code).toBe(SESSION_SPAWN_WIDER_ERROR_CODE);
      }),
  );

  it.effect("refuses a claim that is not the record, even a narrower one", () =>
    Effect.gen(function* () {
      const claims = [
        { ...child.parent, permission: "bypassPermissions" },
        { ...child.parent, permission: "plan" },
        { ...standing, sessionId: child.parent.sessionId },
      ] as const;
      const refused = yield* Effect.forEach(claims, (parent) =>
        Effect.flip(
          requireDelegationAdmission(enabled(holding(recorded)), {
            ...child,
            parent,
          }),
        ),
      );
      expect(refused.map(({ code }) => code)).toEqual(
        claims.map(() => "storage_conflict"),
      );
    }),
  );

  it.effect.each(["failed", "stopped"] as const)(
    "refuses a parent that is %s",
    (state) =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(
          requireDelegationAdmission(
            enabled(holding({ ...recorded, state })),
            child,
          ),
        );
        expect(refused).toMatchObject({
          code: "storage_conflict",
          message: "A Session that has ended cannot spawn children.",
        });
      }),
  );

  it.effect(
    "passes a caps refusal through with the code that names the cap",
    () =>
      Effect.gen(function* () {
        const capped: DelegationServices["database"] = {
          ...holding(recorded),
          checkSpawnCaps: (claim) =>
            Effect.fail(
              makeNodeRuntimeError(
                "spawn_fan_out_exceeded",
                `Session ${claim.sessionId} has reached the fan-out cap.`,
              ),
            ),
        };
        const refused = yield* Effect.flip(
          requireDelegationAdmission(enabled(capped), child),
        );
        expect(refused.code).toBe("spawn_fan_out_exceeded");
      }),
  );

  it.effect("passes a failed lookup that is not a missing parent through", () =>
    Effect.gen(function* () {
      const broken: DelegationServices["database"] = {
        checkSpawnCaps: () => Effect.void,
        showSession: () =>
          Effect.fail(makeNodeRuntimeError("storage_corrupt", "Unreadable.")),
      };
      const refused = yield* Effect.flip(
        requireDelegationAdmission(enabled(broken), child),
      );
      expect(refused.code).toBe("storage_corrupt");
    }),
  );
});
