import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../connection";
import {
  failedWith,
  fakePage,
  listed,
  type Sent,
  succeeded,
} from "../testing/fake-page";
import {
  connectionRecord,
  gatewayRecord,
  snapshotOf,
  usageResult,
  windowOf,
} from "../testing/usage-fixtures";

import { readUsage } from "./usage";

const run = <TValue, TFault>(
  page: ReturnType<typeof fakePage>,
  program: Effect.Effect<TValue, TFault, Connection>,
) =>
  Effect.runPromise(
    program.pipe(
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );

const ACCOUNTS = [
  connectionRecord("connection_a", "connection-a"),
  gatewayRecord("connection_gateway", "gateway-a"),
  connectionRecord("connection_b", "connection-b", { executor: "codex-cli" }),
];

const SNAPSHOTS = new Map([
  ["connection_a", snapshotOf([windowOf({ usedPercent: 42 })])],
  ["connection_b", snapshotOf([windowOf({ usedPercent: 7 })])],
]);

/** The Node: it lists the accounts and answers a usage read from its snapshots. */
const node = (sent: Sent): Response => {
  if (sent.body.includes('"method":"connection.list"'))
    return listed(sent, "connection.list", ACCOUNTS);
  const id = /"connectionId":"([^"]+)"/u.exec(sent.body)?.[1] ?? "";
  const name = id.replace("connection_", "connection-");
  return succeeded(sent, usageResult(name, SNAPSHOTS.get(id), id));
};

const methodsOf = (page: ReturnType<typeof fakePage>) =>
  page.sent.map(({ body }) => /"method":"([^"]+)"/u.exec(body)?.[1]);

describe("the usage of the Node's accounts", () => {
  it("reads the account list once, then connection.usage.show for each account but a gateway", async () => {
    const page = fakePage(node);
    const { results } = await run(page, readUsage);
    expect(
      results.map(({ connection }) => connection.connectionId),
    ).toStrictEqual(["connection_a", "connection_b"]);
    expect(methodsOf(page)).toStrictEqual([
      "connection.list",
      "connection.usage.show",
      "connection.usage.show",
    ]);
  });

  it("takes every figure from the usage answers, which it returns as the Node gave them", async () => {
    const { results } = await run(fakePage(node), readUsage);
    expect(
      results.map(
        ({ connection }) => connection.usage?.windows[0]?.usedPercent,
      ),
    ).toStrictEqual([42, 7]);
  });

  it("never asks the Node to read the vendor", async () => {
    const page = fakePage(node);
    await run(page, readUsage);
    page.sent.forEach(({ body }) => {
      expect(body).not.toContain("refresh");
    });
  });

  it("reads nothing more when the Node lists no account, and reports the instant of the read", async () => {
    const page = fakePage((sent) => listed(sent, "connection.list", []));
    const reading = await run(page, readUsage);
    expect(reading.results).toStrictEqual([]);
    expect(reading.readAt).toBeGreaterThan(0);
    expect(page.sent).toHaveLength(1);
  });

  it("fails as denied, with no figures, when the Node refuses the session the list", async () => {
    const page = fakePage((sent) =>
      failedWith(
        sent,
        { code: "role_denied", message: "The reader role may not do this." },
        403,
      ),
    );
    expect(await run(page, readUsage.pipe(Effect.flip))).toBe("denied");
    expect(page.sent).toHaveLength(1);
  });

  it("fails as denied when the Node refuses a usage read", async () => {
    const page = fakePage((sent) =>
      sent.body.includes('"method":"connection.list"')
        ? listed(sent, "connection.list", ACCOUNTS)
        : failedWith(
            sent,
            {
              code: "role_denied",
              message: "The reader role may not do this.",
            },
            403,
          ),
    );
    expect(await run(page, readUsage.pipe(Effect.flip))).toBe("denied");
  });

  it("fails as offline when the Node does not answer", async () => {
    const page = fakePage(
      () => new Response("<html>Bad gateway</html>", { status: 502 }),
    );
    expect(await run(page, readUsage.pipe(Effect.flip))).toBe("offline");
  });
});
