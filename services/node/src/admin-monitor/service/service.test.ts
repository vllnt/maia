import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { Script } from "node:vm";

import { Deferred, Effect, Exit, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import {
  ADMIN_MONITOR_MAX_RESPONSE_BYTES,
  decodeAdminMonitorSnapshotRequest,
  encodeAdminMonitorSnapshot,
} from "../application-projection/index.js";
import { ADMIN_MONITOR_ASSETS } from "../assets/index.js";

import { makeAdminMonitorService } from "./service.js";

const bootstrapParts = (url: string): { origin: string; token: string } => {
  const parsed = new URL(url);
  const token = new URLSearchParams(parsed.hash.slice(1)).get("bootstrap");
  if (token === null) throw new Error("Missing bootstrap token.");
  return { origin: parsed.origin, token };
};

const exchange = async (
  origin: string,
  token: string,
): Promise<{ response: Response; sessionToken: string }> => {
  const response = await fetch(`${origin}/api/v1/bootstrap`, {
    headers: { authorization: `Bearer ${token}`, origin },
    method: "POST",
  });
  const body = (await response.json()) as { readonly token?: unknown };
  if (typeof body.token !== "string") {
    throw new TypeError("Missing monitor session token.");
  }
  return { response, sessionToken: body.token };
};

const postBootstrap = async (
  origin: string,
  token: string,
): Promise<{ readonly body: unknown; readonly status: number }> => {
  const response = await fetch(`${origin}/api/v1/bootstrap`, {
    headers: { authorization: `Bearer ${token}`, origin },
    method: "POST",
  });
  return { body: await response.json(), status: response.status };
};

const statusWithHost = (origin: string, host: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const outgoing = request(origin, { headers: { host } }, (response) => {
      response.resume();
      response.once("end", () => {
        resolve(response.statusCode ?? 0);
      });
    });
    outgoing.once("error", reject);
    outgoing.end();
  });

