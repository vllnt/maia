import { it } from "@effect/vitest";
import {
  localNodeSuccessResultSchema,
  portLeaseAcquireResultSchema,
  portLeaseListResultSchema,
  portLeaseReleaseResultSchema,
  portLeaseRenewResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { executeLocalControlRequest } from "../application/control-request.js";
import { RepositoryInspector } from "../project-workspace/repository/inspector.js";
import {
  fakeProbe,
  insertSession,
  makeTestService,
  openPortLeaseDatabase,
} from "../testing/port-lease-database.js";

import type { PortLeaseRequest } from "./contract.js";

type Services = Parameters<typeof executeLocalControlRequest>[0];
const inaccessible = (): never => {
  throw new Error("Unexpected authority access");
};
/** Every other authority throws on access; port leases alone answer. */
const blockedWith = (portLeases?: Services["portLeases"]): Services => ({
  get codex(): never {
    return inaccessible();
  },
  get database(): never {
    return inaccessible();
  },
  get execution(): never {
    return inaccessible();
  },
  get installedHarnesses(): never {
    return inaccessible();
  },
  get maiaVersion(): never {
    return inaccessible();
  },
  get monitor(): never {
    return inaccessible();
  },
  profile: "default",
  get runtimeDirectory(): never {
    return inaccessible();
  },
  get status(): never {
    return inaccessible();
  },
  get terminal(): never {
    return inaccessible();
  },
  ...(portLeases === undefined ? {} : { portLeases }),
});
const blocked = blockedWith();
const inspector = RepositoryInspector.of({
  inspect: inaccessible,
  revalidate: inaccessible,
});

const route = (
  services: Services,
  request: PortLeaseRequest,
  invocationCredential?: Uint8Array,
) =>
  executeLocalControlRequest(services, request, {
    commandId: "request_one",
    ...(invocationCredential === undefined ? {} : { invocationCredential }),
  }).pipe(Effect.provideService(RepositoryInspector, inspector));

const withLeases = Effect.gen(function* () {
  const database = openPortLeaseDatabase();
  insertSession(database, "session_a");
  const portLeases = yield* makeTestService({
    database,
    probe: fakeProbe().probe,
  });
  return blockedWith(portLeases);
});

describe("port lease operations at the Node handler", () => {
  it.effect(
    "acquire, renew, release and list each answer their protocol contract",
    () =>
      Effect.gen(function* () {
        const services = yield* withLeases;
        const acquired = yield* route(services, {
          method: "port.lease.acquire",
          parameters: {
            commandId: "command_1",
            count: 2,
            purpose: "web",
            sessionId: "session_a",
          },
        });
        const lease = portLeaseAcquireResultSchema.parse(acquired).lease;
        expect(lease.ports).toEqual([41_000, 41_001]);
        expect(localNodeSuccessResultSchema.parse(acquired)).toEqual(acquired);
        const renewed = yield* route(services, {
          method: "port.lease.renew",
          parameters: {
            commandId: "command_2",
            expectedRevision: "1",
            leaseId: lease.leaseId,
          },
        });
        expect(portLeaseRenewResultSchema.parse(renewed).lease.revision).toBe(
          "2",
        );
        const listed = yield* route(services, {
          method: "port.lease.list",
          parameters: { limit: 10, sessionId: "session_a" },
        });
        expect(portLeaseListResultSchema.parse(listed).items).toHaveLength(1);
        const released = yield* route(services, {
          method: "port.lease.release",
          parameters: { commandId: "command_3", leaseId: lease.leaseId },
        });
        expect(portLeaseReleaseResultSchema.parse(released).lease.state).toBe(
          "released",
        );
        expect(released).toMatchObject({
          receipt: {
            actorId: "actor_local_user",
            method: "port.lease.release",
            target: { id: lease.leaseId, type: "port_lease" },
          },
        });
      }),
  );

  it.effect("refuses an Invocation attachment before any lease access", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        route(
          blocked,
          { method: "port.lease.list", parameters: { limit: 1 } },
          new Uint8Array(32),
        ),
      );
      expect(failure.code).toBe("authentication_failed");
    }),
  );

  it.effect("reports a Node without port leasing as not implemented", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        route(blocked, { method: "port.lease.list", parameters: { limit: 1 } }),
      );
      expect(failure.code).toBe("command_not_implemented");
    }),
  );
});
