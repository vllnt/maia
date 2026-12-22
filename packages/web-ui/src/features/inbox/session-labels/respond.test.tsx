import { type Approval, classifyClientError } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { scriptedReads } from "../../../testing/scripted-reads.js";
import { answerWith } from "../../../testing/scripted-transport.js";
import { denial } from "../decision/index.js";
import {
  decided,
  digestOf,
  makeApproval,
  makeQuestion,
  respondResult,
} from "../testing/approval-fixtures.js";

import { answering, respondRun } from "./respond.js";

const CALL = {
  commandId: "command_inbox",
  options: { messageId: "panel_test", signal: new AbortController().signal },
};

describe("a denial", () => {
  it("carries the reason a person wrote, trimmed", () => {
    expect(denial("  Too broad.  ")).toEqual({
      decision: "deny",
      reason: "Too broad.",
    });
  });

  it.each(["", "   ", "\n\t"])("carries no reason for %j", (blank) => {
    expect(denial(blank)).toStrictEqual({ decision: "deny" });
  });
});

describe("an answer to a question", () => {
  it("is the text a person wrote, trimmed", () => {
    expect(answering("  Use staging.  ")).toEqual({
      answer: "Use staging.",
      decision: "answer",
    });
  });

  it.each(["", "   ", "\n"])("is nothing while the text is %j", (blank) => {
    expect(answering(blank)).toBeUndefined();
  });
});

const commandIdOf = (parameters: unknown): string =>
  parameters !== null && typeof parameters === "object"
    ? String(Reflect.get(parameters, "commandId"))
    : "";

/** A Node that records every request it gets as a person's decision on `approval`. */
const decidingNode = (
  approval: Approval,
  status: "answered" | "approved" | "denied",
) =>
  scriptedReads(
    answerWith({
      "approval.respond": (parameters) => ({
        result: respondResult(
          decided(approval, status),
          commandIdOf(parameters),
        ),
      }),
    }),
  );

describe("the request that answers a request of the Node", () => {
  it("sends the decision, the request's identifier and digest, and the command's ID", async () => {
    const { client, requests } = decidingNode(makeApproval(1), "approved");
    const receipt = await respondRun(client)(
      {
        approvalId: makeApproval(1).approvalId,
        decision: "approve",
        requestDigest: digestOf(1),
      },
      CALL,
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "approval.respond",
      parameters: {
        approvalId: makeApproval(1).approvalId,
        commandId: "command_inbox",
        decision: "approve",
        requestDigest: digestOf(1),
      },
    });
    expect(receipt.commandId).toBe("command_inbox");
    expect(receipt.approval.status).toBe("approved");
  });

  it("sends a denial's reason only when there is one", async () => {
    const { client, requests } = decidingNode(makeApproval(1), "denied");
    const run = respondRun(client);
    const base = {
      approvalId: makeApproval(1).approvalId,
      requestDigest: digestOf(1),
    };
    await run({ ...base, ...denial("Too broad.") }, CALL);
    await run({ ...base, ...denial(" ") }, CALL);
    expect(requests[0]?.parameters).toMatchObject({ reason: "Too broad." });
    expect(requests[1]?.parameters).not.toHaveProperty("reason");
  });

  it("sends the answer of a question as the text, with no reason", async () => {
    const { client, requests } = decidingNode(makeQuestion(2), "answered");
    const question = makeQuestion(2);
    await respondRun(client)(
      {
        answer: "Use the local database",
        approvalId: question.approvalId,
        decision: "answer",
        requestDigest: question.requestDigest,
      },
      CALL,
    );
    expect(requests[0]?.parameters).toMatchObject({
      answer: "Use the local database",
      decision: "answer",
    });
    expect(requests[0]?.parameters).not.toHaveProperty("reason");
  });

  it("sends a retry under the same command ID", async () => {
    const { client, requests } = decidingNode(makeApproval(1), "approved");
    const run = respondRun(client);
    const answer = {
      approvalId: makeApproval(1).approvalId,
      decision: "approve",
      requestDigest: digestOf(1),
    } as const;
    await run(answer, CALL);
    await run(answer, CALL);
    expect(requests.map(({ parameters }) => parameters)).toEqual([
      expect.objectContaining({ commandId: "command_inbox" }),
      expect.objectContaining({ commandId: "command_inbox" }),
    ]);
  });
});

describe("the refusals of the Node to an answer", () => {
  it.each([
    ["approval_closed", "refused"],
    ["approval_expired", "refused"],
    ["approval_request_changed", "refused"],
    ["resource_not_found", "not_found"],
    ["role_denied", "denied"],
  ] as const)(
    "reaches the screen with the Node's own code when the Node refuses with %s",
    async (refusal, kind) => {
      const { client } = scriptedReads(
        answerWith({ "approval.respond": { refusal } }),
      );
      const failure = await respondRun(client)(
        {
          approvalId: makeApproval(1).approvalId,
          decision: "approve",
          requestDigest: digestOf(1),
        },
        CALL,
      ).catch((error: unknown) =>
        classifyClientError(error, { mutation: true }),
      );
      expect(failure).toMatchObject({ code: refusal, kind });
    },
  );
});