describe("admin monitor projection and assets", () => {
  it("keeps the browser bundle fixed and script-safe", () => {
    const html = ADMIN_MONITOR_ASSETS.get("/")?.body ?? "";
    const script = ADMIN_MONITOR_ASSETS.get("/app.js")?.body ?? "";
    const styles = ADMIN_MONITOR_ASSETS.get("/app.css")?.body ?? "";
    expect(html).not.toContain("<script>");
    expect(html).toContain('id="summary-cards"');
    expect(html).toContain('id="graph"');
    expect(html).toContain('id="logout" type="button" disabled');
    expect(html).toContain('id="raw-snapshot"');
    expect(script).toContain("history.replaceState");
    expect(script).toContain("textContent");
    expect(script).toContain("document.createElementNS");
    expect(script).toContain("replaceChildren");
    expect(script).toContain("snapshot.projection");
    expect(script).toContain("MAX_GRAPH_NODES = 48");
    expect(script).toContain('["key", "id", "nodeId"]');
    expect(script).toContain('"projectCount"');
    expect(script).not.toMatch(
      /document\.write|eval\(|innerHTML|insertAdjacentHTML|localStorage|sessionStorage|serviceWorker/,
    );
    expect(() => new Script(script)).not.toThrow();
    expect(styles).toContain("@media(max-width:680px)");
    expect(styles).toContain("prefers-reduced-motion");
  });

  it("rejects client selection and oversized projections", () => {
    expect(() =>
      decodeAdminMonitorSnapshotRequest(Buffer.from('{"x":1}')),
    ).toThrow(/empty object/);
    expect(() =>
      encodeAdminMonitorSnapshot("x".repeat(ADMIN_MONITOR_MAX_RESPONSE_BYTES)),
    ).toThrow(/byte limit/);
  });

  it("records idle cleanup failures instead of suppressing them", async () => {
    const source = await readFile(
      new URL("housekeeping.ts", import.meta.url),
      "utf8",
    );
    expect(source).toContain("maia.node.admin_monitor_idle_cleanup_failed");
    expect(source).not.toMatch(/closeListener[\s\S]{0,160}Effect\.ignore/u);
  });
});

describe("admin monitor loopback service", () => {
  it("closes a listener interrupted after bind and before state install", async () => {
    let boundOrigin: string | undefined;
    let bindingCount = 0;
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const bound = yield* Deferred.make<boolean>();
          const continueInstall = yield* Deferred.make<boolean>();
          const service = yield* makeAdminMonitorService({
            instanceId: "instance_interrupted_bind",
            readSnapshot: () => Effect.succeed({}),
            testOnlyHooks: {
              afterListenerBind: (listener) => {
                bindingCount += 1;
                if (bindingCount > 1) return Effect.void;
                boundOrigin = listener.origin;
                return Deferred.succeed(bound, true).pipe(
                  Effect.andThen(Deferred.await(continueInstall)),
                );
              },
            },
          });
          const mintFiber = yield* Effect.forkChild(service.createBootstrap);
          yield* Deferred.await(bound);
          yield* Fiber.interrupt(mintFiber);
          expect(boundOrigin).toBeDefined();
          const orphaned = yield* Effect.promise(() =>
            fetch(`${String(boundOrigin)}/`).then(
              () => true,
              () => false,
            ),
          );
          expect(orphaned).toBe(false);

          const replacement = yield* service.createBootstrap;
          expect(bootstrapParts(replacement.url).origin).not.toBe(boundOrigin);
        }),
      ),
    );
  });

  it("exchanges a single-use fragment and reads only through the callback", async () => {
    let reads = 0;
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const service = yield* makeAdminMonitorService({
            instanceId: "instance_test",
            readSnapshot: () =>
              Effect.sync(() => {
                reads += 1;
                return { health: "ready" };
              }),
          });
          const bootstrap = yield* service.createBootstrap;
          const { origin, token } = bootstrapParts(bootstrap.url);
          expect(bootstrap.url).toMatch(
            /^http:\/\/127\.0\.0\.1:\d+\/#bootstrap=[\w-]{43}$/,
          );

          const page = yield* Effect.promise(() => fetch(`${origin}/`));
          expect(page.status).toBe(200);
          expect(page.url).not.toContain(token);
          expect(page.headers.get("content-security-policy")).toContain(
            "default-src 'none'",
          );
          expect(page.headers.get("access-control-allow-origin")).toBeNull();

          const exchanged = yield* Effect.promise(() =>
            exchange(origin, token),
          );
          expect(exchanged.response.status).toBe(200);
          expect(exchanged.response.headers.get("set-cookie")).toBeNull();
          expect(exchanged.sessionToken).toMatch(/^[A-Za-z0-9_-]{43}$/u);

          const replay = yield* Effect.promise(() =>
            fetch(`${origin}/api/v1/bootstrap`, {
              headers: { authorization: `Bearer ${token}`, origin },
              method: "POST",
            }),
          );
          expect(replay.status).toBe(401);

          const snapshot = yield* Effect.promise(() =>
            fetch(`${origin}/api/v1/snapshot`, {
              body: "{}",
              headers: new Headers([
                ["authorization", `Bearer ${exchanged.sessionToken}`],
                ["content-type", "application/json"],
                ["origin", origin],
              ]),
              method: "POST",
            }),
          );
          expect(snapshot.status).toBe(200);
          const body = yield* Effect.promise(() => snapshot.json());
          expect(body).toMatchObject({
            projection: { health: "ready" },
            schemaVersion: "maia.admin-monitor/v1",
          });
          expect(reads).toBe(1);
        }),
      ),
    );
  });

  it("rejects hostile Host, Origin, routes, and session stream races", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const service = yield* makeAdminMonitorService({
            instanceId: "instance_hostile",
            readSnapshot: () => Effect.succeed({}),
          });
          const bootstrap = yield* service.createBootstrap;
          const { origin, token } = bootstrapParts(bootstrap.url);
          const hostileHost = yield* Effect.promise(() =>
            statusWithHost(origin, "attacker.invalid"),
          );
          expect(hostileHost).toBe(401);

          const hostileOrigin = yield* Effect.promise(() =>
            fetch(`${origin}/api/v1/bootstrap`, {
              headers: {
                authorization: `Bearer ${token}`,
                origin: "https://attacker.invalid",
              },
              method: "POST",
            }),
          );
          expect(hostileOrigin.status).toBe(401);
          const exchanged = yield* Effect.promise(() =>
            exchange(origin, token),
          );

          const ambientCookie = yield* Effect.promise(() =>
            fetch(`${origin}/api/v1/events`, {
              headers: {
                cookie: `maia_monitor_session=${exchanged.sessionToken}`,
              },
            }),
          );
          expect(ambientCookie.status).toBe(401);

          const secondService = yield* makeAdminMonitorService({
            instanceId: "instance_hostile_second_port",
            readSnapshot: () => Effect.succeed({}),
          });
          const secondBootstrap = yield* secondService.createBootstrap;
          const second = bootstrapParts(secondBootstrap.url);
          expect(second.origin).not.toBe(origin);
          const crossPort = yield* Effect.promise(() =>
            fetch(`${second.origin}/api/v1/snapshot`, {
              body: "{}",
              headers: new Headers([
                ["authorization", `Bearer ${exchanged.sessionToken}`],
                ["content-type", "application/json"],
                ["origin", second.origin],
              ]),
              method: "POST",
            }),
          );
          expect(crossPort.status).toBe(401);

          const missing = yield* Effect.promise(() => fetch(`${origin}/admin`));
          expect(missing.status).toBe(404);
          const stream = yield* Effect.promise(() =>
            fetch(`${origin}/api/v1/events`, {
              headers: { authorization: `Bearer ${exchanged.sessionToken}` },
            }),
          );
          expect(stream.status).toBe(200);
          const firstEvent = yield* Effect.promise(async () => {
            const result = await stream.body?.getReader().read();
            return Buffer.from(result?.value ?? []).toString("utf8");
          });
          expect(firstEvent).toContain("event: refresh");

          const duplicate = yield* Effect.promise(() =>
            fetch(`${origin}/api/v1/events`, {
              headers: { authorization: `Bearer ${exchanged.sessionToken}` },
            }),
          );
          expect(duplicate.status).toBe(429);
          yield* service.close;
        }),
      ),
    );
  });

  it("closes an expired idle listener and mints a fresh one", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const service = yield* makeAdminMonitorService({
            instanceId: "instance_idle",
            readSnapshot: () => Effect.succeed({}),
            testOnlyPolicy: {
              bootstrapTtlMs: 10,
              housekeepingIntervalMs: 5,
              idleCloseMs: 15,
            },
          });
          const firstBootstrap = yield* service.createBootstrap;
          const first = bootstrapParts(firstBootstrap.url);
          yield* Effect.sleep(80);
          const failed = yield* Effect.promise(() =>
            fetch(`${first.origin}/`).then(
              () => false,
              () => true,
            ),
          );
          expect(failed).toBe(true);
          const secondBootstrap = yield* service.createBootstrap;
          const second = bootstrapParts(secondBootstrap.url);
          expect(second.origin).not.toBe(first.origin);
          expect(
            (yield* Effect.promise(() => fetch(`${second.origin}/`))).status,
          ).toBe(200);
        }),
      ),
    );
  });

  it("keeps a replacement mint alive while the idle owner releases", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const idleReleaseStarted = yield* Deferred.make<boolean>();
          const continueIdleRelease = yield* Deferred.make<boolean>();
          let idleReleaseCount = 0;
          const service = yield* makeAdminMonitorService({
            instanceId: "instance_idle_race",
            readSnapshot: () => Effect.succeed({}),
            testOnlyHooks: {
              beforeListenerRelease: (reason) => {
                if (reason !== "idle" || idleReleaseCount > 0) {
                  return Effect.void;
                }
                idleReleaseCount += 1;
                return Deferred.succeed(idleReleaseStarted, true).pipe(
                  Effect.andThen(Deferred.await(continueIdleRelease)),
                );
              },
            },
            testOnlyPolicy: {
              bootstrapTtlMs: 10,
              housekeepingIntervalMs: 5,
              idleCloseMs: 15,
            },
          });
          const first = bootstrapParts(
            (yield* service.createBootstrap).url,
          ).origin;
          yield* Deferred.await(idleReleaseStarted);

          const replacement = bootstrapParts(
            (yield* service.createBootstrap).url,
          ).origin;
          expect(replacement).not.toBe(first);
          yield* Deferred.succeed(continueIdleRelease, true);
          yield* Effect.sleep(5);
          expect(
            (yield* Effect.promise(() => fetch(`${replacement}/`))).status,
          ).toBe(200);
        }),
      ),
    );
  });

  it("refuses a sign-in code past its expiry", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const service = yield* makeAdminMonitorService({
            instanceId: "instance_expired_code",
            readSnapshot: () => Effect.succeed({}),
            testOnlyPolicy: {
              bootstrapTtlMs: 1,
              housekeepingIntervalMs: 3_600_000,
              idleCloseMs: 3_600_000,
            },
          });
          const bootstrap = yield* service.createBootstrap;
          const { origin, token } = bootstrapParts(bootstrap.url);
          const expiresAt = Date.parse(bootstrap.expiresAt);
          yield* Effect.suspend(() =>
            Date.now() > expiresAt ? Effect.void : Effect.fail("unexpired"),
          ).pipe(Effect.eventually);
          const expired = yield* Effect.promise(() =>
            postBootstrap(origin, token),
          );
          expect(expired).toEqual({
            body: { error: "authentication_failed" },
            status: 401,
          });
        }),
      ),
    );
  });

  it("refuses a sign-in code presented to the listener it replaced", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const idleReleaseStarted = yield* Deferred.make<boolean>();
          const continueIdleRelease = yield* Deferred.make<boolean>();
          let idleReleaseCount = 0;
          const service = yield* makeAdminMonitorService({
            instanceId: "instance_replaced_listener",
            readSnapshot: () => Effect.succeed({}),
            testOnlyHooks: {
              beforeListenerRelease: (reason) => {
                if (reason !== "idle" || idleReleaseCount > 0) {
                  return Effect.void;
                }
                idleReleaseCount += 1;
                return Deferred.succeed(idleReleaseStarted, true).pipe(
                  Effect.andThen(Deferred.await(continueIdleRelease)),
                );
              },
            },
            testOnlyPolicy: {
              bootstrapTtlMs: 10,
              housekeepingIntervalMs: 5,
              idleCloseMs: 15,
            },
          });
          const first = bootstrapParts(
            (yield* service.createBootstrap).url,
          ).origin;
          yield* Deferred.await(idleReleaseStarted);
          const replacement = bootstrapParts(
            (yield* service.createBootstrap).url,
          );
          const presented = yield* Effect.promise(() =>
            postBootstrap(first, replacement.token),
          );
          yield* Deferred.succeed(continueIdleRelease, true);
          expect(presented).toEqual({
            body: { error: "saturated" },
            status: 429,
          });
        }),
      ),
    );
  });

  it("refuses a sign-in past the browser session cap", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const service = yield* makeAdminMonitorService({
            instanceId: "instance_session_cap",
            readSnapshot: () => Effect.succeed({}),
            testOnlyPolicy: { maximumSessions: 1 },
          });
          const first = bootstrapParts((yield* service.createBootstrap).url);
          const signedIn = yield* Effect.promise(() =>
            postBootstrap(first.origin, first.token),
          );
          expect(signedIn.status).toBe(200);
          const second = bootstrapParts((yield* service.createBootstrap).url);
          const refused = yield* Effect.promise(() =>
            postBootstrap(second.origin, second.token),
          );
          expect(refused).toEqual({
            body: { error: "saturated" },
            status: 429,
          });
        }),
      ),
    );
  });

  it("rejects a mint while shutdown owns listener release", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const serviceReleaseStarted = yield* Deferred.make<boolean>();
          const continueServiceRelease = yield* Deferred.make<boolean>();
          const service = yield* makeAdminMonitorService({
            instanceId: "instance_shutdown_race",
            readSnapshot: () => Effect.succeed({}),
            testOnlyHooks: {
              beforeListenerRelease: (reason) =>
                reason === "service"
                  ? Deferred.succeed(serviceReleaseStarted, true).pipe(
                      Effect.andThen(Deferred.await(continueServiceRelease)),
                    )
                  : Effect.void,
            },
          });
          const origin = bootstrapParts(
            (yield* service.createBootstrap).url,
          ).origin;
          const closeFiber = yield* Effect.forkChild(service.close);
          yield* Deferred.await(serviceReleaseStarted);

          const mintExit = yield* service.createBootstrap.pipe(Effect.exit);
          expect(Exit.isFailure(mintExit)).toBe(true);
          yield* Deferred.succeed(continueServiceRelease, true);
          yield* Fiber.join(closeFiber);
          const reachable = yield* Effect.promise(() =>
            fetch(`${origin}/`).then(
              () => true,
              () => false,
            ),
          );
          expect(reachable).toBe(false);
        }),
      ),
    );
  });
});
