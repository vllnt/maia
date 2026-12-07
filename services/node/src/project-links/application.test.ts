import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import type { InvocationContextShowResult } from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";
import { describe, expect } from "vitest";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import { makeSessionTestDatabase } from "../testing/database.js";

import {
  executeProjectLinksRequest,
  makeProjectLinksDatabaseOperations,
} from "./application.js";
import type { ProjectLinksRequest } from "./contract.js";

/** A Project another Node holds: this Node has no row for it. */
const scope = {
  containerId: "container_remote",
  projectId: "project_remote01",
} as const;

/** The Node's Project link services for `client`, over a migrated test database. */
const setup = (client?: InvocationContextShowResult) =>
  Effect.gen(function* () {
    const database = makeSessionTestDatabase();
    const operator = yield* showAuthenticatedClientContext("fixture");
    const services = {
      client: Effect.succeed(client ?? operator),
      database: makeProjectLinksDatabaseOperations(
        database,
        yield* Semaphore.make(1),
      ),
    };
    return {
      count: () =>
        database.prepare("SELECT COUNT(*) AS n FROM project_links").get(),
      operator,
      run: (request: ProjectLinksRequest, credential?: Uint8Array) =>
        executeProjectLinksRequest(services, request, credential).pipe(
          Effect.provide(NodeFileSystem.layer),
        ),
    };
  });

const linkFolder = (path: string, commandId: string) =>
  ({
    method: "project.links.change.preview",
    parameters: {
      ...scope,
      change: { kind: "link", target: { kind: "folder", path } },
      commandId,
    },
  }) as const;

describe("who may link, and what a Node checks", () => {
  it.effect(
    "answers a retried folder link with its receipt after the folder went",
    () =>
      Effect.gen(function* () {
        const { run } = yield* setup();
        const folder = mkdtempSync(join(tmpdir(), "maia-link-app-"));
        const preview = yield* run(linkFolder(folder, "command_retry"));
        if (preview.method !== "project.links.change.preview")
          return yield* Effect.die("Expected a preview.");
        const confirm = {
          method: "project.links.change.confirm",
          parameters: {
            ...scope,
            change: preview.change,
            commandId: preview.commandId,
            inputDigest: preview.inputDigest,
            proof: preview.proof,
          },
        } as const;
        const first = yield* run(confirm);
        rmSync(folder, { force: true, recursive: true });
        const again = yield* run(confirm);
        expect(first).toMatchObject({ delivery: "new" });
        expect(again).toMatchObject({
          delivery: "duplicate",
          link: { target: { path: folder } },
        });
        const late = yield* Effect.flip(
          run(linkFolder(folder, "command_after")),
        );
        expect(late.code).toBe("path_invalid");
      }),
  );

  it.effect(
    "refuses an Invocation credential, an attachment, a Session and an Execution Node, for every operation",
    () =>
      Effect.gen(function* () {
        const { operator } = yield* setup();
        const folder = mkdtempSync(join(tmpdir(), "maia-link-app-"));
        const requests: readonly ProjectLinksRequest[] = [
          { method: "project.links.list", parameters: scope },
          linkFolder(folder, "command_denied"),
          {
            method: "project.links.change.confirm",
            parameters: {
              ...linkFolder(folder, "command_denied").parameters,
              inputDigest: `sha256:${"0".repeat(64)}`,
              proof: "p".repeat(43),
            },
          },
        ];
        const callers: readonly InvocationContextShowResult[] = [
          { ...operator, attachmentUsed: true },
          { ...operator, principal: { id: "session_01", kind: "session" } },
          { ...operator, principal: { id: "machine_01", kind: "machine" } },
        ];
        const credential = new Uint8Array(32).fill(7);
        const viaCredential = yield* setup();
        const viaCredentialCodes = yield* Effect.forEach(requests, (request) =>
          Effect.flip(viaCredential.run(request, credential)),
        );
        const callerCodes = yield* Effect.forEach(callers, (caller) =>
          Effect.gen(function* () {
            const denied = yield* setup(caller);
            const refused = yield* Effect.forEach(requests, (request) =>
              Effect.flip(denied.run(request)),
            );
            expect(denied.count()).toEqual({ n: 0 });
            return refused;
          }),
        );
        const codes = [...viaCredentialCodes, ...callerCodes.flat()];
        expect(new Set(codes.map(({ code }) => code))).toEqual(
          new Set(["authentication_failed"]),
        );
        expect(codes).toHaveLength(requests.length * (callers.length + 1));
        rmSync(folder, { force: true, recursive: true });
      }),
  );
});
