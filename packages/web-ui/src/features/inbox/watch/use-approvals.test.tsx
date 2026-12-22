import { MAX_INBOX_PAGE_SIZE } from "@maiaos/sdk";
import { Effect, Queue } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { scriptedReads } from "../../../testing/scripted-reads.js";
import {
  answerWith,
  type Script,
} from "../../../testing/scripted-transport.js";
import {
  inboxReply,
  listReply,
  makeApproval,
  makeMustRead,
  makeProposalItem,
} from "../testing/approval-fixtures.js";

import {
  type ApprovalsSnapshot,
  type ApprovalsState,
  followApprovals,
  INBOX_LIMIT,
  INBOX_POLL_SECONDS,
  type Wake,
} from "./use-approvals.js";

const step = Effect.andThen(TestClock.adjust("100 millis"), Effect.yieldNow);

const wait = (seconds: number) =>
  Effect.forEach(Array.from({ length: seconds * 10 }), () => step, {
    discard: true,
  });

/** Follows the Inbox of a scripted Node for `seconds`, waking it once at `wakeAt` seconds when given. */
const follow = async (script: Script, seconds: number, wakeAt?: number) => {
  const { client, requests } = scriptedReads(
    answerWith({ "inbox.list": inboxReply([]), ...script }),
  );
  const seen: ApprovalsState[] = [];
  await Effect.runPromise(
    Effect.gen(function* () {
      const wakeups = yield* Queue.sliding<Wake>(1);
      yield* Effect.forkScoped(
        followApprovals(client, {
          emit: (state) => {
            seen.push(state);
          },
          wakeups,
        }),
      );
      if (wakeAt === undefined) {
        yield* wait(seconds);
        return;
      }
      yield* wait(wakeAt);
      Queue.offerUnsafe(wakeups, "wake");
      yield* wait(seconds - wakeAt);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );
  return {
    inboxRequests: requests.filter(({ method }) => method === "inbox.list"),
    requests: requests.filter(({ method }) => method === "approval.list"),
    seen,
  };
};

const statuses = (seen: readonly ApprovalsState[]) =>
  seen.map(({ status }) => status);

const valueOf = (state: ApprovalsState | undefined): ApprovalsSnapshot => {
  if (state?.status !== "ready") throw new Error("Expected requests.");
  return state.value;
};

const idsOf = (state: ApprovalsState | undefined) =>
  valueOf(state).items.map(({ approvalId }) => approvalId);

const one = makeApproval(1);
const two = makeApproval(2);
const three = makeApproval(3);

describe("the Inbox read", () => {
  it("reports loading, then the waiting requests in the order the Node sent them", async () => {
    const { requests, seen } = await follow(
      { "approval.list": listReply([three, two, one]) },
      5,
    );
    expect(statuses(seen)).toEqual(["loading", "ready"]);
    expect(idsOf(seen[1])).toEqual([
      three.approvalId,
      two.approvalId,
      one.approvalId,
    ]);
    expect(valueOf(seen[1]).truncated).toBe(false);
    expect(valueOf(seen[1]).stale).toBeUndefined();
    expect(requests).toHaveLength(1);
  });

  it("asks for the waiting requests only, as many as the Node serves", async () => {
    const { requests } = await follow({ "approval.list": listReply([one]) }, 5);
    expect(requests[0]).toMatchObject({
      method: "approval.list",
      parameters: { limit: INBOX_LIMIT, pendingOnly: true },
    });
  });

  it("says the Node may hold more once it returns a whole page", async () => {
    const page = Array.from({ length: INBOX_LIMIT }, (_, index) =>
      makeApproval(INBOX_LIMIT - index),
    );
    const { seen } = await follow({ "approval.list": listReply(page) }, 5);
    expect(valueOf(seen[1]).items).toHaveLength(INBOX_LIMIT);
    expect(valueOf(seen[1]).truncated).toBe(true);
    const short = await follow(
      { "approval.list": listReply(page.slice(1)) },
      5,
    );
    expect(valueOf(short.seen[1]).truncated).toBe(false);
  });

  it("reads again after each period and not before", async () => {
    const reply = listReply([one]);
    const early = await follow(
      { "approval.list": reply },
      INBOX_POLL_SECONDS - 2,
    );
    expect(early.requests).toHaveLength(1);
    const later = await follow(
      { "approval.list": reply },
      INBOX_POLL_SECONDS * 2 + 5,
    );
    expect(later.requests).toHaveLength(3);
  });

  it("shows a request that arrived, and drops one that was answered elsewhere, at the next read", async () => {
    const { seen } = await follow(
      { "approval.list": [listReply([one]), listReply([two])] },
      INBOX_POLL_SECONDS + 5,
    );
    expect(statuses(seen)).toEqual(["loading", "ready", "ready"]);
    expect(idsOf(seen[1])).toEqual([one.approvalId]);
    expect(idsOf(seen[2])).toEqual([two.approvalId]);
  });

  it("reads at once when woken, and then keeps its own pace", async () => {
    const { requests, seen } = await follow(
      { "approval.list": [listReply([one]), listReply([]), listReply([])] },
      INBOX_POLL_SECONDS - 1,
      3,
    );
    expect(requests).toHaveLength(2);
    expect(idsOf(seen[1])).toEqual([one.approvalId]);
    expect(idsOf(seen[2])).toEqual([]);
  });
});

describe("the Inbox read of must-read texts (MUSTREAD-1)", () => {
  it("lists the open must-read items beside the requests, and no other inbox item", async () => {
    const text = makeMustRead(2);
    const { title: _title, ...prompt } = makeMustRead(3, {
      approvalId: one.approvalId,
      kind: "approval",
      turnId: "turn_one",
    });
    const { inboxRequests, seen } = await follow(
      {
        "approval.list": listReply([one]),
        "inbox.list": inboxReply([prompt, text]),
      },
      5,
    );
    expect(idsOf(seen[1])).toEqual([one.approvalId]);
    expect(valueOf(seen[1]).mustRead).toEqual([text]);
    expect(inboxRequests[0]).toMatchObject({
      method: "inbox.list",
      parameters: { limit: MAX_INBOX_PAGE_SIZE, state: "open" },
    });
  });

  it("says the Node may hold more once inbox.list returns a whole page", async () => {
    const page = Array.from({ length: MAX_INBOX_PAGE_SIZE }, (_, index) =>
      makeMustRead(index + 1),
    );
    const { seen } = await follow(
      { "approval.list": listReply([]), "inbox.list": inboxReply(page) },
      5,
    );
    expect(valueOf(seen[1]).truncated).toBe(true);
  });

  it("keeps the requests when inbox.list is refused, and the texts of the last read", async () => {
    const text = makeMustRead(2);
    const { seen } = await follow(
      {
        "approval.list": listReply([one]),
        "inbox.list": [inboxReply([text]), { refusal: "role_denied" }],
      },
      INBOX_POLL_SECONDS + 5,
    );
    expect(statuses(seen)).toEqual(["loading", "ready", "ready"]);
    expect(idsOf(seen[2])).toEqual([one.approvalId]);
    expect(valueOf(seen[2]).mustRead).toEqual([text]);
    expect(valueOf(seen[2]).textsFault).toBe("denied");
    expect(valueOf(seen[2]).stale).toBeUndefined();
  });
});

describe("the Inbox read of bots' proposals (B4)", () => {
  it("lists the open proposals of bots apart from the texts (B4)", async () => {
    const text = makeMustRead(2);
    const proposal = makeProposalItem(4);
    const { seen } = await follow(
      {
        "approval.list": listReply([one]),
        "inbox.list": inboxReply([proposal, text]),
      },
      5,
    );
    expect(valueOf(seen[1]).mustRead).toEqual([text]);
    expect(valueOf(seen[1]).proposals).toEqual([proposal]);
  });

  it("keeps the proposals of the last read when inbox.list is refused", async () => {
    const proposal = makeProposalItem(4);
    const { seen } = await follow(
      {
        "approval.list": listReply([]),
        "inbox.list": [inboxReply([proposal]), { refusal: "role_denied" }],
      },
      INBOX_POLL_SECONDS + 5,
    );
    expect(valueOf(seen[2]).proposals).toEqual([proposal]);
    expect(valueOf(seen[2]).textsFault).toBe("denied");
  });
});

describe("the Inbox read of a Node that fails", () => {
  it.each([
    [{ refusal: "unsupported_method" }, "unavailable"],
    [{ refusal: "role_denied" }, "denied"],
    [{ silence: true }, "offline"],
  ] as const)("reports %j as %s before any list", async (answer, fault) => {
    const { seen } = await follow({ "approval.list": answer }, 5);
    expect(statuses(seen)).toEqual(["loading", fault]);
  });

  it("recovers from a silent Node at the normal pace", async () => {
    const { seen } = await follow(
      { "approval.list": [{ silence: true }, listReply([one])] },
      INBOX_POLL_SECONDS + 5,
    );
    expect(statuses(seen)).toEqual(["loading", "offline", "ready"]);
  });

  it("keeps the last list as stale when one later read fails, and drops the notice once a read succeeds", async () => {
    const { seen } = await follow(
      {
        "approval.list": [
          listReply([one]),
          { silence: true },
          listReply([one, two]),
        ],
      },
      INBOX_POLL_SECONDS * 2 + 5,
    );
    expect(statuses(seen)).toEqual(["loading", "ready", "ready", "ready"]);
    expect(valueOf(seen[2]).stale).toBe("offline");
    expect(idsOf(seen[2])).toEqual([one.approvalId]);
    expect(valueOf(seen[3]).stale).toBeUndefined();
    expect(idsOf(seen[3])).toEqual([one.approvalId, two.approvalId]);
  });

  it("reports a Node that answers with something other than requests as not answering", async () => {
    const { seen } = await follow(
      {
        "approval.list": {
          result: {
            items: [{ approvalId: "approval_x" }],
            method: "approval.list",
          },
        },
      },
      5,
    );
    expect(statuses(seen)).toEqual(["loading", "offline"]);
  });
});
