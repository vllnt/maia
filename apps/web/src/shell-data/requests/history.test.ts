import { EXECUTOR_IDS } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import type { ConversationMessage } from "../../preview-shell";

import {
  type ApprovalRecord,
  deciderOf,
  settledOf,
  withSettled,
} from "./history";

const DIGEST = `sha256:${"b".repeat(64)}`;

const recordOf = (fields: Partial<ApprovalRecord> = {}): ApprovalRecord => ({
  approvalId: "approval_one",
  createdAt: "2026-12-07T10:00:00.000Z",
  executor: EXECUTOR_IDS.claudeCode,
  expiresAt: "2026-12-07T11:00:00.000Z",
  forSessionOffered: false,
  kind: "command",
  requestDigest: DIGEST,
  resolution: {
    actorId: "actor_local_user",
    reason: "  Push to a branch first.  ",
    resolvedAt: "2026-12-07T10:05:00.000Z",
  },
  revision: "2",
  schemaVersion: "maia.approval/v1",
  sessionId: "session_one",
  status: "denied",
  summary: "git push origin main",
  turnId: "turn_one",
  workspaceId: "workspace_one",
  ...fields,
});

const message = (
  id: string,
  kind: "assistant" | "person",
  turnId?: string,
): ConversationMessage => ({
  id,
  kind,
  text: id,
  ...(turnId === undefined ? {} : { turnId }),
});

describe("settledOf", () => {
  it("keeps a decline as declined, by You, with when and its trimmed feedback", () => {
    expect(settledOf(recordOf())).toStrictEqual({
      at: "2026-12-07T10:05:00.000Z",
      by: "You",
      outcome: "declined",
      reason: "Push to a branch first.",
      summary: "git push origin main",
    });
  });

  it("names each outcome and who decided, and keeps a pending one out", () => {
    expect(
      settledOf(
        recordOf({ resolution: undefined, revision: "1", status: "pending" }),
      ),
    ).toBeUndefined();
    const approved = settledOf(
      recordOf({
        resolution: {
          actorId: "principal_bot",
          resolvedAt: "2026-12-07T10:06:00.000Z",
        },
        status: "approved",
      }),
    );
    expect(approved).toMatchObject({
      by: "principal_bot",
      outcome: "approved",
    });
    expect(approved).not.toHaveProperty("reason");
    expect(
      settledOf(
        recordOf({
          resolution: {
            actorId: "node",
            resolvedAt: "2026-12-07T11:00:00.000Z",
          },
          status: "expired",
        }),
      ),
    ).toMatchObject({ by: "the Node", outcome: "expired" });
    expect(
      settledOf(
        recordOf({
          kind: "question",
          resolution: {
            actorId: "actor_local_user",
            answer: "Yes",
            resolvedAt: "2026-12-07T10:07:00.000Z",
          },
          status: "answered",
        }),
      ),
    ).toMatchObject({ outcome: "answered" });
    expect(deciderOf("person_alex", "person_alex")).toBe("You");
  });
});

describe("withSettled", () => {
  it("places each settled approval after the last message of its turn, oldest first, and one of an unknown turn at the end", () => {
    const messages = [
      message("m1", "person", "turn_one"),
      message("m2", "assistant", "turn_one"),
      message("m3", "person", "turn_two"),
    ];
    const shown = withSettled(messages, [
      recordOf({
        approvalId: "approval_later",
        createdAt: "2026-12-07T10:01:00.000Z",
      }),
      recordOf(),
      recordOf({ approvalId: "approval_gone", turnId: "turn_old" }),
      recordOf({
        approvalId: "approval_open",
        resolution: undefined,
        revision: "1",
        status: "pending",
      }),
    ]);
    expect(shown.map(({ id }) => id)).toStrictEqual([
      "m1",
      "m2",
      "approval-approval_one",
      "approval-approval_later",
      "m3",
      "approval-approval_gone",
    ]);
  });

  it("returns the transcript itself without a settled approval", () => {
    const messages = [message("m1", "person", "turn_one")];
    expect(withSettled(messages)).toBe(messages);
    expect(
      withSettled(messages, [
        recordOf({ resolution: undefined, revision: "1", status: "pending" }),
      ]),
    ).toBe(messages);
  });
});
