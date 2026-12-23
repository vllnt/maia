import type { Sent } from "../../../testing/fake-page";

export const CODING = {
  executor: { connectionId: "connection_one", kind: "claude-code" },
  worktree: {
    baseRef: "main",
    baseRevision: "a".repeat(40),
    branch: "maia/one",
    setup: "none",
    state: "active",
  },
} as const;

export const payloadOf = (sent: Sent) => {
  const payload: unknown = Reflect.get(JSON.parse(sent.body), "payload");
  return {
    method: String(Reflect.get(new Object(payload), "method")),
    parameters: new Object(Reflect.get(new Object(payload), "parameters")),
  };
};

export const GIT = {
  ahead: 1,
  baseRef: "main",
  baseRevision: "a".repeat(40),
  behind: 0,
  branch: "maia/one",
  changedFiles: 0,
  dirty: false,
  headRevision: "b".repeat(40),
  method: "session.git.status",
  observedAt: "2026-12-06T11:00:00.000Z",
  sessionId: "session_one",
};

/** The Session's harness runs one job the Session waits on. */
export const BACKGROUND = {
  jobs: [
    {
      id: "job_watch",
      kind: "monitor",
      label: "Watch the build",
      marked: true,
      startedAt: "2026-12-06T10:00:00.000Z",
      state: "running",
      stoppable: true,
    },
  ],
  method: "session.background.list",
  observed: true,
  observedAt: "2026-12-06T11:00:00.000Z",
  sessionId: "session_one",
};

/** The Node's answer to a read it does not serve: refused, not offered, gone quiet or busy. */
export const REFUSALS = {
  busy: [{ code: "saturated", message: "Busy." }, 429],
  denied: [{ code: "role_denied", message: "Not this role." }, 403],
  failed: [{ code: "configuration_invalid", message: "Broken." }, 500],
  offline: [{ code: "node_unavailable", message: "No reply." }, 503],
  repository: [
    { code: "repository_invalid", message: "Worktree is gone." },
    409,
  ],
  unavailable: [{ code: "unsupported_method", message: "Not here." }, 404],
} as const;

export type Refusal = keyof typeof REFUSALS;

/** Which state filter a `session.list` read asked for: the running children or the earlier ones. */
export const filterOf = (parameters: object) =>
  [Reflect.get(parameters, "states")].flat().includes("running")
    ? "running"
    : "earlier";
