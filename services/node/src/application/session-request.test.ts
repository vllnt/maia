import { it } from "@effect/vitest";
import {
  DEFAULT_SESSION_GUARD_LIMITS,
  SESSION_ROLE_OPERATIONS,
} from "@maiaos/protocol";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { insertSessionLineage } from "../session-guard/index.js";
import { grantConnectionToProject } from "../testing/connection-access.js";

import {
  CODING_WORKTREE,
  count,
  createSession,
  driver,
  errorOf,
  type Fixture,
  launched,
  launchedCodingLead,
  sessionOf,
  setGuards,
  startedChild,
} from "./testing/orchestrator.js";
import {
  registerOtherWorkspace,
  sessionPrincipalFixture,
} from "./testing/session-principal.js";

/** The Session of each hit of a search answer, in order. */
const hitSessionIds = (answer: unknown): readonly string[] =>
  (
    answer as {
      readonly result: {
        readonly items: readonly { readonly sessionId: string }[];
      };
    }
  ).result.items.map(({ sessionId }) => sessionId);

describe("a worker Session's own credential", () => {
  it.effect.each(["worker", "orchestrator"] as const)(
    "shows the Session principal, its %s role and its operations, and nothing of the operator",
    (role) =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const worker = yield* launched(fixture, "command_worker", role);
        const shown = yield* fixture.asSession(worker.credential, {
          method: "context.show",
          parameters: {},
        });
        expect(shown).toMatchObject({
          ok: true,
          result: {
            actorId: `actor_${worker.sessionId}`,
            allowedActions: [...SESSION_ROLE_OPERATIONS[role]],
            attachmentUsed: false,
            credential: "session",
            principal: { id: worker.sessionId, kind: "session" },
            related: {
              sessionId: worker.sessionId,
              workspaceId: fixture.workspaceId,
            },
            role,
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
            {
              method: "session.start",
              parameters: {
                commandId: "command_start",
                expectedRevision: "2",
                sessionId: worker.sessionId,
              },
            },
            {
              method: "session.show",
              parameters: { sessionId: worker.sessionId },
            },
            {
              method: "turn.send",
              parameters: {
                commandId: "command_turn",
                expectedRevision: "2",
                input: { text: "Hi.", type: "text" },
                sessionId: worker.sessionId,
              },
            },
            {
              method: "node.reach.confirm",
              parameters: {
                change: {},
                commandId: "command_reach",
                inputDigest: "a".repeat(64),
                proof: "p".repeat(43),
                revision: "0",
                validUntil: "2026-11-19T10:00:30.000Z",
              },
            },
            // Another Project's Sessions are not a worker's to search.
            {
              method: "session.search",
              parameters: {
                projectId: `project_${"e".repeat(32)}`,
                query: "deploy",
              },
            },
          ] as const,
          (payload) => errorOf(fixture.asSession(worker.credential, payload)),
        );
        expect(denied).toEqual(Array.from({ length: 10 }).fill("role_denied"));
        expect(count(fixture, "SELECT COUNT(*) AS count FROM sessions")).toBe(
          1,
        );
      }).pipe(Effect.scoped),
  );

  it.effect.each(["worker", "orchestrator"] as const)(
    "a false parent claim creates nothing for a %s Session's own credential: its role holds no spawn, so the preview and the confirmation fail with role_denied",
    (role) =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const own = yield* launched(fixture, "command_own", role);
        expect(
          SESSION_ROLE_OPERATIONS[role].filter((method) =>
            method.startsWith("session.spawn."),
          ),
        ).toEqual([]);
        // A parent no Node holds, claiming the widest grant.
        const spawn = {
          commandId: "command_false_parent",
          executor: "codex-cli",
          hostAuthority: true,
          parent: {
            children: { live: 0, total: 0 },
            depth: 0,
            hostAuthority: true,
            permission: "bypassPermissions",
            role: "worker",
            sessionId: `session_${"f".repeat(32)}`,
          },
          permission: "never",
          workspaceId: fixture.workspaceId,
        } as const;
        const denied = yield* Effect.forEach(
          [
            { method: "session.spawn.preview", parameters: spawn },
            {
              method: "session.spawn.confirm",
              parameters: {
                ...spawn,
                expectedRevision: "0",
                inputDigest: "a".repeat(64),
                proof: "p".repeat(43),
                validUntil: "2026-11-24T10:05:00.000Z",
              },
            },
          ] as const,
          (payload) => errorOf(fixture.asSession(own.credential, payload)),
        );
        expect(denied).toEqual(["role_denied", "role_denied"]);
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

  it.effect.each(["worker", "orchestrator"] as const)(
    "a %s searches its own Project's Sessions and never another Project's (SEARCH-ALL-NODES)",
    (role) =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const elsewhere = yield* registerOtherWorkspace(fixture.database);
        const own = yield* launched(fixture, "command_own", role);
        const titled = (workspaceId: string, commandId: string) =>
          Effect.map(
            fixture.operator({
              method: "session.create",
              parameters: {
                commandId,
                expectedRevision: "0",
                title: `zebra ${commandId}`,
                workspaceId,
              },
            }),
            (created) =>
              (created as { readonly session: { readonly id: string } }).session
                .id,
          );
        const sibling = yield* titled(fixture.workspaceId, "command_sibling");
        const stranger = yield* titled(elsewhere, "command_stranger");
        const strangerProject = (
          (yield* fixture.operator({
            method: "session.show",
            parameters: { sessionId: stranger },
          })) as { readonly session: { readonly projectId: string } }
        ).session.projectId;
        const search = (parameters: object) =>
          fixture.asSession(own.credential, {
            method: "session.search",
            parameters: { query: "zebra", ...parameters },
          });
        expect(hitSessionIds(yield* search({}))).toEqual([sibling]);
        expect(
          hitSessionIds(yield* search({ projectId: fixture.projectId })),
        ).toEqual([sibling]);
        expect(strangerProject).not.toBe(fixture.projectId);
        expect(yield* errorOf(search({ projectId: strangerProject }))).toBe(
          "role_denied",
        );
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

/** A child the orchestrator created, started and sent one turn; answers that turn's id. */
const receiptMethods = (fixture: Fixture, actorId: string): string[] =>
  fixture.raw
    .prepare(
      "SELECT method FROM command_receipts WHERE actor_id = ? ORDER BY event_cursor",
    )
    .all(actorId)
    .map((row) => (row as { readonly method: string }).method);

/** A child its orchestrator started and stopped, with the stop request to replay. */
/** What a resume of an orchestrator's stopped child carries on a one-Node fleet: no children on other Nodes (D-336). */
const oneNodeClaim = (lead: { readonly sessionId: string }) => ({
  children: { live: 0, total: 0 },
  sessionId: lead.sessionId,
});

const stoppedChild = (fixture: Fixture) =>
  Effect.gen(function* () {
    yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
    const connectionId = yield* fixture.connection(3);
    const lead = yield* launched(fixture, "command_lead", "orchestrator");
    const drive = driver(fixture, lead);
    const child = yield* drive.create("command_child", { connectionId });
    yield* drive.start(child, "command_child_start");
    const running = sessionOf(
      yield* fixture.asSession(lead.credential, {
        method: "session.show",
        parameters: { sessionId: child.id },
      }),
    );
    const stop = {
      method: "session.stop",
      parameters: {
        commandId: "command_child_stop",
        expectedRevision: running.revision,
        sessionId: child.id,
      },
    } as const;
    const stopped = sessionOf(yield* fixture.asSession(lead.credential, stop));
    return { child, lead, stop, stopped };
  });

describe("an orchestrator Session's own children", () => {
  it.effect(
    "starts, steers, shows and stops its child, each change receipted as the orchestrator",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
        const connectionId = yield* fixture.connection(3);
        const lead = yield* launched(fixture, "command_lead", "orchestrator");
        const actorId = `actor_${lead.sessionId}`;
        const child = yield* driver(fixture, lead).create("command_child", {
          connectionId,
        });
        const started = yield* driver(fixture, lead).start(
          child,
          "command_child_start",
        );
        expect(started).toMatchObject({
          ok: true,
          result: {
            method: "session.start",
            receipt: { actorId },
            session: { id: child.id },
          },
        });
        const shown = sessionOf(
          yield* fixture.asSession(lead.credential, {
            method: "session.show",
            parameters: { sessionId: child.id },
          }),
        );
        expect(shown).toMatchObject({ id: child.id, state: "running" });
        const sent = yield* fixture.asSession(lead.credential, {
          method: "turn.send",
          parameters: {
            commandId: "command_child_turn",
            expectedRevision: shown.revision,
            input: { text: "Begin.", type: "text" },
            sessionId: child.id,
          },
        });
        expect(sent).toMatchObject({
          ok: true,
          result: { method: "turn.send", receipt: { actorId } },
        });
        expect(fixture.executors.woken).toEqual([child.id]);
        const current = sessionOf(
          yield* fixture.asSession(lead.credential, {
            method: "session.show",
            parameters: { sessionId: child.id },
          }),
        );
        const stopped = yield* fixture.asSession(lead.credential, {
          method: "session.stop",
          parameters: {
            commandId: "command_child_stop",
            expectedRevision: current.revision,
            sessionId: child.id,
          },
        });
        expect(stopped).toMatchObject({
          ok: true,
          result: {
            method: "session.stop",
            receipt: { actorId },
            session: { id: child.id, state: "stopped" },
          },
        });
        expect(fixture.executors.stopped).toEqual([child.id]);
        expect(receiptMethods(fixture, actorId)).toEqual([
          "session.create",
          "session.start",
          "turn.send",
          "session.stop",
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a sibling's child, a stranger, itself and an unknown Session, changing nothing",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
        const connectionId = yield* fixture.connection(3);
        const lead = yield* launched(fixture, "command_lead", "orchestrator");
        const sibling = yield* launched(
          fixture,
          "command_other",
          "orchestrator",
        );
        const siblingChild = yield* driver(fixture, sibling).create(
          "command_sibling_child",
          { connectionId },
        );
        const stranger = yield* createSession(fixture, "command_stranger");
        const targets = [
          siblingChild.id,
          stranger,
          lead.sessionId,
          "session_unknown",
        ];
        const before = count(
          fixture,
          "SELECT COUNT(*) AS count FROM command_receipts",
        );
        const outcomes = yield* Effect.forEach(targets, (sessionId) =>
          Effect.forEach(
            [
              {
                method: "session.show",
                parameters: { sessionId },
              },
              {
                method: "session.start",
                parameters: {
                  commandId: `command_start_${sessionId}`,
                  expectedRevision: "1",
                  sessionId,
                },
              },
              {
                method: "turn.send",
                parameters: {
                  commandId: `command_turn_${sessionId}`,
                  expectedRevision: "1",
                  input: { text: "Hi.", type: "text" },
                  sessionId,
                },
              },
              {
                method: "session.stop",
                parameters: {
                  commandId: `command_stop_${sessionId}`,
                  expectedRevision: "1",
                  sessionId,
                },
              },
            ] as const,
            (payload) => errorOf(fixture.asSession(lead.credential, payload)),
          ),
        );
        expect(outcomes.flat()).toEqual(
          Array.from({ length: targets.length * 4 }).fill("role_denied"),
        );
        expect(
          count(fixture, "SELECT COUNT(*) AS count FROM command_receipts"),
        ).toBe(before);
        expect(fixture.executors.stopped).toEqual([]);
        expect(fixture.executors.woken).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "lets an orchestrator child create its own children at guard depth 4 (D-480)",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 4, maxLiveChildren: 8 });
        const lead = yield* launched(fixture, "command_lead", "orchestrator");
        const middle = yield* driver(fixture, lead).create("command_middle", {
          role: "orchestrator",
        });
        fixture.run(middle.id);
        const inner = yield* fixture.launch(middle.id);
        expect(
          yield* fixture.asSession(inner.credential, {
            method: "session.create",
            parameters: {
              commandId: "command_grandchild",
              expectedRevision: "0",
              workspaceId: fixture.workspaceId,
            },
          }),
        ).toMatchObject({ ok: true, result: { method: "session.create" } });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "returns saturated for the 4th start on a Connection capped at 3, until a child stops",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
        const connectionId = yield* fixture.connection(3);
        const lead = yield* launched(fixture, "command_lead", "orchestrator");
        const drive = driver(fixture, lead);
        const children = yield* Effect.forEach([1, 2, 3, 4], (index) =>
          drive.create(`command_child_${String(index)}`, { connectionId }),
        );
        const [first, second, third, fourth] = children;
        if (
          first === undefined ||
          second === undefined ||
          third === undefined ||
          fourth === undefined
        )
          return yield* Effect.die("Expected four children.");
        yield* Effect.forEach([first, second, third], (child) =>
          drive.start(child, `start_${child.id}`),
        );
        expect(yield* errorOf(drive.start(fourth, "start_fourth"))).toBe(
          "saturated",
        );
        const running = sessionOf(
          yield* fixture.asSession(lead.credential, {
            method: "session.show",
            parameters: { sessionId: first.id },
          }),
        );
        yield* fixture.asSession(lead.credential, {
          method: "session.stop",
          parameters: {
            commandId: "command_stop_first",
            expectedRevision: running.revision,
            sessionId: first.id,
          },
        });
        expect(yield* drive.start(fourth, "start_fourth_again")).toMatchObject({
          ok: true,
          result: { method: "session.start" },
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a child on a Connection no grant offers the Project, changing nothing, until it is granted",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
        const connectionId = yield* fixture.connection(3, { granted: false });
        const lead = yield* launched(fixture, "command_lead", "orchestrator");
        const drive = driver(fixture, lead);
        const sessions = () =>
          count(fixture, "SELECT COUNT(*) AS count FROM sessions");
        const before = sessions();
        expect(
          yield* errorOf(drive.create("command_ungranted", { connectionId })),
        ).toBe("configuration_invalid");
        expect(sessions()).toBe(before);
        yield* grantConnectionToProject(fixture.database, {
          actorId: "actor_local_user",
          connectionId,
          projectId: fixture.projectId,
        });
        const child = yield* drive.create("command_granted", { connectionId });
        expect(child.id).not.toBe("");
        expect(sessions()).toBe(before + 1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "launches every child with its role and the worker Skill though it only reads (D-480)",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
        const connectionId = yield* fixture.connection(3);
        const lead = yield* launched(fixture, "command_lead", "orchestrator");
        const drive = driver(fixture, lead);
        const inner = yield* drive.create("command_inner", {
          connectionId,
          role: "orchestrator",
        });
        const worker = yield* drive.create("command_worker", { connectionId });
        yield* drive.start(inner, "start_inner");
        yield* drive.start(worker, "start_worker");
        expect(fixture.executors.launched).toEqual([
          {
            role: "orchestrator",
            sessionId: inner.id,
            skills: ["maia-worker"],
          },
          { role: "worker", sessionId: worker.id, skills: ["maia-worker"] },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect("makes a coding child's worktree as the orchestrator", () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
      const connectionId = yield* fixture.connection(3);
      const lead = yield* launchedCodingLead(
        fixture,
        "command_lead",
        connectionId,
      );
      yield* driver(fixture, lead).create("command_coding_child", {
        connectionId,
        worktree: CODING_WORKTREE,
      });
      expect(fixture.worktrees.created).toEqual([
        { actorId: "actor_local_user", commandId: "command_lead" },
        {
          actorId: `actor_${lead.sessionId}`,
          commandId: "command_coding_child",
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("makes no worktree for a coding child the guards refuse", () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const connectionId = yield* fixture.connection(3);
      const lead = yield* launchedCodingLead(
        fixture,
        "command_lead",
        connectionId,
      );
      const drive = driver(fixture, lead);
      const coding = (commandId: string) =>
        drive.create(commandId, { connectionId, worktree: CODING_WORKTREE });
      yield* setGuards(fixture, { maxDepth: 1 });
      expect(yield* errorOf(coding("command_too_deep"))).toBe(
        "guard_depth_exceeded",
      );
      yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 1 }, "1");
      yield* coding("command_first");
      expect(yield* errorOf(coding("command_second"))).toBe(
        "guard_live_children_exceeded",
      );
      expect(
        fixture.worktrees.created.map(({ commandId }) => commandId),
      ).toEqual(["command_lead", "command_first"]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "makes a worktree for exactly the coding children it admits when creates race",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 2 });
        const connectionId = yield* fixture.connection(8);
        const lead = yield* launchedCodingLead(
          fixture,
          "command_lead",
          connectionId,
        );
        const drive = driver(fixture, lead);
        const outcomes = yield* Effect.forEach(
          [1, 2, 3, 4, 5],
          (index) =>
            drive
              .create(`command_racer_${String(index)}`, {
                connectionId,
                ...(index === 3 ? {} : { worktree: CODING_WORKTREE }),
              })
              .pipe(
                Effect.map(() => "created"),
                Effect.catch((error) => Effect.succeed(error.code)),
              ),
          { concurrency: "unbounded" },
        );
        expect(
          outcomes.filter((outcome) => outcome === "created"),
        ).toHaveLength(2);
        expect(
          outcomes.filter(
            (outcome) => outcome === "guard_live_children_exceeded",
          ),
        ).toHaveLength(3);
        const coding = count(
          fixture,
          "SELECT COUNT(*) AS count FROM session_worktrees",
        );
        expect(fixture.worktrees.created).toHaveLength(coding);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "leaves a resumed child running when the parent replays its stop",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const { child, lead, stop, stopped } = yield* stoppedChild(fixture);
        yield* fixture.operator({
          method: "session.resume",
          parameters: {
            commandId: "command_resume",
            expectedRevision: stopped.revision,
            parent: oneNodeClaim(lead),
            sessionId: child.id,
          },
        });
        const stops = fixture.executors.stopped.length;
        expect(yield* fixture.asSession(lead.credential, stop)).toMatchObject({
          ok: true,
          result: { delivery: "duplicate" },
        });
        expect(fixture.executors.stopped).toHaveLength(stops);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "leaves a child running that resumes while the parent's stop replay selects its runtime",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const { child, lead, stop, stopped } = yield* stoppedChild(fixture);
        const resume = Effect.suspend(() => {
          fixture.executors.hooks.afterSelect = Effect.void;
          return fixture
            .operator({
              method: "session.resume",
              parameters: {
                commandId: "command_resume",
                expectedRevision: stopped.revision,
                parent: oneNodeClaim(lead),
                sessionId: child.id,
              },
            })
            .pipe(Effect.asVoid);
        });
        const before = fixture.executors.stopped.length;
        fixture.executors.hooks.afterSelect = resume;
        yield* fixture.asSession(lead.credential, stop);
        // The resume's own drain of the stale runtime ends one runtime, no more.
        expect(fixture.executors.stopped).toHaveLength(before + 1);
        expect(
          count(
            fixture,
            "SELECT COUNT(*) AS count FROM sessions WHERE session_id = ? AND state = 'stopped'",
            child.id,
          ),
        ).toBe(0);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "leaves a child running that an identical resume drains after the first resume launched it",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const { child, lead, stopped } = yield* stoppedChild(fixture);
        const resume = {
          method: "session.resume",
          parameters: {
            commandId: "command_resume",
            expectedRevision: stopped.revision,
            parent: oneNodeClaim(lead),
            sessionId: child.id,
          },
        } as const;
        const before = fixture.executors.stopped.length;
        fixture.executors.hooks.afterSelect = Effect.suspend(() => {
          fixture.executors.hooks.afterSelect = Effect.void;
          return fixture.operator(resume).pipe(Effect.asVoid);
        });
        expect(yield* fixture.operator(resume)).toMatchObject({
          delivery: "duplicate",
        });
        // The resume that committed drained one stale runtime; the late drain ends none.
        expect(fixture.executors.stopped).toHaveLength(before + 1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "answers a duplicate coding create that raced for the last slot with its receipt",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 1 });
        const connectionId = yield* fixture.connection(3);
        const lead = yield* launchedCodingLead(
          fixture,
          "command_lead",
          connectionId,
        );
        const drive = driver(fixture, lead);
        const outcomes = yield* Effect.forEach(
          [1, 2],
          () =>
            drive
              .create("command_duplicate", {
                connectionId,
                worktree: CODING_WORKTREE,
              })
              .pipe(
                Effect.map(({ id }) => id),
                Effect.catch((error) => Effect.succeed(error.code)),
              ),
          { concurrency: "unbounded" },
        );
        expect(new Set(outcomes).size).toBe(1);
        expect(outcomes[0]).toMatch(/^session_/u);
        expect(fixture.worktrees.created).toHaveLength(2);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "does not hold one parent's coding create behind another parent's",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
        const connectionId = yield* fixture.connection(8);
        const slow = yield* launchedCodingLead(
          fixture,
          "command_slow_lead",
          connectionId,
        );
        const fast = yield* launchedCodingLead(
          fixture,
          "command_fast_lead",
          connectionId,
        );
        const gate = yield* Deferred.make<true>();
        fixture.worktrees.holds.set("command_slow", Deferred.await(gate));
        const finished: string[] = [];
        const creating = (lead: typeof slow, commandId: string) =>
          driver(fixture, lead)
            .create(commandId, { connectionId, worktree: CODING_WORKTREE })
            .pipe(
              Effect.tap(() => Effect.sync(() => finished.push(commandId))),
            );
        const slowCreate = yield* Effect.forkChild(
          creating(slow, "command_slow"),
        );
        yield* Effect.yieldNow;
        const fastCreate = yield* Effect.forkChild(
          creating(fast, "command_fast"),
        );
        yield* Effect.forEach(
          Array.from({ length: 50 }),
          () => Effect.yieldNow,
        );
        expect(finished).toEqual(["command_fast"]);
        yield* Deferred.succeed(gate, true);
        yield* Fiber.join(slowCreate);
        yield* Fiber.join(fastCreate);
        expect(finished).toEqual(["command_fast", "command_slow"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reads its child's turns and refuses any other Session's turn alike",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
        const connectionId = yield* fixture.connection(3);
        const lead = yield* launched(fixture, "command_lead", "orchestrator");
        const sibling = yield* launched(
          fixture,
          "command_other",
          "orchestrator",
        );
        const own = yield* startedChild(fixture, lead, {
          connectionId,
          name: "own",
        });
        const foreign = yield* startedChild(fixture, sibling, {
          connectionId,
          name: "foreign",
        });
        const show = (turnId: string) =>
          fixture.asSession(lead.credential, {
            method: "turn.show",
            parameters: { turnId },
          });
        expect(yield* show(own)).toMatchObject({
          ok: true,
          result: { method: "turn.show", turn: { id: own } },
        });
        expect(
          yield* Effect.forEach([foreign, "turn_unknown"], (turnId) =>
            errorOf(show(turnId)),
          ),
        ).toEqual(["role_denied", "role_denied"]);
      }).pipe(Effect.scoped),
  );
});

describe("an orchestrator Session's fan-out", () => {
  it.effect("cannot create a child at a Project depth limit of 1", () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      yield* setGuards(fixture, { maxDepth: 1 });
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
    "stops 100 concurrent child creates at the concurrency cap, 4 below the Session guard's 8, with no partial Session",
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
        ).toHaveLength(4);
        expect(
          outcomes.filter(
            (outcome) => outcome === "spawn_concurrency_exceeded",
          ),
        ).toHaveLength(96);
        const children = count(
          fixture,
          "SELECT COUNT(*) AS count FROM session_lineage WHERE parent_session_id = ?",
          lead.sessionId,
        );
        expect(children).toBe(4);
        expect(
          count(fixture, "SELECT COUNT(*) AS count FROM sessions") - before,
        ).toBe(4);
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
        ).toBe(4);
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

type Launched = Effect.Success<ReturnType<typeof launched>>;

/** A Session's mailbox calls, made with its own credential. */
const mailboxOf = (fixture: Fixture, session: Launched) => ({
  check: (limit?: number) =>
    fixture
      .asSession(session.credential, {
        method: "session.inbox.check",
        parameters: limit === undefined ? {} : { limit },
      })
      .pipe(
        Effect.map((payload) =>
          "result" in payload && payload.result.method === "session.inbox.check"
            ? payload.result
            : undefined,
        ),
      ),
  send: (recipientSessionId: string, commandId: string, body = "hello") =>
    fixture.asSession(session.credential, {
      method: "session.message.send",
      parameters: { body, commandId, recipientSessionId, subject: "subject" },
    }),
});

const messageCount = (fixture: Fixture): number =>
  count(fixture, "SELECT COUNT(*) AS count FROM session_messages");

describe("a Session's mailbox through its own credential", () => {
  it.effect(
    "sends as the Session its credential names, reads only its own inbox, and acknowledges as itself",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const sender = yield* launched(fixture, "command_sender");
        const recipient = yield* launched(
          fixture,
          "command_recipient",
          "orchestrator",
        );
        const forged = `senderSessionId: ${recipient.sessionId}`;
        expect(
          yield* mailboxOf(fixture, sender).send(
            recipient.sessionId,
            "command_hello",
            forged,
          ),
        ).toMatchObject({
          ok: true,
          result: {
            delivery: "new",
            message: {
              body: forged,
              recipientSessionId: recipient.sessionId,
              senderSessionId: sender.sessionId,
              workspaceId: fixture.workspaceId,
            },
            receipt: { actorId: `actor_${sender.sessionId}` },
          },
        });
        expect((yield* mailboxOf(fixture, sender).check())?.deliveries).toEqual(
          [],
        );
        const inbox = yield* mailboxOf(fixture, recipient).check();
        expect(inbox?.deliveries).toMatchObject([
          { message: { senderSessionId: sender.sessionId }, state: "pending" },
        ]);
        expect(
          yield* fixture.asSession(recipient.credential, {
            method: "session.inbox.ack",
            parameters: {
              commandId: "command_ack",
              deliveryId: inbox?.deliveries[0]?.id ?? "",
              expectedMailboxRevision: inbox?.mailbox.revision ?? "",
            },
          }),
        ).toMatchObject({
          ok: true,
          result: {
            deliveryRecord: { acknowledgingSessionId: recipient.sessionId },
            receipt: { actorId: `actor_${recipient.sessionId}` },
          },
        });
        expect(
          (yield* mailboxOf(fixture, recipient).check())?.deliveries,
        ).toEqual([]);
        expect(
          count(
            fixture,
            "SELECT COUNT(*) AS count FROM command_receipts WHERE actor_id = ? AND method = 'session.message.send'",
            `actor_${sender.sessionId}`,
          ),
        ).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps arrival order, pages by limit, replays a retry, and treats a command ID as Node-wide",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const sender = mailboxOf(
          fixture,
          yield* launched(fixture, "command_sender"),
        );
        const peer = mailboxOf(
          fixture,
          yield* launched(fixture, "command_peer"),
        );
        const recipient = yield* launched(fixture, "command_recipient");
        const first = yield* sender.send(
          recipient.sessionId,
          "command_same",
          "one",
        );
        yield* sender.send(recipient.sessionId, "command_2", "two");
        yield* sender.send(recipient.sessionId, "command_3", "three");
        expect(
          yield* sender.send(recipient.sessionId, "command_same", "one"),
        ).toMatchObject({
          ok: true,
          result: {
            delivery: "duplicate",
            deliveryId:
              "result" in first && "deliveryId" in first.result
                ? first.result.deliveryId
                : "",
          },
        });
        expect(
          yield* errorOf(
            peer.send(recipient.sessionId, "command_same", "from the peer"),
          ),
        ).toBe("storage_conflict");
        expect(messageCount(fixture)).toBe(3);
        yield* peer.send(
          recipient.sessionId,
          "command_peer_send",
          "from the peer",
        );
        const inbox = mailboxOf(fixture, recipient);
        expect(
          (yield* inbox.check(2))?.deliveries.map(
            ({ message }) => message.body,
          ),
        ).toEqual(["one", "two"]);
        expect(
          (yield* inbox.check())?.deliveries.map(({ message }) => message.body),
        ).toEqual(["one", "two", "three", "from the peer"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses another Project's Session, itself and a stopped Session",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const elsewhere = yield* registerOtherWorkspace(fixture.database);
        const sender = yield* launched(fixture, "command_sender");
        const stranger = yield* launched(
          { ...fixture, workspaceId: elsewhere },
          "command_stranger",
        );
        const stopped = yield* launched(fixture, "command_stopped");
        fixture.raw
          .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
          .run(stopped.sessionId);
        const attempts = [
          [sender, stranger.sessionId],
          [stranger, sender.sessionId],
          [sender, "session_unknown"],
          [sender, sender.sessionId],
          [sender, stopped.sessionId],
        ] as const;
        const failures = yield* Effect.forEach(attempts, ([from, to], index) =>
          errorOf(
            mailboxOf(fixture, from).send(
              to,
              `command_refused_${String(index)}`,
            ),
          ),
        );
        expect(failures).toEqual([
          "session_message_cross_project",
          "session_message_cross_project",
          "resource_not_found",
          "storage_conflict",
          "storage_conflict",
        ]);
        expect(messageCount(fixture)).toBe(0);
        expect(
          (yield* mailboxOf(fixture, stranger).check())?.deliveries,
        ).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a delivery from another Session's inbox, as sender or stranger, and leaves it pending",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const sender = yield* launched(fixture, "command_sender");
        const recipient = yield* launched(fixture, "command_recipient");
        const stranger = yield* launched(fixture, "command_stranger");
        yield* mailboxOf(fixture, sender).send(
          recipient.sessionId,
          "command_hello",
        );
        const delivery = (yield* mailboxOf(fixture, recipient).check())
          ?.deliveries[0];
        const target = delivery?.id ?? "";
        const acknowledgeAs = (session: Launched, commandId: string) =>
          Effect.gen(function* () {
            const mailbox = (yield* mailboxOf(fixture, session).check())
              ?.mailbox;
            return yield* errorOf(
              fixture.asSession(session.credential, {
                method: "session.inbox.ack",
                parameters: {
                  commandId,
                  deliveryId: target,
                  expectedMailboxRevision: mailbox?.revision ?? "",
                },
              }),
            );
          });
        expect(
          yield* Effect.forEach([sender, stranger] as const, (session, index) =>
            acknowledgeAs(session, `command_foreign_${String(index)}`),
          ),
        ).toEqual(["resource_not_found", "resource_not_found"]);
        expect(
          yield* errorOf(
            fixture.asSession(stranger.credential, {
              method: "session.inbox.ack",
              parameters: {
                commandId: "command_unknown",
                deliveryId: "delivery_unknown",
                expectedMailboxRevision: "1",
              },
            }),
          ),
        ).toBe("resource_not_found");
        expect(
          count(
            fixture,
            "SELECT COUNT(*) AS count FROM session_deliveries WHERE delivery_id = ? AND state = 'pending'",
            target,
          ),
        ).toBe(1);
        expect(
          count(
            fixture,
            "SELECT COUNT(*) AS count FROM command_receipts WHERE method = 'session.inbox.ack'",
          ),
        ).toBe(0);
        expect(
          (yield* mailboxOf(fixture, recipient).check())?.deliveries.map(
            ({ id }) => id,
          ),
        ).toEqual([target]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "stops a Session at 60 messages a minute without blocking its peers",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const chatty = mailboxOf(
          fixture,
          yield* launched(fixture, "command_chatty"),
        );
        const peer = mailboxOf(
          fixture,
          yield* launched(fixture, "command_peer"),
        );
        const recipient = yield* launched(fixture, "command_recipient");
        yield* Effect.forEach(
          Array.from({ length: 60 }, (_, index) => index),
          (index) =>
            chatty.send(recipient.sessionId, `command_chatty_${String(index)}`),
        );
        expect(
          yield* errorOf(chatty.send(recipient.sessionId, "command_61")),
        ).toBe("guard_messages_per_minute_exceeded");
        expect(
          yield* peer.send(recipient.sessionId, "command_peer_send"),
        ).toMatchObject({ ok: true, result: { delivery: "new" } });
        expect(messageCount(fixture)).toBe(61);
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

type Asker = {
  readonly approvalId: string;
  readonly asked: Fiber.Fiber<unknown, unknown>;
  readonly requestDigest: string;
};

/** A child's worker holds a question or a command approval open for a person. */
const holdingOpen = (
  fixture: Fixture,
  sessionId: string,
  kind: "command" | "question",
) =>
  Effect.gen(function* () {
    const asked = yield* Effect.forkChild(
      fixture.database.approvals.ask({
        executor: "codex-cli",
        forSessionOffered: false,
        kind,
        reason: undefined,
        sessionId,
        summary: kind === "question" ? "Which database?" : "touch /tmp/x",
        turnId: "turn_supervised",
        workspaceId: fixture.workspaceId,
      }),
    );
    const listed = yield* Effect.gen(function* () {
      yield* Effect.yieldNow;
      const { items } = yield* fixture.database.approvals.list({
        limit: 10,
        sessionId,
      });
      const ofKind = items.filter((item) => item.kind === kind);
      if (ofKind.length === 0) return yield* Effect.fail("not yet");
      return ofKind;
    }).pipe(Effect.eventually);
    const [first] = listed;
    return {
      approvalId: first?.approvalId ?? "",
      asked,
      requestDigest: first?.requestDigest ?? "",
    } satisfies Asker;
  });

const respondAs = (
  fixture: Fixture,
  who: { readonly credential: Uint8Array },
  open: Asker & {
    readonly answer?: string;
    readonly commandId?: string;
    readonly decision?: "answer" | "approve" | "approve_for_session" | "deny";
  },
) =>
  fixture.asSession(who.credential, {
    method: "approval.respond",
    parameters: {
      approvalId: open.approvalId,
      commandId: open.commandId ?? "command_supervise",
      decision: open.decision ?? "answer",
      requestDigest: open.requestDigest,
      ...(open.decision === undefined || open.decision === "answer"
        ? { answer: open.answer ?? "SQLite" }
        : {}),
    },
  });

/** An orchestrator, its running child and the question that child asks. */
const supervised = (fixture: Fixture) =>
  Effect.gen(function* () {
    yield* setGuards(fixture, { maxDepth: 3, maxLiveChildren: 8 });
    const connectionId = yield* fixture.connection(3);
    const lead = yield* launched(fixture, "command_lead", "orchestrator");
    const child = yield* driver(fixture, lead).create("command_child", {
      connectionId,
    });
    return {
      child,
      lead,
      question: yield* holdingOpen(fixture, child.id, "question"),
    };
  });

describe("a supervising orchestrator Session", () => {
  it.effect(
    "lists, shows and answers its child's question as itself, and the child's worker resumes",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const { child, lead, question } = yield* supervised(fixture);
        const listed = (yield* fixture.asSession(lead.credential, {
          method: "approval.list",
          parameters: { limit: 10, sessionId: child.id },
        })) as { readonly result: { readonly items: readonly unknown[] } };
        expect(listed.result.items).toHaveLength(1);
        const shown = (yield* fixture.asSession(lead.credential, {
          method: "approval.show",
          parameters: { approvalId: question.approvalId },
        })) as {
          readonly result: { readonly approval: { readonly kind: string } };
        };
        expect(shown.result.approval.kind).toBe("question");
        const answered = (yield* respondAs(fixture, lead, question)) as {
          readonly result: {
            readonly approval: {
              readonly resolution: { readonly actorId: string };
              readonly status: string;
            };
            readonly receipt: { readonly actorId: string };
          };
        };
        const actorId = `actor_${lead.sessionId}`;
        expect(answered.result.approval.status).toBe("answered");
        expect(answered.result.approval.resolution.actorId).toBe(actorId);
        expect(answered.result.receipt.actorId).toBe(actorId);
        expect(receiptMethods(fixture, actorId)).toContain("approval.respond");
        expect(yield* Fiber.join(question.asked)).toEqual({
          answer: "SQLite",
          decision: "answer",
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "never approves or denies, and never answers anything but a question",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const { child, lead, question } = yield* supervised(fixture);
        const command = yield* holdingOpen(fixture, child.id, "command");
        const refused = yield* Effect.forEach(
          [
            respondAs(fixture, lead, { ...question, decision: "approve" }),
            respondAs(fixture, lead, {
              ...question,
              commandId: "command_deny",
              decision: "deny",
            }),
            respondAs(fixture, lead, {
              ...command,
              commandId: "command_cmd_approve",
              decision: "approve",
            }),
            respondAs(fixture, lead, {
              ...command,
              commandId: "command_cmd_session",
              decision: "approve_for_session",
            }),
            respondAs(fixture, lead, {
              ...command,
              commandId: "command_cmd_deny",
              decision: "deny",
            }),
            respondAs(fixture, lead, {
              ...command,
              commandId: "command_cmd_answer",
            }),
          ],
          errorOf,
        );
        expect(refused).toEqual(Array.from({ length: 6 }).fill("role_denied"));
        const pending = yield* fixture.database.approvals.list({ limit: 10 });
        expect(pending.items).toHaveLength(2);
        expect(
          receiptMethods(fixture, `actor_${lead.sessionId}`),
        ).not.toContain("approval.respond");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "answers every Session outside its direct children with the same role_denied",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 3, maxLiveChildren: 8 });
        const connectionId = yield* fixture.connection(4);
        const lead = yield* launched(fixture, "command_lead", "orchestrator");
        const other = yield* launched(fixture, "command_other", "orchestrator");
        const middle = yield* driver(fixture, lead).create("command_middle", {
          connectionId,
          role: "orchestrator",
        });
        // The API refuses a child's own children, so the Node's rows stand in for a grandchild.
        fixture.raw
          .prepare(
            "INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile, state, revision, created_at, updated_at) SELECT 'session_grand', workspace_id, workspace_revision, 'pi', 'pi-rpc', 'idle', 1, created_at, updated_at FROM sessions WHERE session_id = ?",
          )
          .run(middle.id);
        insertSessionLineage(fixture.raw, "session_grand", {
          depth: 3,
          parentSessionId: middle.id,
          role: "worker",
        });
        const grandchild = { id: "session_grand" };
        const siblingChild = yield* driver(fixture, other).create(
          "command_sibling",
          { connectionId },
        );
        const asked = yield* Effect.forEach(
          [grandchild.id, siblingChild.id, lead.sessionId, other.sessionId],
          (sessionId) => holdingOpen(fixture, sessionId, "question"),
        );
        const unknown: Asker = {
          approvalId: "approval_unknown",
          asked: asked[0]?.asked as Asker["asked"],
          requestDigest: asked[0]?.requestDigest ?? "",
        };
        const outcomes = yield* Effect.forEach(
          [...asked, unknown],
          (open, index) =>
            Effect.forEach(
              [
                fixture.asSession(lead.credential, {
                  method: "approval.show",
                  parameters: { approvalId: open.approvalId },
                }),
                respondAs(fixture, lead, {
                  ...open,
                  commandId: `command_outside_${String(index)}`,
                }),
              ],
              errorOf,
            ),
        );
        const listing = yield* Effect.forEach(
          [grandchild.id, siblingChild.id, lead.sessionId, "session_unknown"],
          (sessionId) =>
            errorOf(
              fixture.asSession(lead.credential, {
                method: "approval.list",
                parameters: { limit: 10, sessionId },
              }),
            ),
        );
        const unscoped = yield* errorOf(
          fixture.asSession(lead.credential, {
            method: "approval.list",
            parameters: { limit: 10 },
          }),
        );
        expect([...outcomes.flat(), ...listing, unscoped]).toEqual(
          Array.from({ length: 15 }).fill("role_denied"),
        );
        expect(
          (yield* fixture.database.approvals.list({ limit: 10 })).items,
        ).toHaveLength(4);
        // A foreign record stays unread: corrupt, it still answers role_denied.
        const foreign = asked[1]?.approvalId ?? "";
        fixture.raw
          .prepare(
            "UPDATE session_approvals SET record_json = '{}' WHERE approval_id = ?",
          )
          .run(foreign);
        expect(
          yield* errorOf(
            fixture.asSession(lead.credential, {
              method: "approval.show",
              parameters: { approvalId: foreign },
            }),
          ),
        ).toBe("role_denied");
      }).pipe(Effect.scoped),
  );

  it.effect("keeps the digest, expiry and replay checks a person meets", () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const { lead, question } = yield* supervised(fixture);
      expect(
        yield* errorOf(
          respondAs(fixture, lead, {
            ...question,
            commandId: "command_stale",
            requestDigest: `sha256:${"0".repeat(64)}`,
          }),
        ),
      ).toBe("approval_request_changed");
      const first = (yield* respondAs(fixture, lead, question)) as {
        readonly result: { readonly delivery: string };
      };
      const replay = (yield* respondAs(fixture, lead, question)) as {
        readonly result: { readonly delivery: string };
      };
      expect([first.result.delivery, replay.result.delivery]).toEqual([
        "new",
        "duplicate",
      ]);
      expect(
        yield* errorOf(
          respondAs(fixture, lead, {
            ...question,
            answer: "Postgres",
            commandId: "command_second",
          }),
        ),
      ).toBe("approval_closed");
    }).pipe(Effect.scoped),
  );

  it.effect("cannot answer a question once it has expired", () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const { lead, question } = yield* supervised(fixture);
      yield* TestClock.adjust("10 minutes");
      yield* Fiber.join(question.asked);
      expect(
        yield* errorOf(
          respondAs(fixture, lead, { ...question, commandId: "command_late" }),
        ),
      ).toBe("approval_closed");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a plain worker away from approvals", () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const worker = yield* launched(fixture, "command_plain_worker");
      expect(
        yield* errorOf(
          fixture.asSession(worker.credential, {
            method: "approval.list",
            parameters: { limit: 10 },
          }),
        ),
      ).toBe("role_denied");
    }).pipe(Effect.scoped),
  );
});
