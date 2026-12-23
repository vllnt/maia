import { generateKeyPairSync } from "node:crypto";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Redacted } from "effect";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  githubKeyRef,
  type SecretStoreService,
} from "../secret-store/index.js";
import { makeMemorySecretStore } from "../testing/memory-secret-store.js";

import { executeGithubRequest } from "./application.js";
import { encodeAppKey } from "./client/index.js";
import type { GithubRequest } from "./records/index.js";
import {
  createConnectionRequest,
  makeGithubTestStore,
  TEST_APP_KEY_PEM,
} from "./testing/store-fixture.js";

const TABLES = [
  "command_receipts",
  "domain_events",
  "github_connections",
  "pr_events",
  "pr_links",
];

/** A Node's GitHub services over a temporary accounts directory and an in-memory secret store. */
const setup = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const directory = yield* fileSystem.makeTempDirectoryScoped({
    prefix: "maia-github-application-",
  });
  const accountsDirectory = join(directory, "accounts");
  yield* fileSystem.makeDirectory(accountsDirectory, { mode: 0o700 });
  const { database, operations } = yield* makeGithubTestStore;
  const secrets = makeMemorySecretStore();
  const services = {
    accountsDirectory,
    database: operations,
    profile: "fixture",
    secrets,
  };
  return {
    accountsDirectory,
    fileSystem,
    rows: () =>
      TABLES.flatMap((table) =>
        database.prepare(`SELECT * FROM ${table}`).all(),
      )
        .map((row) => JSON.stringify(row))
        .join("\n"),
    run: (request: GithubRequest) => executeGithubRequest(services, request),
    secrets,
    services,
  };
}).pipe(Effect.provide(NodeFileSystem.layer));

type Fixture = Effect.Success<typeof setup>;

/** What the App key reads as in the secret store and as the person pasted it. */
const keyTexts = Effect.gen(function* () {
  const stored = Redacted.value(yield* encodeAppKey(TEST_APP_KEY_PEM));
  const [, firstBodyLine = ""] = TEST_APP_KEY_PEM.split("\n");
  return [stored.slice(0, 64), firstBodyLine];
});

const expectNoKey = (fixture: Fixture, output: unknown) =>
  Effect.gen(function* () {
    const dump = `${JSON.stringify(output)}\n${fixture.rows()}`;
    (yield* keyTexts).forEach((text) => {
      expect(text.length).toBeGreaterThan(32);
      expect(dump).not.toContain(text);
    });
  });

const created = (fixture: Fixture, commandId = "command_create") =>
  fixture.run(createConnectionRequest({ commandId }));

const refusedBeforeAnyRecord = (fixture: Fixture, privateKey: string) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      fixture.run({
        method: "connection.github.create",
        parameters: {
          ...createConnectionRequest().parameters,
          privateKey,
        },
      }),
    );
    expect(fixture.rows()).toBe("");
    return error;
  });

describe("connection.github.create", () => {
  it.effect(
    "journals the Connection, keeps the key in the secret store and returns no key",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const result = yield* created(fixture);
        expect(result).toMatchObject({
          connection: { state: "active" },
          delivery: "new",
          keyCustody: "stored",
          method: "connection.github.create",
        });
        if (result.method !== "connection.github.create") return;
        const stored = yield* fixture.secrets.get(
          githubKeyRef(result.connection.connectionId),
        );
        expect(Redacted.value(stored)).toMatch(/^[A-Za-z0-9_-]+$/u);
        yield* expectNoKey(fixture, result);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "makes the Connection's root a private directory, and holds the key nowhere in it",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const result = yield* created(fixture);
        if (result.method !== "connection.github.create") return;
        const root = join(
          fixture.accountsDirectory,
          result.connection.connectionId,
        );
        const info = yield* fixture.fileSystem.stat(root);
        expect(info.mode & 0o777).toBe(0o700);
        expect(yield* fixture.fileSystem.readDirectory(root)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "replays a retry with the same command id and keeps the key it already holds",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const first = yield* created(fixture);
        const retry = yield* created(fixture);
        expect(retry).toMatchObject({
          delivery: "duplicate",
          keyCustody: "kept",
        });
        if (first.method !== "connection.github.create") return;
        expect(retry).toMatchObject({
          connection: { connectionId: first.connection.connectionId },
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "lets a retry store the key when the first attempt stopped before it",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const attempts = { failed: false };
        const flaky: SecretStoreService = {
          ...fixture.secrets,
          put: (ref, value) =>
            attempts.failed
              ? fixture.secrets.put(ref, value)
              : Effect.suspend(() => {
                  attempts.failed = true;
                  return Effect.fail(
                    makeNodeRuntimeError(
                      "storage_failed",
                      "The secret store is unavailable.",
                    ),
                  );
                }),
        };
        const services = { ...fixture.services, secrets: flaky };
        const request = createConnectionRequest();
        const failure = yield* Effect.flip(
          executeGithubRequest(services, request),
        );
        expect(failure.code).toBe("storage_failed");
        expect(fixture.rows()).toContain("command_create");
        const retry = yield* executeGithubRequest(services, request);
        expect(retry).toMatchObject({
          delivery: "duplicate",
          keyCustody: "stored",
        });
        yield* expectNoKey(fixture, retry);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a key that is not RSA or is under 2048 bits before any record exists",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const weak = generateKeyPairSync("rsa", {
          modulusLength: 1024,
          privateKeyEncoding: { format: "pem", type: "pkcs8" },
          publicKeyEncoding: { format: "pem", type: "spki" },
        }).privateKey;
        const elliptic = generateKeyPairSync("ec", {
          namedCurve: "P-256",
          privateKeyEncoding: { format: "pem", type: "pkcs8" },
          publicKeyEncoding: { format: "pem", type: "spki" },
        }).privateKey;
        const errors = yield* Effect.forEach([weak, elliptic], (key) =>
          refusedBeforeAnyRecord(fixture, key),
        );
        errors.forEach((error) => {
          expect(error.code).toBe("configuration_invalid");
          expect(error.message).not.toContain("BEGIN");
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a key over the secret store's limit before any record exists",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const small = {
          ...fixture.services,
          secrets: { ...fixture.secrets, maximumBytes: 100 },
        };
        const error = yield* Effect.flip(
          executeGithubRequest(small, createConnectionRequest()),
        );
        expect(error).toMatchObject({
          code: "configuration_invalid",
          message: expect.stringContaining("100-byte"),
        });
        expect(fixture.rows()).toBe("");
      }).pipe(Effect.scoped),
  );

  it.effect("creates nothing on a Node without a secret store", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const { secrets: _secrets, ...withoutStore } = fixture.services;
      const error = yield* Effect.flip(
        executeGithubRequest(withoutStore, createConnectionRequest()),
      );
      expect(error.code).toBe("command_not_implemented");
      expect(fixture.rows()).toBe("");
    }).pipe(Effect.scoped),
  );
});

