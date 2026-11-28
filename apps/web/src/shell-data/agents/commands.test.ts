import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";
import { agentRecordOf } from "../testing/records";

import { previewAgentChange } from "./commands";
import { agentChangeReceipt, agentChangeReview } from "./reviews";

const AGENT_ID = `agent_${"b".repeat(32)}`;
/** The Agent as the Node holds it now: revision 3, newer than any list the page read. */
const CURRENT = { ...agentRecordOf(), id: AGENT_ID, revision: "3" };

const methodOf = (sent: Sent): string =>
  String(Reflect.get(Reflect.get(JSON.parse(sent.body), "payload"), "method"));
const parametersOf = (sent: Sent): unknown =>
  Reflect.get(Reflect.get(JSON.parse(sent.body), "payload"), "parameters");

/** A Node that shows the current Agent and refuses the preview, so the test reads what the page asked. */
const node = () =>
  fakePage((sent) =>
    methodOf(sent) === "agents.show"
      ? succeeded(sent, { agent: CURRENT, method: "agents.show" })
      : failedWith(sent, { code: "storage_conflict", message: "Stop here." }),
  );

/** The request the page sent at `index`. */
const at = (sent: readonly Sent[], index: number): Sent => {
  const request = sent[index];
  if (request === undefined) throw new Error(`No request ${String(index)}.`);
  return request;
};

const run = async (program: ReturnType<typeof previewAgentChange>) => {
  const page = node();
  const failure = await Effect.runPromise(
    program.pipe(
      Effect.flip,
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  return { failure, sent: page.sent };
};

describe("Agent changes", () => {
  it("renames at the revision the Node holds now, keeping the rest of its spec", async () => {
    const { failure, sent } = await run(
      previewAgentChange({ agentId: AGENT_ID, kind: "rename", name: " Ops " }),
    );
    expect(sent.map(methodOf)).toEqual([
      "agents.show",
      "agents.change.preview",
    ]);
    expect(parametersOf(at(sent, 1))).toMatchObject({
      change: {
        agentId: AGENT_ID,
        expectedRevision: "3",
        kind: "revise",
        spec: { ...CURRENT.spec, name: "Ops" },
      },
    });
    expect(failure.text).toBe("Stop here.");
  });

  it("disables at the revision the Node holds now", async () => {
    const { sent } = await run(
      previewAgentChange({ agentId: AGENT_ID, kind: "disable" }),
    );
    expect(parametersOf(at(sent, 1))).toMatchObject({
      change: { agentId: AGENT_ID, expectedRevision: "3", kind: "disable" },
    });
  });
});

describe("Agent change words", () => {
  const preview = {
    actorId: "actor_operator",
    agentId: AGENT_ID,
    change: {
      agentId: AGENT_ID,
      expectedRevision: "3",
      kind: "disable" as const,
    },
    commandId: "command_one",
    current: CURRENT,
    expiresAt: "2026-11-23T08:10:00.000Z",
    inputDigest: `sha256:${"c".repeat(64)}`,
    issuedAt: "2026-11-23T08:00:00.000Z",
    method: "agents.change.preview" as const,
    proof: "p".repeat(43),
  };

  it("says a disable cannot be undone", () => {
    const review = agentChangeReview(preview);
    expect(review.confirm).toBe("Disable for good");
    expect(review.description).toContain("cannot be undone");
  });

  it("quotes the Node's receipt, and says when a retry found it done", () => {
    const result = {
      agent: { ...CURRENT, revision: "4", state: "disabled" as const },
      delivery: "new" as const,
      kind: "disable" as const,
      receipt: { receiptId: "receipt_one" },
    };
    const words = agentChangeReceipt(result);
    expect(words).toBe(
      "Disabled: Triage is at revision 4. Receipt receipt_one.",
    );
  });
});
