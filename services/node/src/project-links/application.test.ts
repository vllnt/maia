import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import type { InvocationContextShowResult } from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";
import { describe, expect } from "vitest";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import { makeSessionTestDatabase } from "../testing/database/index.js";

import {
  executeProjectLinksRequest,
  makeProjectLinksDatabaseOperations,
} from "./application.js";
import type { ProjectLinksRequest, ProjectLinksResult } from "./contract.js";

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
    const semaphore = yield* Semaphore.make(1);
    const services = {
      client: Effect.succeed(client ?? operator),
      database: makeProjectLinksDatabaseOperations(database, semaphore),
    };
    return {
      count: () =>
        database.prepare("SELECT COUNT(*) AS n FROM project_links").get(),
      operator,
      /** Every row a list, preview or confirmation may write. */
      rows: () =>
        [
          "command_receipts",
          "domain_events",
          "project_link_previews",
          "project_links",
        ].map((table) =>
          database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(),
        ),
      run: (request: ProjectLinksRequest, credential?: Uint8Array) =>
        executeProjectLinksRequest(services, request, credential).pipe(
          Effect.provide(NodeFileSystem.layer),
        ),
      semaphore,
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

const linkRepo = (commandId: string) =>
  ({
    method: "project.links.change.preview",
    parameters: {
      ...scope,
      change: {
        kind: "link",
        target: { host: "github.com", kind: "repo", repository: "o/app" },
      },
      commandId,
    },
  }) as const;

/** The request with a key the protocol schema does not name, at the top level. */
const withExtraKey = <TRequest extends ProjectLinksRequest>(
  request: TRequest,
): TRequest => ({ ...request, extra: true });

/** The confirmation a preview's answer allows. */
const confirmOf = (preview: ProjectLinksResult) => {
  if (preview.method !== "project.links.change.preview")
    throw new Error("Expected a preview.");
  return {
    method: "project.links.change.confirm",
    parameters: {
      ...scope,
      change: preview.change,
      commandId: preview.commandId,
      inputDigest: preview.inputDigest,
      proof: preview.proof,
    },
  } as const;
};

describe("Project link requests decode whole before the writer lock", () => {
  // Each refusal answers while the test holds the writer lock; one that
  // waited for it would hang on the test clock until Vitest's timeout.
  it.effect(
    "refuses an extra top-level key as frame_invalid with no write",
    () =>
      Effect.gen(function* () {
        const { rows, run, semaphore } = yield* setup();
        const confirm = confirmOf(yield* run(linkRepo("command_extra")));
        const before = rows();
        const codes = yield* semaphore.withPermit(
          Effect.forEach(
            [
              { method: "project.links.list", parameters: scope } as const,
              linkRepo("command_extra_preview"),
              confirm,
            ].map(withExtraKey),
            (request) => Effect.map(Effect.flip(run(request)), (e) => e.code),
          ),
        );
        expect(codes).toEqual([
          "frame_invalid",
          "frame_invalid",
          "frame_invalid",
        ]);
        expect(rows()).toEqual(before);
      }),
  );

  it.effect(
    "answers a valid confirmation new, then duplicate with the same receipt",
    () =>
      Effect.gen(function* () {
        const { rows, run } = yield* setup();
        const confirm = confirmOf(yield* run(linkRepo("command_valid")));
        const first = yield* run(confirm);
        const again = yield* run(confirm);
        if (
          first.method !== "project.links.change.confirm" ||
          again.method !== "project.links.change.confirm"
        )
          return yield* Effect.die("Expected confirmations.");
        expect([first.delivery, again.delivery]).toEqual(["new", "duplicate"]);
        expect(again.receipt).toEqual(first.receipt);
        expect(rows()).toEqual([{ n: 1 }, { n: 1 }, { n: 0 }, { n: 1 }]);
      }),
  );
});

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