describe("a link without a GitHub App Connection (D-461)", () => {
  const hostParameters = {
    commandId: "command_host_link",
    number: 7,
    repository: "example-org/example-repo",
    sessionId: "session_01",
  };
  const hostLink: GithubRequest = {
    method: "pr.link",
    parameters: hostParameters,
  };

  it.effect("links once the host's gh is ready, and names no Connection", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const result = yield* executeGithubRequest(
        { ...fixture.services, host: { ready: Effect.void } },
        hostLink,
      );
      expect(result).toMatchObject({ delivery: "new", method: "pr.link" });
      if (result.method === "pr.link")
        expect(result.link).not.toHaveProperty("connectionId");
    }).pipe(Effect.scoped),
  );

  it.effect(
    "fails closed with the reason the gh reader names, and records nothing",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const reason = makeNodeRuntimeError(
          "host_authority_disabled",
          "Host authority is disabled on this Node.",
        );
        const refused = yield* Effect.flip(
          executeGithubRequest(
            { ...fixture.services, host: { ready: Effect.fail(reason) } },
            hostLink,
          ),
        );
        expect(refused).toBe(reason);
        const missing = yield* Effect.flip(
          executeGithubRequest(fixture.services, hostLink),
        );
        expect(missing.code).toBe("command_not_implemented");
        expect(missing.message).toContain("--connection");
        expect(fixture.rows()).toBe("");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "returns a retried link's first receipt before it checks gh again",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const first = yield* executeGithubRequest(
          { ...fixture.services, host: { ready: Effect.void } },
          hostLink,
        );
        const retried = yield* executeGithubRequest(
          {
            ...fixture.services,
            host: {
              ready: Effect.die("A retry checked gh before its receipt."),
            },
          },
          hostLink,
        );
        expect(retried).toMatchObject({ delivery: "duplicate" });
        if (first.method === "pr.link" && retried.method === "pr.link") {
          expect(retried.receipt).toEqual(first.receipt);
          expect(retried.link).toEqual(first.link);
        }
      }).pipe(Effect.scoped),
  );

  it.effect("never asks the gh reader for a link through a Connection", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const createdResult = yield* created(fixture);
      if (createdResult.method !== "connection.github.create") return;
      const result = yield* executeGithubRequest(
        {
          ...fixture.services,
          host: {
            ready: Effect.die("The gh reader was asked for an App link."),
          },
        },
        {
          method: "pr.link",
          parameters: {
            ...hostParameters,
            connectionId: createdResult.connection.connectionId,
          },
        },
      );
      expect(result.method).toBe("pr.link");
    }).pipe(Effect.scoped),
  );
});

describe("who may manage GitHub Connections and links", () => {
  it.effect(
    "refuses a caller that carries an Invocation credential, for every operation",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const credential = new Uint8Array(32).fill(7);
        const requests: readonly GithubRequest[] = [
          createConnectionRequest(),
          { method: "connection.github.show", parameters: {} },
          { method: "pr.status", parameters: { sessionId: "session_01" } },
        ];
        const errors = yield* Effect.forEach(requests, (request) =>
          Effect.flip(
            executeGithubRequest(fixture.services, request, credential),
          ),
        );
        errors.forEach((error) => {
          expect(error.code).toBe("authentication_failed");
        });
        expect(fixture.rows()).toBe("");
      }).pipe(Effect.scoped),
  );
});

describe("a Connection's life", () => {
  it.effect(
    "is created, shown with no key and revoked, keeping its record",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const result = yield* created(fixture);
        if (result.method !== "connection.github.create") return;
        const { connectionId } = result.connection;
        const shown = yield* fixture.run({
          method: "connection.github.show",
          parameters: { connectionId },
        });
        expect(shown).toMatchObject({
          connections: [{ connectionId, revision: "1", state: "active" }],
          method: "connection.github.show",
        });
        const revoked = yield* fixture.run({
          method: "connection.github.revoke",
          parameters: {
            commandId: "command_revoke",
            connectionId,
            expectedRevision: "1",
          },
        });
        expect(revoked).toMatchObject({
          connection: { connectionId, revision: "2", state: "revoked" },
          delivery: "new",
        });
        const listed = yield* fixture.run({
          method: "connection.github.show",
          parameters: {},
        });
        expect(listed).toMatchObject({
          connections: [{ connectionId, state: "revoked" }],
        });
        yield* expectNoKey(fixture, [shown, revoked, listed]);
      }).pipe(Effect.scoped),
  );
});
