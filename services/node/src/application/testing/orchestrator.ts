import {
  DEFAULT_SESSION_GUARD_LIMITS,
  type SessionGuardLimits,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { sessionPrincipalFixture } from "./session-principal.js";

export { errorOf } from "./board-session.js";

export const CODING_WORKTREE = { baseRef: "main" } as const;

/** What the Session principal tests share: an operator's Sessions, the Project guard and an orchestrator's driver. */
export type Fixture = Effect.Success<typeof sessionPrincipalFixture>;

const createWith = (
  fixture: Fixture,
  commandId: string,
  extra: Readonly<Record<string, unknown>>,
) =>
  fixture
    .operator({
      method: "session.create",
      parameters: {
        commandId,
        expectedRevision: "0",
        ...extra,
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

/** A worker unless the test asks for an orchestrator, which holds its own manager slot. */
export const createSession = (
  fixture: Fixture,
  commandId: string,
  role: "orchestrator" | "worker" = "worker",
) =>
  createWith(
    fixture,
    commandId,
    role === "worker" ? { role } : { labels: { owner: commandId }, role },
  );

const running = (fixture: Fixture, created: Effect.Effect<string, unknown>) =>
  Effect.gen(function* () {
    const sessionId = yield* created;
    fixture.run(sessionId);
    return { ...(yield* fixture.launch(sessionId)), sessionId };
  });

/** A Session created by the operator, running, with the credential its launch got. */
export const launched = (
  fixture: Fixture,
  commandId: string,
  role: "orchestrator" | "worker" = "worker",
) => running(fixture, createSession(fixture, commandId, role));

/** An orchestrator that writes in its own worktree on `connectionId`, running, with its credential. */
export const launchedCodingLead = (
  fixture: Fixture,
  commandId: string,
  connectionId: string,
) =>
  running(
    fixture,
    createWith(fixture, commandId, {
      connectionId,
      labels: { owner: commandId },
      role: "orchestrator",
      worktree: CODING_WORKTREE,
    }),
  );

/** The operator previews the change and confirms that same preview. */
export const setGuards = (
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

export const count = (
  fixture: Fixture,
  sql: string,
  ...values: string[]
): number =>
  Number(
    (
      fixture.raw.prepare(sql).get(...values) as {
        readonly count: bigint | number;
      }
    ).count,
  );

export type ChildSession = {
  readonly id: string;
  readonly revision: string;
  readonly state: string;
};

export const sessionOf = (payload: unknown): ChildSession =>
  (payload as { readonly result: { readonly session: ChildSession } }).result
    .session;

type ChildExtra = {
  readonly connectionId?: string;
  readonly mcpServers?: readonly string[];
  readonly model?: string;
  readonly role?: "orchestrator";
  readonly worktree?: typeof CODING_WORKTREE;
};

/** Creates a child bound to `connectionId`, in the orchestrator's own Workspace, as the orchestrator. */
const createAs =
  (fixture: Fixture, lead: Parameters<typeof driver>[1]) =>
  (commandId: string, extra: ChildExtra = {}) =>
    fixture
      .asSession(lead.credential, {
        method: "session.create",
        parameters: {
          commandId,
          expectedRevision: "0",
          workspaceId: fixture.workspaceId,
          ...extra,
        },
      })
      .pipe(Effect.map(sessionOf));

/** What an orchestrator does to its children, as the orchestrator Session. */
export const driver = (
  fixture: Fixture,
  lead: { readonly credential: Uint8Array },
) => ({
  create: createAs(fixture, lead),
  start: (child: ChildSession, commandId: string) =>
    fixture.asSession(lead.credential, {
      method: "session.start",
      parameters: {
        commandId,
        expectedRevision: child.revision,
        sessionId: child.id,
      },
    }),
});

/** A child the orchestrator created and started, with its first turn sent; returns that turn's ID. */
export const startedChild = (
  fixture: Fixture,
  lead: { readonly credential: Uint8Array },
  named: { readonly connectionId: string; readonly name: string },
) =>
  Effect.gen(function* () {
    const { connectionId, name } = named;
    const drive = driver(fixture, lead);
    const child = yield* drive.create(`command_${name}`, { connectionId });
    yield* drive.start(child, `command_${name}_start`);
    const shown = sessionOf(
      yield* fixture.asSession(lead.credential, {
        method: "session.show",
        parameters: { sessionId: child.id },
      }),
    );
    const sent = yield* fixture.asSession(lead.credential, {
      method: "turn.send",
      parameters: {
        commandId: `command_${name}_turn`,
        expectedRevision: shown.revision,
        input: { text: "Begin.", type: "text" },
        sessionId: child.id,
      },
    });
    return (
      sent as { readonly result: { readonly turn: { readonly id: string } } }
    ).result.turn.id;
  });

/** A child its orchestrator started and stopped, with the stop request to replay. */
export const stoppedChild = (fixture: Fixture) =>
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
