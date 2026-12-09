import { readFileSync } from "node:fs";

import { SESSION_ATTENTION_VALUES } from "@maiaos/protocol";
import type { Session } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { entryOf } from "../testing/session-fixtures";
import { RECOVERY_STOPPED } from "../words";

import {
  bucketOf,
  failureDetailOf,
  inputKindOf,
  markOf,
  reasonOf,
  recoveryOf,
  type SessionAttention,
  type SessionStatus,
  statusOf,
  THREAD_BUCKETS,
  type ThreadBucket,
} from "./buckets";

const STATUS_BUCKETS: readonly (readonly [SessionStatus, ThreadBucket])[] = [
  ["starting", "working"],
  ["working", "working"],
  ["compacting", "working"],
  ["idle", "idle"],
  ["unknown", "idle"],
  ["waiting", "idle"],
  ["question", "needsYou"],
  ["approval", "needsYou"],
  ["error", "needsYou"],
  ["rate_limited", "needsYou"],
  ["done", "done"],
  ["ended", "done"],
];

const ATTENTION_BUCKETS: readonly (readonly [
  SessionAttention,
  ThreadBucket,
])[] = [
  ["failed", "needsYou"],
  ["approval_pending", "needsYou"],
  ["question", "needsYou"],
  ["turn_failed", "needsYou"],
  ["stalled", "needsYou"],
  ["settled_unreviewed", "done"],
];

/** The protocol's status literals, read where the protocol declares them. */
const protocolStatuses = (): readonly string[] => {
  const source = readFileSync(
    new URL(
      "../../../../packages/protocol/src/event/session-activity-effect-schema.ts",
      import.meta.url,
    ),
    "utf8",
  );
  const [, list = ""] =
    /sessionStatusEffectSchema = Schema\.Literals\(\[([^\]]*)\]\)/u.exec(
      source,
    ) ?? [];
  return [...list.matchAll(/"([a-z_]+)"/gu)].map(([, literal = ""]) => literal);
};

describe("bucketOf", () => {
  it.each(STATUS_BUCKETS)("puts status %s in %s", (status, bucket) => {
    expect(bucketOf(entryOf({ status }))).toBe(bucket);
  });

  it.each(ATTENTION_BUCKETS)(
    "puts a working Session flagged %s in %s",
    (attention, bucket) => {
      expect(bucketOf(entryOf({ status: "working" }, attention))).toBe(bucket);
    },
  );

  it("is total over every status literal of the protocol", () => {
    const statuses = protocolStatuses();
    expect(statuses.length).toBeGreaterThan(0);
    expect(statuses.toSorted()).toEqual(
      STATUS_BUCKETS.map(([status]) => status).toSorted(),
    );
    statuses.forEach((status) => {
      // A status the table lacks makes this throw, so a new literal fails here.
      const bucket = bucketOf(entryOf({ status: status as SessionStatus }));
      expect(THREAD_BUCKETS).toContain(bucket);
    });
  });

  it("is total over every attention value of the protocol", () => {
    expect(SESSION_ATTENTION_VALUES.toSorted()).toEqual(
      ATTENTION_BUCKETS.map(([attention]) => attention).toSorted(),
    );
    SESSION_ATTENTION_VALUES.forEach((attention) => {
      expect(THREAD_BUCKETS).toContain(
        bucketOf(entryOf({ status: "idle" }, attention)),
      );
    });
  });

  it("reads a record without a status from its state", () => {
    const states: readonly (readonly [Session["state"], ThreadBucket])[] = [
      ["idle", "idle"],
      ["interrupted", "idle"],
      ["starting", "working"],
      ["running", "working"],
      ["recovering", "working"],
      ["stopping", "working"],
      ["waiting-approval", "needsYou"],
      ["failed", "needsYou"],
      ["stopped", "done"],
    ];
    states.forEach(([state, bucket]) => {
      expect(bucketOf(entryOf({ state }))).toBe(bucket);
    });
  });

  it("puts a stopped Session in done, even when its status is idle", () => {
    expect(bucketOf(entryOf({ state: "stopped", status: "idle" }))).toBe(
      "done",
    );
  });

  it("puts a Session with an archived or removed worktree in done", () => {
    const worktree = {
      baseRef: "main",
      baseRevision: "a".repeat(40),
      branch: "maia/one",
      setup: "none",
    } as const;
    expect(
      bucketOf(
        entryOf({
          status: "idle",
          worktree: { ...worktree, state: "archived" },
        }),
      ),
    ).toBe("done");
    expect(
      bucketOf(
        entryOf({
          status: "idle",
          worktree: { ...worktree, state: "removed" },
        }),
      ),
    ).toBe("done");
    expect(
      bucketOf(
        entryOf({ status: "idle", worktree: { ...worktree, state: "active" } }),
      ),
    ).toBe("idle");
  });

  it("keeps a Session that needs a person in needsYou, even when it stopped", () => {
    expect(bucketOf(entryOf({ state: "stopped", status: "error" }))).toBe(
      "needsYou",
    );
  });

  it("keeps an idle Session with no attention in idle", () => {
    expect(bucketOf(entryOf({ status: "idle" }))).toBe("idle");
  });
});

