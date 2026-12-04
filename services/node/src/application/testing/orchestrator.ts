import {
  DEFAULT_SESSION_GUARD_LIMITS,
  type SessionGuardLimits,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { sessionPrincipalFixture } from "./session-principal.js";

export { errorOf } from "./board-session.js";

/** What the Session principal tests share: an operator's Sessions, the Project guard and an orchestrator's driver. */
export type Fixture = Effect.Success<typeof sessionPrincipalFixture>;

/** A worker unless the test asks for an orchestrator, which holds its own manager slot. */
export const createSession = (
  fixture: Fixture,
  commandId: string,
  role: "orchestrator" | "worker" = "worker",
) =>
  fixture
    .operator({
      method: "session.create",
      parameters: {
        commandId,
        expectedRevision: "0",
        ...(role === "worker"
          ? { role }
          : { labels: { owner: commandId }, role }),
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
export const launched = (
  fixture: Fixture,
  commandId: string,
  role: "orchestrator" | "worker" = "worker",
) =>
  Effect.gen(function* () {
    const sessionId = yield* createSession(fixture, commandId, role);
    fixture.run(sessionId);
    return { ...(yield* fixture.launch(sessionId)), sessionId };
  });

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

export const CODING_WORKTREE = { baseRef: "main" } as const;

type ChildExtra = {
  readonly connectionId?: string;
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
