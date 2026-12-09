import { describe, expect, it } from "vitest";

import { confirmationOf, NO_PROPOSAL, prettyInputOf } from "./map";

const CONFIRMATION = {
  createdAt: "2026-12-07T10:00:00.000Z",
  expiresAt: "2026-12-07T11:00:00.000Z",
  input: { title: "Ship the docs", workspaceId: "workspace_one" },
  inputDigest: "d".repeat(64),
  itemId: "inbox_one",
  operation: "session.create",
  principalId: "principal_release_bot",
  requestDigest: `sha256:${"e".repeat(64)}`,
  status: "pending",
  targets: [],
} as const;

describe("confirmationOf", () => {
  it("maps a bot's proposal to the card: the bot, the operation, pretty JSON input and the digest a reply repeats", () => {
    expect(confirmationOf({ confirmation: CONFIRMATION })).toStrictEqual({
      confirmation: {
        botId: "principal_release_bot",
        digest: CONFIRMATION.requestDigest,
        input:
          '{\n  "title": "Ship the docs",\n  "workspaceId": "workspace_one"\n}',
        operation: "session.create",
        status: "pending",
      },
      status: "ready",
    });
  });

  it("names the bot by the name the Node joins, and says so when the item holds no proposal", () => {
    expect(
      confirmationOf({
        confirmation: { ...CONFIRMATION, principalName: "release-bot" },
      }),
    ).toMatchObject({
      confirmation: { botId: "principal_release_bot", botName: "release-bot" },
    });
    expect(confirmationOf({})).toStrictEqual({
      status: "failed",
      text: NO_PROPOSAL,
    });
    expect(prettyInputOf({})).toBe("{}");
  });
});
