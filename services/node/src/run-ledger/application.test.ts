import { runLedgerListResultSchema } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { executeLocalControlRequest } from "../application/index.js";
import { RepositoryInspector } from "../project-workspace/repository/index.js";
import type { NodeDatabaseResource } from "../storage/database/index.js";

import type { RunLedgerRequest } from "./store/index.js";
import { registerWorkspace, unique, withSwarm } from "./testing/swarm.js";

type Services = Parameters<typeof executeLocalControlRequest>[0];
const inaccessible = (): never => {
  throw new Error("Unexpected authority access");
};

/**
 * Every other authority throws on access, and the database answers through
 * its Run ledger store alone: a run.ledger request that reached the
 * terminal-bound run.* handler would touch another table.
 */
const ledgerOnly = (database: NodeDatabaseResource): Services => ({
  get codex(): never {
    return inaccessible();
  },
  database: new Proxy(database, {
    get: (target, key) =>
      key === "runLedger" ? target.runLedger : inaccessible(),
  }),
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
  get terminal(): never {
    return inaccessible();
  },
});

const inspector = RepositoryInspector.of({
  inspect: inaccessible,
  revalidate: inaccessible,
});

const route = (
  services: Services,
  request: RunLedgerRequest,
  invocationCredential?: Uint8Array,
) =>
  executeLocalControlRequest(services, request, {
    commandId: unique("request"),
    ...(invocationCredential === undefined ? {} : { invocationCredential }),
  }).pipe(Effect.provideService(RepositoryInspector, inspector));

describe("Run ledger operations at the Node control handler", () => {
  it("routes run.ledger requests to the ledger, never to the terminal-bound run handler", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { workspaceId } = yield* registerWorkspace(
          swarm,
          unique("routing"),
        );
        const services = ledgerOnly(swarm.database);
        const created = yield* route(services, {
          method: "run.ledger.create",
          parameters: {
            commandId: unique("command_create"),
            tasks: [{ clientKey: "only", dependsOn: [], objective: "Build." }],
            workspaceId,
          },
        });
        const listed = yield* route(services, {
          method: "run.ledger.list",
          parameters: { limit: 10, workspaceId },
        });
        return { created, listed };
      }),
    );
    expect(outcome.created).toMatchObject({
      delivery: "new",
      method: "run.ledger.create",
    });
    expect(runLedgerListResultSchema.parse(outcome.listed).items).toHaveLength(
      1,
    );
  });

  it("refuses an Invocation attachment before any ledger access", async () => {
    const failure = await withSwarm((swarm) =>
      Effect.flip(
        route(
          ledgerOnly(swarm.database),
          {
            method: "run.ledger.list",
            parameters: { limit: 1, workspaceId: "w" },
          },
          new Uint8Array(32),
        ),
      ),
    );
    expect(failure.code).toBe("authentication_failed");
  });
});
