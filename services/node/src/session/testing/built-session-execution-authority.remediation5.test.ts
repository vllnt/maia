import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { Cause, Effect, Exit, Fiber, Option } from "effect";
import { describe, expect, it } from "vitest";

import {
  BuiltSessionExecutionAuthority,
  type BuiltSessionInvocationRequest,
  type OfficialFakeControl,
  openBuiltSessionTestHarness,
} from "./built-session-execution-authority.js";
import type { BuiltSessionAuthorityFailure } from "./built-session-execution-failure.js";
import { builtSessionExecutionLimits } from "./built-session-execution-policy.js";
import type { FakeProviderScript } from "./built-session-execution-provider.js";

const requestOf = (
  extra: Partial<BuiltSessionInvocationRequest> = {},
): BuiltSessionInvocationRequest => ({
  allowTestProvider: true,
  cleanupReserveMilliseconds: 20,
  cliArguments: ["--json"],
  environment: {},
  maximumTotalMilliseconds: 80,
  maxOutputBytes: 1024,
  ownerKind: "built-session-cli",
  program: "/fake/maia",
  ...extra,
});

const withHarness = <TValue, TError>(
  script: FakeProviderScript,
  body: (input: {
    readonly authority: BuiltSessionExecutionAuthority["Service"];
    readonly control: OfficialFakeControl;
    readonly sessionAuthorityId: string;
  }) => Effect.Effect<TValue, TError>,
): Effect.Effect<TValue, BuiltSessionAuthorityFailure | TError> =>
  Effect.gen(function* () {
    const harness = yield* openBuiltSessionTestHarness(script);
    return yield* Effect.gen(function* () {
      const authority = yield* BuiltSessionExecutionAuthority;
      const { sessionAuthorityId } = yield* authority.createSession({});
      return yield* body({
        authority,
        control: harness.control,
        sessionAuthorityId,
      });
    }).pipe(Effect.provide(harness.layer));
  });

const failureReason = (
  exit: Exit.Exit<unknown, BuiltSessionAuthorityFailure>,
): string => {
  expect(Exit.isFailure(exit)).toBe(true);
  if (!Exit.isFailure(exit)) {
    throw new Error("Expected the built-session invocation to fail.");
  }
  const reason = Option.getOrUndefined(
    Cause.findErrorOption(exit.cause),
  )?.reason;
  if (reason === undefined) {
    throw new Error("Expected a typed built-session failure reason.");
  }
  return reason;
};

const required = <TValue>(value: TValue | undefined): TValue => {
  if (value === undefined) throw new Error("Expected a defined test value.");
  return value;
};

const awaitWaiterCount = Effect.fn("BuiltSessionTest.awaitWaiterCount")(
  function* (
    control: OfficialFakeControl,
    field: "eventWaiters" | "gateWaiters",
    expected: number,
  ) {
    const snapshot = yield* control.inspect().pipe(
      Effect.tap((current) =>
        current[field] === expected ? Effect.void : Effect.yieldNow,
      ),
      Effect.repeat({
        times: 9999,
        until: (current) => current[field] === expected,
      }),
    );
    if (snapshot[field] === expected) return snapshot;
    return yield* Effect.die(
      new Error(`Official fake ${field} did not reach ${String(expected)}.`),
    );
  },
);

const sourceFiles = async (): Promise<readonly string[]> => {
  const directory = fileURLToPath(new URL(".", import.meta.url));
  const names = await readdir(directory);
  return Promise.all(
    names
      .filter(
        (name) =>
          name.startsWith("built-session-") &&
          name.endsWith(".ts") &&
          !name.includes(".test."),
      )
      .map((name) => readFile(new URL(name, import.meta.url), "utf8")),
  );
};

const sourceModules = async (): Promise<readonly Record<string, unknown>[]> => {
  const directory = fileURLToPath(new URL(".", import.meta.url));
  const directoryNames = await readdir(directory);
  const names = directoryNames.filter(
    (name) =>
      name.startsWith("built-session-") &&
      name.endsWith(".ts") &&
      !name.includes(".test."),
  );
  return Promise.all(
    names.map((name) => import(new URL(name, import.meta.url).href)),
  );
};