describe("markOf", () => {
  it("marks a question or an approval as input", () => {
    expect(markOf(entryOf({ status: "question" }))).toBe("input");
    expect(markOf(entryOf({ status: "approval" }))).toBe("input");
    expect(markOf(entryOf({ status: "working" }, "approval_pending"))).toBe(
      "input",
    );
  });

  it("marks an error, a failed turn or a stall as blocked", () => {
    expect(markOf(entryOf({ status: "error" }))).toBe("blocked");
    expect(markOf(entryOf({ status: "working" }, "turn_failed"))).toBe(
      "blocked",
    );
    expect(markOf(entryOf({ status: "working" }, "stalled"))).toBe("blocked");
  });

  it("marks nothing for a Session that needs no one, nor for a usage pause", () => {
    expect(markOf(entryOf({ status: "working" }))).toBeUndefined();
    expect(markOf(entryOf({ status: "rate_limited" }))).toBeUndefined();
    expect(markOf(entryOf({ status: "done" }, "settled_unreviewed"))).toBe(
      undefined,
    );
  });
});

describe("reasonOf", () => {
  it("names a question, an approval and an error", () => {
    expect(reasonOf(entryOf({ status: "question" }))).toBe(
      "Asked you a question",
    );
    expect(reasonOf(entryOf({ status: "approval" }))).toBe("Approval needed");
    expect(reasonOf(entryOf({ status: "working" }, "approval_pending"))).toBe(
      "Approval needed",
    );
    const failed = entryOf({
      failure: { code: "internal_error", message: "The runtime exited." },
      state: "failed",
    });
    expect(reasonOf(failed)).toBe("Failed");
    expect(failureDetailOf(failed)).toBe("The runtime exited.");
  });

  it("never puts the Node's raw error in the line: a busy Node says so, and the raw words stay for a details view", () => {
    const busy = entryOf({
      failure: {
        code: "saturated",
        message:
          "The integration authorization reached its maximum unsettled permits.",
      },
      state: "failed",
    });
    expect(reasonOf(busy)).toBe("Failed: the Node was busy");
    expect(failureDetailOf(busy)).toBe(
      "The integration authorization reached its maximum unsettled permits.",
    );
    expect(failureDetailOf(entryOf({ status: "idle" }))).toBeUndefined();
  });

  it("names the model a provider refused, from the Session's own record", () => {
    const refused = entryOf({
      executor: {
        connectionId: "connection_codex",
        kind: "codex-cli",
        model: "unserved-model-1",
      },
      failure: {
        code: "model_rejected",
        message: "The model provider does not serve model 'unserved-model-1'.",
      },
      state: "failed",
    });
    expect(reasonOf(refused)).toBe(
      "Failed: the provider does not serve model 'unserved-model-1'",
    );
    expect(
      reasonOf(
        entryOf({
          failure: { code: "model_rejected", message: "Refused." },
          state: "failed",
        }),
      ),
    ).toBe("Failed: the provider does not serve this model");
  });

  it("falls back to words of its own when no error text is carried", () => {
    expect(reasonOf(entryOf({ status: "error" }))).toBe("Failed");
    expect(reasonOf(entryOf({ status: "working" }, "stalled"))).toBe(
      "Stalled without progress",
    );
  });

  it("gives no reason to a Session that needs no one", () => {
    expect(reasonOf(entryOf({ status: "idle" }))).toBeUndefined();
  });
});

describe("a Session the Node recovers", () => {
  const exhausted = {
    code: "recovery_exhausted",
    message: "The runtime kept ending before it was ready.",
  };

  it("works while the Node retries, though its status reads starting", () => {
    const retrying = entryOf({ state: "recovering", status: "starting" });
    expect(recoveryOf(retrying.session)).toBe("recovering");
    expect(bucketOf(retrying)).toBe("working");
    expect(reasonOf(retrying)).toBeUndefined();
    expect(recoveryOf(entryOf({ status: "starting" }).session)).toBeUndefined();
  });

  it("needs you once the Node stopped retrying, and keeps the Node's words for the details", () => {
    const stopped = entryOf({
      recovery: exhausted,
      state: "recovering",
      status: "starting",
    });
    expect(recoveryOf(stopped.session)).toBe("stopped");
    expect(markOf(stopped)).toBe("blocked");
    expect(bucketOf(stopped)).toBe("needsYou");
    expect(reasonOf(stopped)).toBe(RECOVERY_STOPPED);
    expect(failureDetailOf(stopped)).toBe(exhausted.message);
  });
});

describe("a plan waiting for approval", () => {
  it("needs you once a plan-mode Session finished its turn, and rests while it works or before it ran", () => {
    const plan = (fields: Partial<Session>) =>
      entryOf({ permission: "plan", state: "idle", status: "idle", ...fields });
    const done = plan({ latestTurnState: "completed" });
    expect(bucketOf(done)).toBe("needsYou");
    expect(reasonOf(done)).toBe("Plan ready for your approval");
    expect(inputKindOf(done)).toBe("plan");
    expect(bucketOf(plan({}))).toBe("idle");
    expect(
      bucketOf(
        plan({
          latestTurnState: "running",
          state: "running",
          status: "working",
        }),
      ),
    ).toBe("working");
    expect(
      bucketOf(
        entryOf({
          latestTurnState: "completed",
          state: "idle",
          status: "idle",
        }),
      ),
    ).toBe("idle");
  });
});

describe("statusOf", () => {
  it("prefers the status the record carries", () => {
    expect(
      statusOf(entryOf({ state: "running", status: "compacting" }).session),
    ).toBe("compacting");
  });
});
