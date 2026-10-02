import { createServer, type Server } from "node:net";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  makeTestService,
  openPortLeaseDatabase,
  operator,
} from "../testing/port-lease-database.js";

import { listeningPortsFromProcTable, systemPortProbe } from "./bind-probe.js";

const servers: Server[] = [];

/** A real listener on an ephemeral port of `host`; no port without that family. */
const listening = (host: string): Promise<{ readonly port?: number }> =>
  new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => {
      resolve({});
    });
    server.listen({ host, port: 0 }, () => {
      servers.push(server);
      const address = server.address();
      resolve(
        typeof address === "object" && address !== null
          ? { port: address.port }
          : {},
      );
    });
  });

const listenOn = (host: string) =>
  listening(host).then((listener) => listener.port);

const closeAll = () =>
  Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        }),
    ),
  );

afterEach(closeAll);

const probe = (port: number) => Effect.runPromise(systemPortProbe.free(port));
const listens = (port: number) =>
  Effect.runPromise(systemPortProbe.listening(port));

describe("bind probe", () => {
  it("finds a listener on the IPv4 loopback that wildcard binds miss", async () => {
    const port = await listenOn("127.0.0.1");
    if (port === undefined) throw new Error("No IPv4 loopback.");
    expect(await probe(port)).toBe(false);
    expect(await listens(port)).toBe(true);
    await closeAll();
    expect(await probe(port)).toBe(true);
    expect(await listens(port)).toBe(false);
  });

  it("finds a listener on the IPv6 loopback", async () => {
    const port = await listenOn("::1");
    if (port === undefined) return;
    expect(await probe(port)).toBe(false);
    expect(await listens(port)).toBe(true);
  });

  it("finds a wildcard listener", async () => {
    const port = await listenOn("0.0.0.0");
    if (port === undefined) throw new Error("No IPv4 wildcard.");
    expect(await probe(port)).toBe(false);
    expect(await listens(port)).toBe(true);
  });

  it("reads LISTEN rows from a Linux socket table", () => {
    const table = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 0100007F:A028 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 1",
      "   1: 0100007F:A029 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 2",
    ].join("\n");
    expect([...listeningPortsFromProcTable(table)]).toEqual([41_000]);
  });
});

describe("grants with the real probe", () => {
  it("skips a port a real listener holds and grants it once it closes", async () => {
    const port = await listenOn("127.0.0.1");
    if (port === undefined) throw new Error("No IPv4 loopback.");
    const database = openPortLeaseDatabase();
    const grant = (commandId: string) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const service = yield* makeTestService({
            database,
            probe: systemPortProbe,
            range: { end: port, start: port },
          });
          return yield* service.execute(operator, {
            method: "port.lease.acquire",
            parameters: { commandId, preferred: port, purpose: "web" },
          });
        }).pipe(Effect.flip),
      );
    await expect(grant("command_1")).resolves.toMatchObject({
      code: "port_pool_exhausted",
    });
    await closeAll();
    const granted: unknown = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* makeTestService({
          database,
          probe: systemPortProbe,
          range: { end: port, start: port },
        });
        return yield* service.execute(operator, {
          method: "port.lease.acquire",
          parameters: { commandId: "command_2", purpose: "web" },
        });
      }),
    );
    expect(granted).toMatchObject({ lease: { ports: [port] } });
    database.close();
  });
});