const forbiddenAuthorityExports = new Set([
  "BuiltSessionBoundaryProvider",
  "applyLifecycleEvent",
  "bindAuthorityReceipt",
  "bindOfficialFakeProvider",
  "builtSessionAuthorityLayer",
  "builtSessionLifecycleMachine",
  "builtSessionTestAuthorityLayer",
  "createBuiltSessionStore",
  "createOfficialFakeProviderService",
  "createOwnedRecord",
  "createReceiptVerifier",
  "defaultBuiltSessionStore",
  "fakeBuiltSessionBoundaryLayer",
  "handleIdentityMatches",
  "issueRegistrationReceipt",
  "openFakeProviderControl",
  "registerOwnedRecord",
  "resetBuiltSessionStore",
  "runSupervisedCliWithLayer",
  "unsignedFakeProviderService",
]);

const enumerateBuiltExports = async (
  path: string,
): Promise<readonly string[]> => {
  const script = `
    import { readFile } from "node:fs/promises";
    import { SourceTextModule, SyntheticModule } from "node:vm";
    const source = (await readFile(process.argv[1], "utf8")).replace(/^#!.*\\n/, "\\n");
    const module = new SourceTextModule(source);
    await module.link(async (specifier) => {
      const namespace = await import(specifier);
      const names = Object.keys(namespace);
      return new SyntheticModule(names, function () {
        for (const name of names) this.setExport(name, namespace[name]);
      });
    });
    process.stdout.write(JSON.stringify(Object.keys(module.namespace)));
  `;
  const result = await promisify(execFile)(
    process.execPath,
    ["--experimental-vm-modules", "--input-type=module", "-e", script, path],
    { maxBuffer: 1024 * 1024 },
  );
  return JSON.parse(result.stdout) as readonly string[];
};

