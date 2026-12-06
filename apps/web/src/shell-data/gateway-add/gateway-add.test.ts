import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";
import { gatewayRecord } from "../../testing/usage-fixtures";

import { createGateway } from ".";

const methodOf = (sent: Sent): string =>
  String(Reflect.get(Reflect.get(JSON.parse(sent.body), "payload"), "method"));
const parametersOf = (sent: Sent): unknown =>
  Reflect.get(Reflect.get(JSON.parse(sent.body), "payload"), "parameters");

const CONNECTION_ID = `connection_${"b".repeat(32)}`;
const AT = "2026-12-06T03:00:00.000Z";
const ASK = {
  apiKeyEnv: "MAIA_GATEWAY_API_KEY",
  baseUrl: "http://127.0.0.1:8080",
  name: "gateway-1",
};

/** The Node's answer: the gateway at revision 1 with the URL and variable asked for, its key by reference, and its receipt. */
const created = (commandId: string) => ({
  commandId,
  connection: {
    ...gatewayRecord(CONNECTION_ID, "gateway-1"),
    gateway: { baseUrl: ASK.baseUrl, keyEnv: ASK.apiKeyEnv },
  },
  delivery: "new",
  keyCustody: "referenced",
  method: "connection.gateway.create",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId,
    createdAt: AT,
    eventCursor: "3",
    method: "connection.gateway.create",
    receiptId: "receipt_gateway",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: CONNECTION_ID, type: "connection" },
    updatedAt: AT,
  },
});

const run = (page: ReturnType<typeof fakePage>) =>
  Effect.runPromise(
    createGateway(ASK).pipe(
      Effect.result,
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );

describe("adding a gateway account", () => {
  it("names the key's variable and never sends a key, then gives the receipt's words", async () => {
    const page = fakePage((sent) =>
      succeeded(
        sent,
        created(String(Reflect.get(parametersOf(sent) ?? {}, "commandId"))),
      ),
    );
    const result = await run(page);
    expect(page.sent.map(methodOf)).toEqual(["connection.gateway.create"]);
    const [request] = page.sent;
    if (request === undefined) throw new Error("The page sent nothing.");
    const parameters = parametersOf(request);
    expect(parameters).toMatchObject(ASK);
    expect(Object.keys(parameters ?? {}).toSorted()).toEqual([
      "apiKeyEnv",
      "baseUrl",
      "commandId",
      "name",
    ]);
    expect(result).toMatchObject({
      success: "Added gateway gateway-1. Receipt receipt_gateway.",
    });
  });

  it("shows the Node's refusal in its words", async () => {
    const page = fakePage((sent) =>
      failedWith(sent, {
        code: "role_denied",
        message:
          "connection.gateway.create is not served on the private-network listener; run it from loopback or over SSH.",
      }),
    );
    const result = await run(page);
    expect(result).toMatchObject({
      failure: {
        text: "connection.gateway.create is not served on the private-network listener; run it from loopback or over SSH.",
      },
    });
  });
});
