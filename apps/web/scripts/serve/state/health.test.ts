import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { freePort } from "../../testing/upstream.ts";

import { Health, HEALTH_PATH, httpHealth } from "./health.ts";

const withHealth = <TValue, TError>(
  program: (health: Health["Service"]) => Effect.Effect<TValue, TError>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const health = yield* Health;
      return yield* program(health);
    }).pipe(Effect.provide(httpHealth)),
  );

describe("the health check", () => {
  const servers: Server[] = [];

  const serve = (status: number, delayMs = 0): Promise<number> =>
    new Promise((resolve) => {
      const requested: string[] = [];
      const server = createServer((request, response) => {
        requested.push(request.url ?? "");
        setTimeout(() => {
          response.writeHead(status).end(requested.join(","));
        }, delayMs);
      });
      servers.push(server);
      server.listen(0, "127.0.0.1", () => {
        resolve((server.address() as AddressInfo).port);
      });
    });

  afterEach(() => {
    servers.splice(0).forEach((server) => {
      server.closeAllConnections();
      server.close();
    });
  });

  it("passes on a 200 from the health route", async () => {
    const port = await serve(200);
    await withHealth((health) => health.check(port));
  });

  it("asks the prerendered Sessions page", () => {
    expect(HEALTH_PATH).toBe("/sessions");
  });

  it("fails on any other status", async () => {
    const port = await serve(500);
    const error = await withHealth((health) => Effect.flip(health.check(port)));
    expect(error.message).toBe("/sessions answered 500");
  });

  it("fails when nothing listens on the port", async () => {
    const port = await freePort();
    const error = await withHealth((health) => Effect.flip(health.check(port)));
    expect(error._tag).toBe("HealthError");
  });

  it("fails an answer that takes longer than one attempt may", async () => {
    const port = await serve(200, 5000);
    const started = Date.now();
    const error = await withHealth((health) => Effect.flip(health.check(port)));
    expect(error.message).toBe("/sessions did not answer in time");
    expect(Date.now() - started).toBeLessThan(4500);
  }, 10_000);

  it("calls a port vacant only while nothing takes a connection on it", async () => {
    const free = await freePort();
    await withHealth((health) => health.vacant(free));
    const taken = await serve(200);
    const error = await withHealth((health) =>
      Effect.flip(health.vacant(taken)),
    );
    expect(error.message).toBe(`port ${String(taken)} is already in use`);
  });
});
