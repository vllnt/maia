import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import type { GatewayAsk } from "../../preview-shell/gateway-add";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";
import { gatewayRecord } from "../../testing/usage-fixtures";

import { createGateway, type UnansweredAdd } from "./commands";

const methodOf = (sent: Sent): string =>
  String(Reflect.get(Reflect.get(JSON.parse(sent.body), "payload"), "method"));
const parametersOf = (sent: Sent): unknown =>
  Reflect.get(Reflect.get(JSON.parse(sent.body), "payload"), "parameters");
const commandOf = (sent: Sent): string =>
  String(Reflect.get(parametersOf(sent) ?? {}, "commandId"));

const CONNECTION_ID = `connection_${"b".repeat(32)}`;
const AT = "2026-12-06T03:00:00.000Z";
const ASK = {
  apiKeyEnv: "MAIA_GATEWAY_API_KEY",
  baseUrl: "http://127.0.0.1:8080",
  name: "gateway-1",
};

/** The Node's answer: the gateway at revision 1 with the URL and variable asked for, its key by reference, and its receipt. */
const created = (commandId: string, name = ASK.name) => ({
  commandId,
  connection: {
    ...gatewayRecord(CONNECTION_ID, name),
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

/** Adds as the live hook does, holding the unanswered add between runs; `held` shows what it kept. */
const adder = (
  page: ReturnType<typeof fakePage>,
  held: { add?: UnansweredAdd } = {},
) => {
  return (ask: GatewayAsk, apiKey?: string) =>
    Effect.runPromise(
      createGateway(
        ask,
        {
          ...(held.add === undefined ? {} : { held: held.add }),
          remember: (add) => {
            held.add = add;
          },
        },
        apiKey,
      ).pipe(
        Effect.result,
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
};

describe("adding a gateway account", () => {
  it("names the key's variable and never sends a key, then gives the receipt's words", async () => {
    const page = fakePage((sent) => succeeded(sent, created(commandOf(sent))));
    const result = await adder(page)(ASK);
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

  it("sends the key the page took in place of a variable, and keeps it in no failure or held add", async () => {
    const key = "fake-key-4Rt8-never-kept";
    const keyed = { baseUrl: ASK.baseUrl, name: ASK.name };
    const page = fakePage((sent) => succeeded(sent, {}));
    const held: { add?: UnansweredAdd } = {};
    const result = await adder(page, held)(keyed, key);
    const [request] = page.sent;
    if (request === undefined) throw new Error("The page sent nothing.");
    const parameters = parametersOf(request);
    expect(Object.keys(parameters ?? {}).toSorted()).toEqual([
      "apiKey",
      "baseUrl",
      "commandId",
      "name",
    ]);
    expect(parameters).toMatchObject({ apiKey: key });
    // No answer: the hook keeps the add to retry, without its key.
    expect(result).toMatchObject({ failure: { unanswered: true } });
    expect(JSON.stringify(result)).not.toContain(key);
    expect(held.add).toEqual({ ask: keyed, commandId: commandOf(request) });
  });

  it("says when a retry found the first attempt's gateway, and that a new key went nowhere", async () => {
    const answerWith = (delivery: string, keyCustody: string) =>
      fakePage((sent) => {
        const answer = created(commandOf(sent));
        const gateway =
          keyCustody === "referenced"
            ? answer.connection.gateway
            : { baseUrl: ASK.baseUrl };
        return succeeded(sent, {
          ...answer,
          connection: { ...answer.connection, gateway },
          delivery,
          keyCustody,
        });
      });
    const keyed = { baseUrl: ASK.baseUrl, name: ASK.name };
    const key = "fake-key-4Rt8-second-try";
    const kept = await adder(answerWith("duplicate", "kept"))(keyed, key);
    expect(kept).toMatchObject({
      success:
        "Gateway gateway-1 already existed from your first attempt, and the Node kept the key that attempt gave; it did not store this one. To use another key, disable gateway-1 with 'maia connection disable gateway-1 --expected-revision <revision>' and add the gateway again under a new name. Receipt receipt_gateway.",
    });
    expect(JSON.stringify(kept)).not.toContain(key);
    expect(
      await adder(answerWith("duplicate", "referenced"))(ASK),
    ).toMatchObject({
      success:
        "Gateway gateway-1 was already added by your first attempt. Receipt receipt_gateway.",
    });
  });

  it("shows the Node's refusal in its words", async () => {
    const message =
      "A paired client adds a gateway at a loopback base URL on the Node's machine only. Add a remote gateway with 'maia login gateway' on the Node's machine.";
    const page = fakePage((sent) =>
      failedWith(sent, { code: "role_denied", message }),
    );
    expect(await adder(page)(ASK)).toMatchObject({
      failure: { text: message },
    });
  });

  it("retries the same values after no answer as the same command, and changed values as a new one", async () => {
    // An answer the page cannot read leaves the add's outcome unknown.
    const answers = [false, false, false, true, true];
    const page = fakePage((sent) =>
      answers.shift() === true
        ? succeeded(
            sent,
            created(
              commandOf(sent),
              String(Reflect.get(parametersOf(sent) ?? {}, "name")),
            ),
          )
        : succeeded(sent, {}),
    );
    const add = adder(page);
    const first = await add(ASK);
    expect(first).toMatchObject({ failure: { unanswered: true } });
    await add(ASK);
    await add({ ...ASK, name: "gateway-2" });
    await add({ ...ASK, name: "gateway-2" });
    await add({ ...ASK, name: "gateway-2" });
    const [one, again, changed, retried, after] = page.sent.map(commandOf);
    expect(again).toBe(one);
    expect(changed).not.toBe(one);
    expect(retried).toBe(changed);
    expect(after).not.toBe(retried);
  });
});
