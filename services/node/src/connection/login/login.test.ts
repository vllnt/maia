import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Deferred, Effect, Exit, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { makeTelemetryLayer } from "../../telemetry/index.js";
import { executeConnectionRequest } from "../index.js";
import type { ConnectionRequest } from "../records/index.js";
import {
  allRows,
  type NodeServices,
  run,
  useApplicationLifecycle,
} from "../testing/application-fixture.js";

import {
  commandRow,
  completeRequest,
  completeWith,
  PASTED_CODE,
  type SignInGate,
  signInServices,
  startPasted,
} from "./testing/sign-in-fixture.js";

useApplicationLifecycle();

describe("connection.login.complete", () => {
  it("records a Claude Code sign-in the CLI finished, keeps no trace of the code and replays a retry", async () => {
    const { seen, services } = await signInServices();
    await expect(startPasted(services)).resolves.toMatchObject({
      connection: { revision: "2" },
      login: { authUrl: "https://claude.com/cai/oauth/authorize?code=true" },
    });
    const finished = await completeWith(services);
    expect(finished).toMatchObject({
      commandId: "command_complete",
      connection: { connectionId: "connection_1", revision: "3" },
      delivery: "new",
      expectedRevision: "2",
      method: "connection.login.complete",
      receipt: {
        aggregateRevision: "3",
        method: "connection.login.complete",
        target: { id: "connection_1", type: "connection" },
      },
    });
    // Each vendor call runs inside the account's sign-in lock.
    expect(seen).toEqual({
      codes: [`login_01:${PASTED_CODE}`],
      ended: [],
      flows: ["pasted-code"],
      locked: [
        "enter:connection_1",
        "start",
        "leave:connection_1",
        "enter:connection_1",
        "complete",
        "leave:connection_1",
      ],
    });
    expect(JSON.stringify(finished)).not.toContain(PASTED_CODE);
    expect(allRows(services.sqlite)).not.toContain(PASTED_CODE);
    expect(allRows(services.sqlite)).toContain("connection.login.completed");
    expect(
      JSON.stringify(commandRow(services.sqlite, "command_complete")),
    ).not.toContain(PASTED_CODE);
    await expect(completeWith(services)).resolves.toMatchObject({
      connection: { revision: "3" },
      delivery: "duplicate",
    });
    expect(seen.codes).toHaveLength(1);
  });

  it("records nothing when the CLI cannot finish sign-in", async () => {
    const { seen, services } = await signInServices(false);
    await startPasted(services);
    const before = allRows(services.sqlite);
    await expect(completeWith(services)).rejects.toMatchObject({
      code: "configuration_invalid",
      message: "Claude Code could not finish sign-in. Start sign-in again.",
    });
    expect(allRows(services.sqlite)).toBe(before);
    expect(commandRow(services.sqlite, "command_complete")).toBeUndefined();
    expect(seen.codes).toHaveLength(1);
  });

  it("refuses a stale revision and a Codex account before the code reaches a CLI", async () => {
    const { seen, services } = await signInServices();
    await startPasted(services);
    await expect(
      completeWith(services, { expectedRevision: "1" }),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    await run(services, {
      method: "connection.create",
      parameters: {
        commandId: "command_codex",
        configRootKind: "maia-managed",
        executor: EXECUTOR_IDS.codex,
        name: "codex-1",
      },
    });
    await expect(
      run(services, {
        method: "connection.login.complete",
        parameters: {
          authorizationCode: PASTED_CODE,
          commandId: "command_codex_complete",
          connectionId: "connection_2",
          expectedRevision: "1",
          loginId: "login_01",
        },
      }),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
    expect(seen.codes).toEqual([]);
  });

  it("records a sign-in whose caller went away while the CLI took the code, so a retry replays it", async () => {
    const gate: SignInGate = {
      entered: Deferred.makeUnsafe(),
      release: Deferred.makeUnsafe(),
    };
    const { seen, services } = await signInServices(true, gate);
    await startPasted(services);
    await Effect.runPromise(
      Effect.gen(function* () {
        const completing = yield* Effect.forkChild(
          executeConnectionRequest(services, completeRequest()),
        );
        yield* Deferred.await(gate.entered);
        const interrupting = yield* Effect.forkChild(
          Fiber.interrupt(completing),
        );
        // The interruption reaches the waiting completion before the CLI answers.
        yield* Effect.forEach(
          Array.from({ length: 50 }),
          () => Effect.yieldNow,
          {
            discard: true,
          },
        );
        yield* Deferred.done(gate.release, Exit.void);
        yield* Fiber.join(interrupting);
      }),
    );
    expect(commandRow(services.sqlite, "command_complete")).toBeDefined();
    await expect(completeWith(services)).resolves.toMatchObject({
      connection: { revision: "3" },
      delivery: "duplicate",
    });
    expect(seen.codes).toHaveLength(1);
  });

  it("takes no sign-in lock for an account the Node does not hold", async () => {
    const { seen, services } = await signInServices();
    const missing = { connectionId: "connection_missing" };
    await expect(
      run(services, {
        method: "connection.login.start",
        parameters: {
          commandId: "command_missing_start",
          expectedRevision: "1",
          flow: "pasted-code",
          ...missing,
        },
      }),
    ).rejects.toMatchObject({ code: "resource_not_found" });
    const request = completeRequest();
    await expect(
      run(services, {
        ...request,
        parameters: { ...request.parameters, ...missing },
      } as ConnectionRequest),
    ).rejects.toMatchObject({ code: "resource_not_found" });
    expect(seen.locked).toEqual([]);
  });
});

/** The journal refuses the next login record as if the account had changed meanwhile. */
const refusingRecords = (services: NodeServices): NodeServices => ({
  ...services,
  database: {
    ...services.database,
    recordConnectionLogin: () =>
      Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The connection changed since the expected revision.",
          true,
        ),
      ),
  },
});

