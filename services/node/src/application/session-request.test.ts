import { it } from "@effect/vitest";
import {
  DEFAULT_SESSION_GUARD_LIMITS,
  SESSION_ROLE_OPERATIONS,
  type SessionGuardLimits,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { sessionPrincipalFixture } from "./testing/session-principal.js";

type Fixture = Effect.Success<typeof sessionPrincipalFixture>;

const createSession = (
  fixture: Fixture,
  commandId: string,
  role?: "orchestrator",
) =>
  fixture
    .operator({
      method: "session.create",
      parameters: {
        commandId,
        expectedRevision: "0",
        ...(role === undefined ? {} : { role }),
        workspaceId: fixture.workspaceId,
      },
    })
    .pipe(
      Effect.map((result) =>
        "session" in result && typeof result.session === "object"
          ? (result.session as { readonly id: string }).id
          : "",
      ),
    );

/** A Session created by the operator, running, with the credential its launch got. */
const launched = (fixture: Fixture, commandId: string, role?: "orchestrator") =>
  Effect.gen(function* () {
    const sessionId = yield* createSession(fixture, commandId, role);
    fixture.run(sessionId);
    return { ...(yield* fixture.launch(sessionId)), sessionId };
  });

/** The operator previews the change and confirms that same preview. */
const setGuards = (
  fixture: Fixture,
  limits: Partial<SessionGuardLimits>,
  expectedRevision = "0",
) =>
  Effect.gen(function* () {
    const parameters = {
      commandId: `command_guard_${expectedRevision}`,
      expectedRevision,
      limits: { ...DEFAULT_SESSION_GUARD_LIMITS, ...limits },
      projectId: fixture.projectId,
    };
    const preview = yield* fixture.operator({
      method: "project.guard.preview",
      parameters,
    });
    if (preview.method !== "project.guard.preview")
      return yield* Effect.die("Expected a Project guard preview.");
    return yield* fixture.operator({
      method: "project.guard.confirm",
      parameters: {
        ...parameters,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      },
    });
  });

const errorOf = (effect: Effect.Effect<unknown, { readonly code: string }>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.code),
  );

const count = (fixture: Fixture, sql: string, ...values: string[]): number =>
  Number(
    (
      fixture.raw.prepare(sql).get(...values) as {
        readonly count: bigint | number;
      }
    ).count,
  );

