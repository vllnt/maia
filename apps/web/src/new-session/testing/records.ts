import { type Sent, sessionRecord } from "../../testing/fake-page";

export const AT = "2026-11-23T08:00:00.000Z";

export const workspace = (
  id: string,
  kind: "git-worktree" | "local-main",
  state = "ready",
) => ({
  createdAt: AT,
  id,
  kind,
  name: id,
  projectId: "project_one",
  revision: "1",
  schemaVersion: 1,
  state,
  updatedAt: AT,
});

export const receipt = (
  commandId: unknown,
  method: string,
  target: string,
) => ({
  actorId: "actor_panel",
  aggregateRevision: "1",
  commandId,
  createdAt: AT,
  eventCursor: "1",
  method,
  receiptId: `receipt_${String(commandId)}`,
  schemaVersion: 1,
  state: "succeeded",
  target: { id: target, type: method.startsWith("turn") ? "turn" : "session" },
  updatedAt: AT,
});

const payloadOf = (sent: Sent): object =>
  Reflect.get(JSON.parse(sent.body), "payload") as object;
export const methodOf = (sent: Sent): string =>
  String(Reflect.get(payloadOf(sent), "method"));
export const parametersOf = (sent: Sent): Record<string, unknown> =>
  Reflect.get(payloadOf(sent), "parameters") as Record<string, unknown>;

export type Refusal = {
  readonly code: string;
  readonly message: string;
  readonly status: number;
};

export const NOT_REGISTERED: Refusal = {
  code: "command_not_implemented",
  message: "The harness-a executor is not registered on this node.",
  status: 404,
};

/** A Session of the fake Node in a state, with the failure a failed one records. */
export const session = (id: string, revision: string, state: string) =>
  sessionRecord(id, {
    ...(state === "failed"
      ? {
          failure: {
            code: "worker_start_failed",
            message: "The executor would not start.",
          },
        }
      : {}),
    revision,
    state,
    workspaceId: "workspace_main",
  });