describe("connection.login journal refusals", () => {
  it("ends a new sign-in whose start the journal refuses", async () => {
    const { seen, services } = await signInServices();
    await expect(startPasted(refusingRecords(services))).rejects.toMatchObject({
      code: "storage_conflict",
    });
    expect(seen.ended).toEqual(["login_01"]);
  });

  it("says a finished sign-in stands when the account changed while it waited", async () => {
    const { services } = await signInServices();
    await startPasted(services);
    await expect(completeWith(refusingRecords(services))).rejects.toMatchObject(
      {
        code: "storage_conflict",
        message:
          "Claude Code signed in, but the account changed while it waited: reload the account; it needs no new sign-in.",
      },
    );
  });
});

describe("connection.login.complete telemetry", () => {
  it("leaves the code out of every log annotation and span attribute, even when the request is recorded whole", async () => {
    const { services } = await signInServices();
    await startPasted(services);
    const lines: string[] = [];
    const parameters = {
      authorizationCode: PASTED_CODE,
      commandId: "command_complete",
      connectionId: "connection_1",
      expectedRevision: "2",
      loginId: "login_01",
    };
    await Effect.runPromise(
      executeConnectionRequest(services, {
        method: "connection.login.complete",
        parameters,
      }).pipe(
        Effect.tap(() => Effect.logInfo("connection.request", parameters)),
        Effect.annotateLogs(parameters),
        Effect.withSpan("connection.request", { attributes: parameters }),
        Effect.provide(
          makeTelemetryLayer({
            component: "test",
            flushWindow: "1 hour",
            write: (batch) =>
              Effect.sync(() => {
                lines.push(...batch);
              }),
          }),
        ),
        Effect.scoped,
      ),
    );
    const written = lines.join("\n");
    expect(written).toContain("connection.request");
    expect(written).toContain("[REDACTED]");
    expect(written).not.toContain(PASTED_CODE);
  });
});

describe("connection.login.start flows", () => {
  it("lets Claude Code sign in with a pasted code alone and Codex never with one", async () => {
    const { seen, services } = await signInServices();
    await Promise.all(
      (["browser", "device-code"] as const).map((flow) =>
        expect(
          run(services, {
            method: "connection.login.start",
            parameters: {
              commandId: `command_${flow}`,
              connectionId: "connection_1",
              expectedRevision: "1",
              flow,
            },
          }),
        ).rejects.toMatchObject({
          code: "configuration_invalid",
          message: expect.stringContaining("pasted-code"),
        }),
      ),
    );
    await run(services, {
      method: "connection.create",
      parameters: {
        commandId: "command_codex",
        configRootKind: "maia-managed",
        executor: EXECUTOR_IDS.codex,
        name: "codex-1",
      },
    });
    await expect(
      run(services, {
        method: "connection.login.start",
        parameters: {
          commandId: "command_codex_pasted",
          connectionId: "connection_2",
          expectedRevision: "1",
          flow: "pasted-code",
        },
      }),
    ).rejects.toMatchObject({
      code: "configuration_invalid",
      message:
        "A Codex account signs in with the browser or device-code flow, not pasted-code.",
    });
    expect(seen.flows).toEqual([]);
  });
});
