import { Layer } from "effect";

import { Connection, makeConnection } from "../../../connection";
import {
  type fakePage,
  type Sent,
  sessionRecord,
  succeeded,
} from "../../../testing/fake-page";
import type { ForkPreview } from "../map";

export const layerOf = (page: ReturnType<typeof fakePage>) =>
  Layer.succeed(Connection, makeConnection(page.platform));

export const PREVIEW: ForkPreview = {
  commandId: "command_one",
  expectedRevision: "4",
  inputDigest: "a".repeat(64),
  method: "session.fork.preview",
  path: "context-handoff",
  proof: "b".repeat(43),
  sessionId: "session_one",
  turnId: "turn_three",
  validUntil: "2026-11-26T18:45:00.000Z",
};

const WORKTREE = {
  baseRef: "main",
  baseRevision: "a".repeat(40),
  branch: "maia/one",
  setup: "none",
  state: "active",
} as const;

/** What a coding Session carries: an executor and its worktree. */
const CODING = {
  executor: { connectionId: "connection_one", kind: "claude-code" },
  worktree: WORKTREE,
} as const;

export const methodOf = (sent: Sent): string =>
  String(Reflect.get(Reflect.get(JSON.parse(sent.body), "payload"), "method"));

/** A Node where `session_one` has a worktree and `session_two` has none. */
export const codingNode = (sent: Sent): Response => {
  if (methodOf(sent) === "session.diff")
    return succeeded(sent, {
      files: [{ additions: 1, deletions: 0, path: "src/one.ts" }],
      method: "session.diff",
    });
  const sessionId = sent.body.includes('"session_one"')
    ? "session_one"
    : "session_two";
  return succeeded(sent, {
    method: "session.show",
    session: sessionRecord(
      sessionId,
      sessionId === "session_one" ? CODING : {},
    ),
  });
};