describe("built-session remediation-5 counterexamples", () => {
  it("saturates the actual event path and forgets interrupted waiters", async () => {
    const result = await Effect.runPromise(
      openBuiltSessionTestHarness({}).pipe(
        Effect.flatMap((harness) =>
          Effect.gen(function* () {
            const fibers = yield* Effect.all(
              Array.from(
                { length: builtSessionExecutionLimits.maxEventWaiters },
                (_, index) =>
                  Effect.gen(function* () {
                    const fiber = yield* harness.control
                      .awaitEvent("acquireEntered")
                      .pipe(Effect.forkChild);
                    yield* awaitWaiterCount(
                      harness.control,
                      "eventWaiters",
                      index + 1,
                    );
                    return fiber;
                  }),
              ),
              { concurrency: 1 },
            );
            const saturated = yield* harness.control
              .awaitEvent("acquireEntered")
              .pipe(Effect.exit);
            const atCapacity = yield* harness.control.inspect();
            yield* Fiber.interruptAll(fibers);
            yield* Fiber.awaitAll(fibers);
            const afterInterrupt = yield* awaitWaiterCount(
              harness.control,
              "eventWaiters",
              0,
            );
            return { afterInterrupt, atCapacity, saturated };
          }),
        ),
      ),
    );
    expect(failureReason(result.saturated)).toBe("deadline");
    expect(result.atCapacity.eventWaiters).toBe(
      builtSessionExecutionLimits.maxEventWaiters,
    );
    expect(result.atCapacity.gateWaiters).toBe(0);
    expect(result.afterInterrupt.eventWaiters).toBe(0);
  });

  it("saturates the actual gate path and forgets interrupted waiters", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { heldGates: ["open"] },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const request = requestOf({
              cleanupReserveMilliseconds: 600,
              maximumTotalMilliseconds: 10_000,
              sessionAuthorityId,
            });
            const fibers = yield* Effect.all(
              Array.from(
                { length: builtSessionExecutionLimits.maxEventWaiters },
                (_, index) =>
                  Effect.gen(function* () {
                    const entered = yield* control
                      .awaitEvent("acquireEntered")
                      .pipe(Effect.forkChild);
                    const invocation = yield* authority
                      .runInvocation(request)
                      .pipe(Effect.forkChild);
                    yield* Fiber.join(entered);
                    yield* awaitWaiterCount(control, "gateWaiters", index + 1);
                    return invocation;
                  }),
              ),
              { concurrency: 1 },
            );
            const saturated = yield* authority
              .runInvocation(request)
              .pipe(Effect.exit);
            const atCapacity = yield* control.inspect();
            yield* Fiber.interruptAll(fibers);
            yield* Fiber.awaitAll(fibers);
            const afterInterrupt = yield* awaitWaiterCount(
              control,
              "gateWaiters",
              0,
            );
            return { afterInterrupt, atCapacity, saturated };
          }),
      ),
    );
    expect(failureReason(result.saturated)).toBe("cleanup_unknown");
    expect(result.atCapacity.gateWaiters).toBe(
      builtSessionExecutionLimits.maxEventWaiters,
    );
    expect(result.atCapacity.eventWaiters).toBe(0);
    expect(result.afterInterrupt.gateWaiters).toBe(0);
    expect(result.afterInterrupt.eventWaiters).toBe(0);
  });

  it("makes public state mutation impossible at the export surface", async () => {
    const result = await Effect.runPromise(
      withHarness({ exitCode: 0 }, ({ authority, sessionAuthorityId }) =>
        Effect.gen(function* () {
          yield* authority.runInvocation(requestOf({ sessionAuthorityId }));
          const first = yield* authority.inspectSession(sessionAuthorityId);
          expect(Object.isFrozen(first)).toBe(true);
          expect("store" in authority).toBe(false);
          return first;
        }),
      ),
    );
    expect(() => {
      (result as { cleanupActive: number }).cleanupActive = 99;
    }).toThrow();
    const sources = await sourceFiles();
    expect(
      sources.some((source) =>
        source.includes("export const createBuiltSessionStore"),
      ),
    ).toBe(false);
    const serviceType = sources
      .map((source) => {
        const start = source.indexOf(
          "export type BuiltSessionExecutionAuthorityService = {",
        );
        if (start < 0) return "";
        const end = source.indexOf("\n};", start);
        return end < 0 ? "" : source.slice(start, end + 3);
      })
      .find((block) => block.length > 0);
    expect(serviceType).toBeDefined();
    expect(serviceType).not.toMatch(/\bstore\b/u);
    const modules = await sourceModules();
    const exported = modules.flatMap((module) => Object.keys(module));
    expect(
      exported.filter((name) => forbiddenAuthorityExports.has(name)),
    ).toEqual([]);
    expect(
      modules.every((module) =>
        Object.values(module).every(
          (value) =>
            !Array.isArray(value) &&
            !(value instanceof Map) &&
            !(value instanceof Set) &&
            !(value instanceof Uint8Array),
        ),
      ),
    ).toBe(true);
    const supervisor = await import("./built-session-cli-supervisor.js");
    expect(Object.keys(supervisor).sort()).toEqual([
      "SupervisedCliFailure",
      "defaultSupervisedCliLimits",
      "runSupervisedCli",
      "supervisedCliSettlementBoundMs",
    ]);
    const builtSupervisor: unknown = await import(
      new URL(
        "../../../dist/session/testing/built-session-cli-supervisor.js",
        import.meta.url,
      ).href
    );
    if (builtSupervisor === null || typeof builtSupervisor !== "object") {
      throw new Error("Expected the built supervisor module namespace.");
    }
    expect(Object.keys(builtSupervisor).sort()).toEqual([
      "SupervisedCliFailure",
      "defaultSupervisedCliLimits",
      "runSupervisedCli",
      "supervisedCliSettlementBoundMs",
    ]);
    const nodeBundle = fileURLToPath(
      new URL("../../../dist/bin/maia-node.mjs", import.meta.url),
    );
    const cliBundle = fileURLToPath(
      new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
    );
    await Promise.all(
      [nodeBundle, cliBundle].map(async (bundle) => {
        const exports = await enumerateBuiltExports(bundle);
        expect(exports).toEqual([]);
        const builtSource = await readFile(bundle, "utf8");
        expect(
          [...forbiddenAuthorityExports].every(
            (forbidden) => !builtSource.includes(forbidden),
          ),
        ).toBe(true);
      }),
    );
  });

  it("does not export a registration or root signer", async () => {
    const sources = await sourceFiles();
    expect(
      sources.some((source) =>
        source.includes("export const registerOwnedRecord"),
      ),
    ).toBe(false);
    expect(
      sources.some((source) => source.includes("export const createOwnedRoot")),
    ).toBe(false);
  });

  it("rejects fractional maxOutputBytes before official provider work", async () => {
    const result = await Effect.runPromise(
      withHarness({}, ({ authority, control, sessionAuthorityId }) =>
        Effect.gen(function* () {
          const exit = yield* authority
            .runInvocation(
              requestOf({ maxOutputBytes: 0.5, sessionAuthorityId }),
            )
            .pipe(Effect.exit);
          return { exit, fake: yield* control.inspect() };
        }),
      ),
    );
    expect(failureReason(result.exit)).toBe("spawn");
    expect(result.fake.acquireCalls).toBe(0);
  });

  it("has no arbitrary provider composition on the export surface", async () => {
    const sources = await sourceFiles();
    expect(
      sources.some((source) =>
        source.includes("export const builtSessionAuthorityLayer"),
      ),
    ).toBe(false);
    expect(
      sources.some((source) =>
        source.includes("export class BuiltSessionBoundaryProvider"),
      ),
    ).toBe(false);
    expect(
      sources.some((source) =>
        source.includes("export const unsignedFakeProviderService"),
      ),
    ).toBe(false);
    expect(
      sources.some((source) =>
        source.includes("export const fakeBuiltSessionBoundaryLayer"),
      ),
    ).toBe(false);
    const hostileComposition = await Effect.runPromise(
      openBuiltSessionTestHarness(
        Object.defineProperty({}, "exitCode", {
          enumerable: true,
          get: () => 0,
        }),
        {
          admissionPermits: 1,
          provider: { run: () => Effect.void },
        },
      ).pipe(Effect.exit),
    );
    expect(Exit.isFailure(hostileComposition)).toBe(true);
  });

  it("settles official interruptible never cleanup for first and second callers", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { censusNeverOnCall: 3 },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const cleanupEntered = yield* control
              .awaitEvent("emptyEntered")
              .pipe(Effect.forkChild);
            const first = authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.exit);
            const fiber = yield* first.pipe(Effect.forkChild);
            yield* Fiber.join(cleanupEntered);
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const second =
              ids[0] === undefined ? Effect.void : authority.release(ids[0]);
            const [exit] = yield* Effect.all([Fiber.await(fiber), second], {
              concurrency: 2,
            });
            const invocation =
              ids[0] === undefined
                ? undefined
                : yield* authority.inspectInvocation(ids[0]);
            return {
              exit,
              invocation,
              registry: yield* authority.inspectReleaseRegistry(),
              session: yield* authority.inspectSession(sessionAuthorityId),
            };
          }),
      ),
    );
    expect(result.invocation?.releaseCompleted).toBe(true);
    expect(result.registry).toEqual({ latches: 0, scopes: 0 });
    expect(result.session.cleanupActive).toBe(0);
  });

  it("rejects a mismatched full handle identity before census", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { handleOwnerKind: "built-session-node" },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const exit = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.exit);
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const invocation =
              ids[0] === undefined
                ? undefined
                : yield* authority.inspectInvocation(ids[0]);
            return { exit, fake: yield* control.inspect(), invocation };
          }),
      ),
    );
    expect(failureReason(result.exit)).toBe("cleanup_unknown");
    expect(result.fake.censusCalls).toBe(0);
    expect(result.invocation?.handlePublished).toBe(false);
  });

  it("settles first, second, and third release callers without a new latch", async () => {
    const result = await Effect.runPromise(
      withHarness({ exitCode: 0 }, ({ authority, sessionAuthorityId }) =>
        Effect.gen(function* () {
          yield* authority.runInvocation(requestOf({ sessionAuthorityId }));
          const ids =
            yield* authority.inspectSessionInvocations(sessionAuthorityId);
          const id = required(ids[0]);
          yield* Effect.all(
            [
              authority.release(id),
              authority.release(id),
              authority.release(id),
            ],
            { concurrency: 3 },
          );
          return {
            invocation: yield* authority.inspectInvocation(id),
            registry: yield* authority.inspectReleaseRegistry(),
            session: yield* authority.inspectSession(sessionAuthorityId),
          };
        }),
      ),
    );
    expect(result.invocation.releaseCompleted).toBe(true);
    expect(result.registry).toEqual({ latches: 0, scopes: 0 });
    expect(result.session.cleanupActive).toBe(0);
  });

  it("counts overlapping same-session cleanups as 2 then 1 then 0", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { exitCode: 0, heldGates: ["terminate"] },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const first = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.forkChild);
            yield* control.awaitEvent("terminateEntered");
            const midFirst =
              yield* authority.inspectSession(sessionAuthorityId);
            const second = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.forkChild);
            yield* control.awaitEvent("terminateEntered");
            const both = yield* authority.inspectSession(sessionAuthorityId);
            yield* control.releaseGate("terminate");
            yield* Fiber.join(first);
            const afterFirst =
              yield* authority.inspectSession(sessionAuthorityId);
            yield* control.releaseGate("terminate");
            yield* Fiber.join(second);
            const afterSecond =
              yield* authority.inspectSession(sessionAuthorityId);
            return {
              afterFirst: afterFirst.cleanupActive,
              afterSecond: afterSecond.cleanupActive,
              both: both.cleanupActive,
              midFirst: midFirst.cleanupActive,
            };
          }),
      ),
    );
    expect(result.midFirst).toBe(1);
    expect(result.both).toBe(2);
    expect(result.afterFirst).toBe(1);
    expect(result.afterSecond).toBe(0);
  });

  it("rejects a hostile over-max official script before provider allocation", async () => {
    const exit = await Effect.runPromise(
      openBuiltSessionTestHarness({
        censusNeverOnCall: 99,
      }).pipe(Effect.exit),
    );
    expect(Exit.isFailure(exit)).toBe(true);
  });

  it("atomically caps retained invocations during concurrent admission", async () => {
    const result = await Effect.runPromise(
      withHarness({ open: "defect" }, ({ authority, sessionAuthorityId }) =>
        Effect.gen(function* () {
          yield* Effect.all(
            Array.from({ length: 264 }, () =>
              authority
                .runInvocation(
                  requestOf({
                    cleanupReserveMilliseconds: 600,
                    maximumTotalMilliseconds: 10_000,
                    sessionAuthorityId,
                  }),
                )
                .pipe(Effect.exit),
            ),
            { concurrency: "unbounded" },
          );
          const retained =
            yield* authority.inspectSessionInvocations(sessionAuthorityId);
          const overflow = yield* authority
            .runInvocation(requestOf({ sessionAuthorityId }))
            .pipe(Effect.exit);
          return { overflow, retained };
        }),
      ),
    );
    expect(result.retained).toHaveLength(256);
    expect(failureReason(result.overflow)).toBe("spawn");
  });

  it("atomically rejects sessions beyond the retained-session cap", async () => {
    const results = await Effect.runPromise(
      openBuiltSessionTestHarness({}).pipe(
        Effect.flatMap((harness) =>
          Effect.gen(function* () {
            const authority = yield* BuiltSessionExecutionAuthority;
            return yield* Effect.all(
              Array.from({ length: 72 }, () =>
                authority.createSession({}).pipe(Effect.exit),
              ),
              { concurrency: "unbounded" },
            );
          }).pipe(Effect.provide(harness.layer)),
        ),
      ),
    );
    expect(results.filter(Exit.isSuccess)).toHaveLength(64);
    expect(results.filter(Exit.isFailure)).toHaveLength(8);
  });
});
