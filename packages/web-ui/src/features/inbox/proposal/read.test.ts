import { classifyClientError } from "@maiaos/sdk";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { scriptedReads } from "../../../testing/scripted-reads.js";
import { answerWith } from "../../../testing/scripted-transport.js";
import {
  BOT,
  decidedProposal,
  digestOf,
  makeMustRead,
  makeProposal,
  makeProposalItem,
  proposalRespondResult,
  proposalShowReply,
} from "../testing/approval-fixtures.js";

import { botOf, decideRun, readProposal } from "./read.js";

const CALL = {
  commandId: "command_inbox",
  options: { messageId: "panel_test", signal: new AbortController().signal },
};

const proposal = makeProposal(1);
const item = makeProposalItem(1);

const commandIdOf = (parameters: unknown): string =>
  parameters !== null && typeof parameters === "object"
    ? String(Reflect.get(parameters, "commandId"))
    : "";

describe("the read of a bot's proposal", () => {
  it("reads the item with inbox.show and gives the proposal and the item", async () => {
    const { client, requests } = scriptedReads(
      answerWith({ "inbox.show": proposalShowReply(proposal, item) }),
    );
    const state = await Effect.runPromise(readProposal(client, item.itemId));
    expect(state).toEqual({ status: "ready", value: { item, proposal } });
    expect(requests).toMatchObject([
      { method: "inbox.show", parameters: { itemId: item.itemId } },
    ]);
  });

  it("reads an item that holds no proposal as not found", async () => {
    const text = makeMustRead(1);
    const { client } = scriptedReads(
      answerWith({
        "inbox.show": {
          result: { item: text, markdown: "Read me.", method: "inbox.show" },
        },
      }),
    );
    expect(await Effect.runPromise(readProposal(client, text.itemId))).toEqual({
      status: "not_found",
    });
  });

  it.each([
    [{ refusal: "resource_not_found" }, "not_found"],
    [{ refusal: "role_denied" }, "denied"],
    [{ silence: true }, "offline"],
  ] as const)("reports %j as %s", async (reply, status) => {
    const { client } = scriptedReads(answerWith({ "inbox.show": reply }));
    expect(await Effect.runPromise(readProposal(client, item.itemId))).toEqual({
      status,
    });
  });
});

describe("the bot a proposal names", () => {
  it("is the bot's name on the item, else on the proposal, else its identifier", () => {
    expect(botOf({ item, proposal })).toBe(BOT.name);
    const { botName: _item, ...unnamedItem } = item;
    expect(botOf({ item: unnamedItem, proposal })).toBe(BOT.name);
    const { principalName: _proposal, ...unnamed } = proposal;
    expect(botOf({ item: unnamedItem, proposal: unnamed })).toBe(BOT.id);
  });
});

describe("the decision on a bot's proposal", () => {
  it.each(["approve", "deny"] as const)(
    "sends %s through inbox.respond with the item, the digest read and the command's ID",
    async (decision) => {
      const respond = (parameters: unknown) => ({
        result: proposalRespondResult(
          decidedProposal(
            proposal,
            decision === "approve" ? "confirmed" : "denied",
          ),
          commandIdOf(parameters),
        ),
      });
      const { client, requests } = scriptedReads(
        answerWith({ "inbox.respond": respond }),
      );
      const result = await decideRun(client)(
        { decision, itemId: item.itemId, requestDigest: digestOf(1) },
        CALL,
      );
      expect(requests).toEqual([
        expect.objectContaining({
          method: "inbox.respond",
          parameters: {
            commandId: "command_inbox",
            decision,
            itemId: item.itemId,
            requestDigest: digestOf(1),
          },
        }),
      ]);
      expect(result.commandId).toBe("command_inbox");
    },
  );

  it.each([
    "approval_closed",
    "approval_expired",
    "approval_request_changed",
    "storage_conflict",
  ])(
    "reaches the screen with the Node's own code when it refuses with %s",
    async (refusal) => {
      const { client } = scriptedReads(
        answerWith({ "inbox.respond": { refusal } }),
      );
      const failure = await decideRun(client)(
        {
          decision: "approve",
          itemId: item.itemId,
          requestDigest: digestOf(1),
        },
        CALL,
      ).catch((error: unknown) =>
        classifyClientError(error, { mutation: true }),
      );
      expect(failure).toMatchObject({ code: refusal });
    },
  );
});
