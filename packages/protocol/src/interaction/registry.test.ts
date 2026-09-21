import { describe, expect, it } from "vitest";

import {
  RECEIPT_LIST_FILTER_METHODS,
  RECEIPT_LIST_NON_FILTER_METHODS,
} from "../command-receipt/policy.js";
import {
  localNodeRequestChannel,
  localNodeRequestPayloadSchema,
} from "../local-node/contract.js";
import {
  AGENT_REQUEST_OPERATION_IDS,
  LOCAL_NODE_METHOD_EXPOSURE,
  LOCAL_NODE_REQUEST_METHODS,
} from "../local-node/methods.js";

const mutation = {
  commandId: "command_01",
  expectedRevision: "1",
  interactionId: "interaction_01",
};
const requests = [
  { method: "interaction.cancel", parameters: mutation },
  {
    method: "interaction.create",
    parameters: {
      body: "Which progress style?",
      commandId: "command_01",
      expectedSessionRevision: "1",
      kind: "question",
      origin: { kind: "external-cli" },
      projectId: "project_01",
      sessionId: "session_01",
      subject: "Progress",
    },
  },
  {
    method: "interaction.list",
    parameters: { limit: 8, projectId: "project_01", sessionId: "session_01" },
  },
  {
    method: "interaction.respond",
    parameters: {
      ...mutation,
      answer: { kind: "text", value: "Decisions only" },
    },
  },
  {
    method: "interaction.show",
    parameters: { interactionId: "interaction_01" },
  },
] as const;

describe("external interaction canonical registration", () => {
  it.each(requests)(
    "registers strict ordinary human-only $method",
    (request) => {
      const parsed = localNodeRequestPayloadSchema.parse(request);
      expect(parsed).toEqual(request);
      expect(localNodeRequestChannel(parsed)).toBe("ordinary");
      expect(LOCAL_NODE_REQUEST_METHODS).toContain(request.method);
      expect(LOCAL_NODE_METHOD_EXPOSURE[request.method]).toBe("human-only");
      expect(AGENT_REQUEST_OPERATION_IDS).not.toContain(request.method);
      expect(
        localNodeRequestPayloadSchema.safeParse({
          ...request,
          parameters: { ...request.parameters, actorId: "actor_injected" },
        }).success,
      ).toBe(false);
    },
  );
  it("partitions receipt-producing mutations from ordinary reads", () => {
    expect(
      RECEIPT_LIST_FILTER_METHODS.filter((method) =>
        method.startsWith("interaction."),
      ),
    ).toEqual([
      "interaction.cancel",
      "interaction.create",
      "interaction.respond",
    ]);
    expect(
      RECEIPT_LIST_NON_FILTER_METHODS.filter((method) =>
        method.startsWith("interaction."),
      ),
    ).toEqual(["interaction.list", "interaction.show"]);
  });
});