describe("a worker Session's own credential", () => {
  it.effect(
    "shows the Session principal and its role, and nothing of the operator",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const worker = yield* launched(fixture, "command_worker");
        const shown = yield* fixture.asSession(worker.credential, {
          method: "context.show",
          parameters: {},
        });
        expect(shown).toMatchObject({
          ok: true,
          result: {
            actorId: `actor_${worker.sessionId}`,
            allowedActions: [...SESSION_ROLE_OPERATIONS.worker],
            attachmentUsed: false,
            credential: "session",
            principal: { id: worker.sessionId, kind: "session" },
            related: {
              sessionId: worker.sessionId,
              workspaceId: fixture.workspaceId,
            },
            role: "worker",
          },
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "fails every operation outside its role with role_denied before any handler runs",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const worker = yield* launched(fixture, "command_worker");
        const denied = yield* Effect.forEach(
          [
            {
              method: "session.create",
              parameters: {
                commandId: "command_denied",
                expectedRevision: "0",
                workspaceId: fixture.workspaceId,
              },
            },
            {
              method: "project.guard.show",
              parameters: { projectId: fixture.projectId },
            },
            { method: "node.shutdown", parameters: {} },
            {
              method: "project.list",
              parameters: { afterCursor: "0", limit: 10 },
            },
            {
              method: "session.stop",
              parameters: {
                commandId: "command_stop",
                expectedRevision: "2",
                sessionId: worker.sessionId,
              },
            },
          ] as const,
          (payload) => errorOf(fixture.asSession(worker.credential, payload)),
        );
        expect(denied).toEqual(Array.from({ length: 5 }).fill("role_denied"));
        expect(count(fixture, "SELECT COUNT(*) AS count FROM sessions")).toBe(
          1,
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "cannot read, preview or confirm an Agent change; the operator can",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const worker = yield* launched(fixture, "command_worker");
        const spec = {
          accountableActorId: "actor_local_user",
          harness: "claude-code",
          instruction: "Review pull requests.",
          name: "Reviewer",
          placement: "local",
        } as const;
        const change = {
          kind: "create",
          projectId: fixture.projectId,
          spec,
        } as const;
        const preview = yield* fixture.operator({
          method: "agents.change.preview",
          parameters: { change, commandId: "command_agent_create" },
        });
        if (preview.method !== "agents.change.preview")
          return yield* Effect.die("Expected an Agent preview.");
        const confirmation = {
          method: "agents.change.confirm",
          parameters: {
            change,
            commandId: preview.commandId,
            inputDigest: preview.inputDigest,
            proof: preview.proof,
          },
        } as const;
        const denied = yield* Effect.forEach(
          [
            confirmation,
            {
              method: "agents.change.preview",
              parameters: { change, commandId: "command_agent_denied" },
            },
            {
              method: "agents.list",
              parameters: { limit: 10, projectId: fixture.projectId },
            },
            {
              method: "agents.show",
              parameters: { agentId: preview.agentId },
            },
          ] as const,
          (payload) => errorOf(fixture.asSession(worker.credential, payload)),
        );
        expect(denied).toEqual(Array.from({ length: 4 }).fill("role_denied"));
        expect(count(fixture, "SELECT COUNT(*) AS count FROM agents")).toBe(0);
        const created = yield* fixture.operator(confirmation);
        expect(created).toMatchObject({
          agent: { id: preview.agentId, revision: "1" },
          delivery: "new",
        });
        expect(count(fixture, "SELECT COUNT(*) AS count FROM agents")).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "leases ports for itself only, within the Project's leases-per-Session guard",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const worker = yield* launched(fixture, "command_worker");
        const other = yield* createSession(fixture, "command_other");
        const operatorLease = yield* fixture.operator({
          method: "port.lease.acquire",
          parameters: { commandId: "command_operator_lease", purpose: "op" },
        });
        const acquired = yield* fixture.asSession(worker.credential, {
          method: "port.lease.acquire",
          parameters: { commandId: "command_worker_lease", purpose: "dev" },
        });
        expect(acquired).toMatchObject({
          ok: true,
          result: {
            lease: { owner: { kind: "session", sessionId: worker.sessionId } },
            receipt: { actorId: `actor_${worker.sessionId}` },
          },
        });
        expect(
          yield* errorOf(
            fixture.asSession(worker.credential, {
              method: "port.lease.acquire",
              parameters: {
                commandId: "command_steal",
                purpose: "dev",
                sessionId: other,
              },
            }),
          ),
        ).toBe("role_denied");
        expect(
          yield* errorOf(
            fixture.asSession(worker.credential, {
              method: "port.lease.release",
              parameters: {
                commandId: "command_release_operator",
                leaseId:
                  "lease" in operatorLease
                    ? (operatorLease.lease as { readonly leaseId: string })
                        .leaseId
                    : "",
              },
            }),
          ),
        ).toBe("port_lease_not_found");
        const listed = yield* fixture.asSession(worker.credential, {
          method: "port.lease.list",
          parameters: { limit: 10 },
        });
        expect(listed).toMatchObject({
          ok: true,
          result: {
            items: [
              {
                lease: {
                  owner: { kind: "session", sessionId: worker.sessionId },
                },
              },
            ],
          },
        });
        expect(
          "result" in listed && "items" in listed.result
            ? listed.result.items
            : undefined,
        ).toHaveLength(1);
        expect(
          yield* errorOf(
            fixture.asSession(worker.credential, {
              method: "port.lease.list",
              parameters: {
                afterCursor:
                  "lease" in operatorLease
                    ? (operatorLease.lease as { readonly leaseId: string })
                        .leaseId
                    : "",
                limit: 10,
              },
            }),
          ),
        ).toBe("port_lease_not_found");
        yield* setGuards(fixture, { maxLeasesPerSession: 1 });
        expect(
          yield* errorOf(
            fixture.asSession(worker.credential, {
              method: "port.lease.acquire",
              parameters: { commandId: "command_second", purpose: "dev" },
            }),
          ),
        ).toBe("guard_leases_per_session_exceeded");
      }).pipe(Effect.scoped),
  );
});

describe("an orchestrator Session's fan-out", () => {
  it.effect("cannot create a coding Session; only a person can", () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
      const lead = yield* launched(fixture, "command_lead", "orchestrator");
      const before = count(fixture, "SELECT COUNT(*) AS count FROM sessions");
      expect(
        yield* errorOf(
          fixture.asSession(lead.credential, {
            method: "session.create",
            parameters: {
              commandId: "command_coding_child",
              executor: "codex-cli",
              expectedRevision: "0",
              workspaceId: fixture.workspaceId,
              worktree: { baseRef: "main" },
            },
          }),
        ),
      ).toBe("role_denied");
      expect(
        count(fixture, "SELECT COUNT(*) AS count FROM sessions") - before,
      ).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect("cannot create a child at the default depth limit of 1", () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const lead = yield* launched(fixture, "command_lead", "orchestrator");
      expect(
        yield* errorOf(
          fixture.asSession(lead.credential, {
            method: "session.create",
            parameters: {
              commandId: "command_child",
              expectedRevision: "0",
              workspaceId: fixture.workspaceId,
            },
          }),
        ),
      ).toBe("guard_depth_exceeded");
    }).pipe(Effect.scoped),
  );

  it.effect(
    "stops 100 concurrent child creates at the live-children limit with no partial Session",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
        const lead = yield* launched(fixture, "command_lead", "orchestrator");
        const before = count(fixture, "SELECT COUNT(*) AS count FROM sessions");
        const outcomes = yield* Effect.forEach(
          Array.from({ length: 100 }, (_, index) => index),
          (index) =>
            fixture
              .asSession(lead.credential, {
                method: "session.create",
                parameters: {
                  commandId: `command_child_${String(index)}`,
                  expectedRevision: "0",
                  workspaceId: fixture.workspaceId,
                },
              })
              .pipe(
                Effect.map(() => "created"),
                Effect.catch((error) => Effect.succeed(error.code)),
              ),
          { concurrency: "unbounded" },
        );
        expect(
          outcomes.filter((outcome) => outcome === "created"),
        ).toHaveLength(8);
        expect(
          outcomes.filter(
            (outcome) => outcome === "guard_live_children_exceeded",
          ),
        ).toHaveLength(92);
        const children = count(
          fixture,
          "SELECT COUNT(*) AS count FROM session_lineage WHERE parent_session_id = ?",
          lead.sessionId,
        );
        expect(children).toBe(8);
        expect(
          count(fixture, "SELECT COUNT(*) AS count FROM sessions") - before,
        ).toBe(8);
        expect(
          count(
            fixture,
            `SELECT COUNT(*) AS count FROM session_lineage AS lineage
             JOIN session_mailboxes ON session_mailboxes.session_id = lineage.session_id
             JOIN command_receipts ON command_receipts.target_id = lineage.session_id
             WHERE lineage.parent_session_id = ? AND lineage.depth = 2
               AND command_receipts.actor_id = ?`,
            lead.sessionId,
            `actor_${lead.sessionId}`,
          ),
        ).toBe(8);
        expect(
          count(
            fixture,
            `SELECT COUNT(*) AS count FROM sessions
             WHERE session_id NOT IN (SELECT session_id FROM session_lineage)
                OR session_id NOT IN (SELECT session_id FROM session_mailboxes)`,
          ),
        ).toBe(0);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "creates children in its own Workspace and reads its own Project's guards",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2 });
        const lead = yield* launched(fixture, "command_lead", "orchestrator");
        const child = yield* fixture.asSession(lead.credential, {
          method: "session.create",
          parameters: {
            commandId: "command_child",
            expectedRevision: "0",
            workspaceId: fixture.workspaceId,
          },
        });
        expect(child).toMatchObject({
          ok: true,
          result: { receipt: { actorId: `actor_${lead.sessionId}` } },
        });
        expect(
          yield* errorOf(
            fixture.asSession(lead.credential, {
              method: "session.create",
              parameters: {
                commandId: "command_elsewhere",
                expectedRevision: "0",
                workspaceId: "workspace_elsewhere",
              },
            }),
          ),
        ).toBe("role_denied");
        expect(
          yield* fixture.asSession(lead.credential, {
            method: "project.guard.show",
            parameters: { projectId: fixture.projectId },
          }),
        ).toMatchObject({
          ok: true,
          result: { guard: { limits: { maxDepth: 2 }, revision: "1" } },
        });
        expect(
          yield* errorOf(
            fixture.asSession(lead.credential, {
              method: "project.guard.show",
              parameters: { projectId: "project_elsewhere" },
            }),
          ),
        ).toBe("role_denied");
        expect(
          yield* errorOf(
            fixture.asSession(lead.credential, {
              method: "project.guard.preview",
              parameters: {
                commandId: "command_raise",
                expectedRevision: "1",
                limits: { ...DEFAULT_SESSION_GUARD_LIMITS, maxDepth: 4 },
                projectId: fixture.projectId,
              },
            }),
          ),
        ).toBe("role_denied");
      }).pipe(Effect.scoped),
  );
});

describe("credential lifetime", () => {
  it.effect(
    "a Session's credential stops working when its runtime ends or the Session stops",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const worker = yield* launched(fixture, "command_worker");
        const show = { method: "context.show", parameters: {} } as const;
        yield* fixture.asSession(worker.credential, show);
        fixture.raw
          .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
          .run(worker.sessionId);
        expect(yield* errorOf(fixture.asSession(worker.credential, show))).toBe(
          "authentication_failed",
        );
        fixture.run(worker.sessionId);
        yield* worker.end;
        expect(yield* errorOf(fixture.asSession(worker.credential, show))).toBe(
          "authentication_failed",
        );
        expect(
          yield* errorOf(fixture.asSession(new Uint8Array(32).fill(7), show)),
        ).toBe("authentication_failed");
      }).pipe(Effect.scoped),
  );
});
