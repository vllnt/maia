import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import type { InvocationContextShowResult } from "@maiaos/protocol";
import { Clock, Effect, Exit, Layer, Redacted, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeGatewayFileSecretStore } from "../connection/index.js";
import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import type { NodeRuntimeError } from "../runtime/errors/index.js";
import {
  namedSecretRef,
  type SecretStoreService,
} from "../secret-store/index.js";
import { makeMemorySecretStore } from "../testing/memory-secret-store.js";
import {
  insertSession,
  openPortLeaseDatabase,
} from "../testing/port-lease-database.js";

import { executeSecretRequest, type SecretRequest } from "./application.js";
import { makeSecretRecords } from "./records.js";
import { secretSetInputDigest } from "./store.js";

const FAKE_VALUE = "not-a-real-secret-0000";
const OTHER_VALUE = "also-not-a-real-secret-1111";
const NAME = "deploy_key";
const OPERATOR = "actor_local_user";
const ASKER = { actorId: "actor_session_01", sessionId: "session_01" };

const setup = (
  options: {
    readonly store?: SecretStoreService;
    readonly withoutStore?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-24T10:00:00.000Z"));
    const database = openPortLeaseDatabase();
    insertSession(database, "session_01");
    const semaphore = yield* Semaphore.make(1);
    const records = makeSecretRecords({ database, semaphore });
    const store = options.store ?? makeMemorySecretStore();
    const services = {
      client: showAuthenticatedClientContext("fixture"),
      records,
      ...(options.withoutStore === true ? {} : { store }),
    };
    return {
      database,
      records,
      run: (request: SecretRequest, credential?: Uint8Array) =>
        executeSecretRequest(services, request, credential),
      store,
    };
  });

type Fixture = Effect.Success<ReturnType<typeof setup>>;

type PreviewParameters = Extract<
  SecretRequest,
  { method: "secret.set.preview" }
>["parameters"];

const previewWith = (fixture: Fixture, parameters: PreviewParameters) =>
  Effect.flatMap(
    fixture.run({ method: "secret.set.preview", parameters }),
    (result) =>
      result.method === "secret.set.preview"
        ? Effect.succeed(result)
        : Effect.die("Expected a preview."),
  );

const previewOf = (fixture: Fixture, name = NAME) =>
  previewWith(fixture, { name });

type Preview = Effect.Success<ReturnType<typeof previewOf>>;

/** What a test sets in a confirmation: its command, the value, and any field it changes. */
type Confirming = Partial<
  Extract<SecretRequest, { method: "secret.set.confirm" }>["parameters"]
> & { readonly commandId: string; readonly secretValue: string };

/** The confirmation of `preview`, with fields a test may change. */
const confirmationOf = (
  preview: Preview,
  confirming: Confirming,
): SecretRequest => ({
  method: "secret.set.confirm",
  parameters: {
    expectedRevision: preview.expectedRevision,
    expiresAt: preview.expiresAt,
    inputDigest: preview.inputDigest,
    name: preview.name,
    ...confirming,
  },
});

/** A person previews a name and confirms that same preview. */
const setSecret = (
  fixture: Fixture,
  confirming: Confirming & { readonly name?: string },
) =>
  Effect.gen(function* () {
    const preview = yield* previewOf(fixture, confirming.name);
    return yield* fixture.run(confirmationOf(preview, confirming));
  });

/** Every row of every table, as the text a scan reads. */
const recordsOf = (database: DatabaseSync): string =>
  database
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )
    .all()
    .map((table) =>
      JSON.stringify(
        database.prepare(`SELECT * FROM "${String(table.name)}"`).all(),
        (_key, value: unknown) =>
          typeof value === "bigint" ? value.toString() : value,
      ),
    )
    .join("\n");

const receiptCount = (database: DatabaseSync, method: string): number =>
  Number(
    database
      .prepare(
        "SELECT count(*) AS total FROM command_receipts WHERE method = ?",
      )
      .get(method)?.total,
  );

const failure = <TValue>(effect: Effect.Effect<TValue, NodeRuntimeError>) =>
  Effect.map(Effect.flip(effect), ({ code, message }) => ({ code, message }));

/** True when the store holds a value under `name`. */
const holds = (store: SecretStoreService, name = NAME) =>
  Effect.map(Effect.exit(store.get(namedSecretRef(name))), Exit.isSuccess);

/**
 * A Node draws its receipt, event and Node IDs and its journal epoch at
 * random; two sets of different values differ there and nowhere else.
 */
const withoutGeneratedIds = (text: string): string =>
  text
    .replaceAll(/(receipt|node)_[\da-f]{32}/g, "$1_generated")
    .replaceAll(/event_[\dA-Z]{26}/g, "event_generated")
    .replaceAll(/"epoch":"[\da-f]{32}"/g, '"epoch":"generated"');

/** One set of `secretValue` on a fresh Node, with what it shows and records. */
const setWith = (secretValue: string) =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    const preview = yield* previewOf(fixture);
    const confirmed = yield* fixture.run(
      confirmationOf(preview, { commandId: "command_set", secretValue }),
    );
    return { confirmed, preview, records: recordsOf(fixture.database) };
  });

const sha256Hex = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

/**
 * The digests a Node could keep to check a value later: the value alone, and
 * the value inside each input a set binds, as plain text and as JSON.
 */
const hashesOfValue = (secretValue: string, preview: Preview): string[] =>
  [
    secretValue,
    ["secret.set", OPERATOR, NAME, "0", preview.expiresAt, secretValue],
    ["secret.set.confirm", NAME, preview.inputDigest, secretValue],
    {
      commandId: "command_set",
      expectedRevision: preview.expectedRevision,
      expiresAt: preview.expiresAt,
      inputDigest: preview.inputDigest,
      name: NAME,
      secretValue,
    },
  ].flatMap((input) => [
    sha256Hex(typeof input === "string" ? input : JSON.stringify(input)),
    sha256Hex(JSON.stringify(input)),
  ]);

describe("setting a secret", () => {
  it.effect(
    "previews a name, stores the value and records the name alone",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const preview = yield* previewOf(fixture);
        expect(preview).toMatchObject({
          actorId: OPERATOR,
          expectedRevision: "0",
          method: "secret.set.preview",
          name: NAME,
        });
        expect(
          Date.parse(preview.expiresAt) - Date.parse(preview.issuedAt),
        ).toBe(5 * 60 * 1000);
        const confirmed = yield* fixture.run(
          confirmationOf(preview, {
            commandId: "command_set",
            secretValue: FAKE_VALUE,
          }),
        );
        expect(confirmed).toMatchObject({
          commandId: "command_set",
          delivery: "new",
          inputDigest: preview.inputDigest,
          method: "secret.set.confirm",
          name: NAME,
          receipt: {
            actorId: OPERATOR,
            aggregateRevision: "1",
            method: "secret.set.confirm",
            target: { id: NAME, type: "secret" },
          },
        });
        expect(
          Redacted.value(yield* fixture.store.get(namedSecretRef(NAME))),
        ).toBe(FAKE_VALUE);
        expect(yield* fixture.records.revision(NAME)).toBe("1");
        const records = recordsOf(fixture.database);
        expect(records).toContain(NAME);
        expect(records).not.toContain(FAKE_VALUE);
      }),
  );

  it.effect(
    "keeps anything derived from the value out of the preview, the receipt, the event and the result",
    () =>
      Effect.gen(function* () {
        const first = yield* setWith(FAKE_VALUE);
        const second = yield* setWith(OTHER_VALUE);
        expect(second.preview).toEqual(first.preview);
        expect(withoutGeneratedIds(JSON.stringify(second.confirmed))).toBe(
          withoutGeneratedIds(JSON.stringify(first.confirmed)),
        );
        expect(withoutGeneratedIds(second.records)).toBe(
          withoutGeneratedIds(first.records),
        );
        const shown = JSON.stringify([first.preview, first.confirmed]);
        hashesOfValue(FAKE_VALUE, first.preview).forEach((digest) => {
          expect(shown).not.toContain(digest);
          expect(first.records).not.toContain(digest);
        });
      }),
  );

  it.effect("refuses a confirmation after its preview ran out", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      const preview = yield* previewOf(fixture);
      yield* TestClock.adjust("301 seconds");
      const refused = yield* failure(
        fixture.run(
          confirmationOf(preview, {
            commandId: "command_late",
            secretValue: FAKE_VALUE,
          }),
        ),
      );
      expect(refused.code).toBe("secret_preview_expired");
      expect(refused.message).not.toContain(FAKE_VALUE);
      expect(yield* holds(fixture.store)).toBe(false);
      expect(recordsOf(fixture.database)).not.toContain(FAKE_VALUE);
    }),
  );

  it.effect(
    "refuses a confirmation that is not the preview of this name, revision and expiry",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const preview = yield* previewOf(fixture);
        const farExpiry = new Date(
          Date.parse(preview.expiresAt) + 60 * 60 * 1000,
        ).toISOString();
        const changes = [
          { inputDigest: `sha256:${"0".repeat(64)}` },
          { name: "other_key" },
          { expectedRevision: "1" },
          {
            expiresAt: farExpiry,
            inputDigest: secretSetInputDigest({
              actorId: OPERATOR,
              expiresAt: farExpiry,
              name: NAME,
            }),
          },
        ];
        const refused = yield* Effect.forEach(changes, (change, index) =>
          failure(
            fixture.run(
              confirmationOf(preview, {
                commandId: `command_changed_${String(index)}`,
                secretValue: FAKE_VALUE,
                ...change,
              }),
            ),
          ),
        );
        expect(refused.map(({ code }) => code)).toEqual(
          changes.map(() => "secret_preview_changed"),
        );
        expect(refused.map(({ message }) => message).join("\n")).not.toContain(
          FAKE_VALUE,
        );
        expect(yield* holds(fixture.store)).toBe(false);
        expect(yield* holds(fixture.store, "other_key")).toBe(false);
        expect(receiptCount(fixture.database, "secret.set.confirm")).toBe(0);
      }),
  );

  it.effect(
    "refuses a value over the limit of the store before it keeps anything",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup({
          store: { ...makeMemorySecretStore(), maximumBytes: 8 },
        });
        const preview = yield* previewOf(fixture);
        const refused = yield* failure(
          fixture.run(
            confirmationOf(preview, {
              commandId: "command_big",
              secretValue: FAKE_VALUE,
            }),
          ),
        );
        expect(refused.code).toBe("configuration_invalid");
        expect(refused.message).toContain("8-byte limit");
        expect(refused.message).not.toContain(FAKE_VALUE);
        expect(yield* holds(fixture.store)).toBe(false);
        expect(receiptCount(fixture.database, "secret.set.confirm")).toBe(0);
      }),
  );

  it.effect(
    "refuses to preview on a Node whose store cannot hold a secret set by name, before any value is typed",
    () =>
      Effect.gen(function* () {
        const store = yield* makeGatewayFileSecretStore(
          join(mkdtempSync(join(tmpdir(), "maia-file-store-")), "accounts"),
        ).pipe(
          Effect.provide(Layer.merge(NodeFileSystem.layer, NodeCrypto.layer)),
        );
        const fixture = yield* setup({ store });

        const refused = yield* failure(
          fixture.run({
            method: "secret.set.preview",
            parameters: { name: NAME },
          }),
        );

        expect(refused.code).toBe("configuration_invalid");
        expect(refused.message).toContain("node.secret_store");
      }),
  );

  it.effect(
    "refuses a confirmation with no preview on a Node whose store cannot hold a secret set by name, before the store is asked",
    () =>
      Effect.gen(function* () {
        const store = yield* makeGatewayFileSecretStore(
          join(mkdtempSync(join(tmpdir(), "maia-file-store-")), "accounts"),
        ).pipe(
          Effect.provide(Layer.merge(NodeFileSystem.layer, NodeCrypto.layer)),
        );
        const fixture = yield* setup({ store });
        const expiresAt = new Date(
          (yield* Clock.currentTimeMillis) + 60 * 1000,
        ).toISOString();

        const refused = yield* failure(
          fixture.run({
            method: "secret.set.confirm",
            parameters: {
              commandId: "command_no_preview",
              expectedRevision: "0",
              expiresAt,
              inputDigest: secretSetInputDigest({
                actorId: OPERATOR,
                expiresAt,
                name: NAME,
              }),
              name: NAME,
              secretValue: FAKE_VALUE,
            },
          }),
        );

        expect(refused.code).toBe("configuration_invalid");
        expect(refused.message).toContain("node.secret_store");
        expect(refused.message).not.toContain(FAKE_VALUE);
        expect(receiptCount(fixture.database, "secret.set.confirm")).toBe(0);
      }),
  );

  it.effect(
    "refuses to preview or confirm on a Node without a secret store",
    () =>
      Effect.gen(function* () {
        const withStore = yield* setup();
        const preview = yield* previewOf(withStore);
        const fixture = yield* setup({ withoutStore: true });
        const refused = yield* Effect.forEach(
          [
            { method: "secret.set.preview", parameters: { name: NAME } },
            confirmationOf(preview, {
              commandId: "command_none",
              secretValue: FAKE_VALUE,
            }),
          ] satisfies SecretRequest[],
          (request) => failure(fixture.run(request)),
        );
        expect(refused.map(({ code }) => code)).toEqual([
          "command_not_implemented",
          "command_not_implemented",
        ]);
        expect(refused.map(({ message }) => message).join("\n")).not.toContain(
          FAKE_VALUE,
        );
      }),
  );

  it.effect(
    "refuses a name that already holds a value, and keeps that value",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const first = yield* previewOf(fixture);
        yield* fixture.run(
          confirmationOf(first, {
            commandId: "command_first",
            secretValue: FAKE_VALUE,
          }),
        );
        const refused = yield* Effect.forEach(
          [
            fixture.run({
              method: "secret.set.preview",
              parameters: { name: NAME },
            }),
            fixture.run(
              confirmationOf(first, {
                commandId: "command_second",
                secretValue: OTHER_VALUE,
              }),
            ),
          ],
          failure,
        );
        expect(refused.map(({ code }) => code)).toEqual([
          "secret_already_set",
          "secret_already_set",
        ]);
        expect(
          Redacted.value(yield* fixture.store.get(namedSecretRef(NAME))),
        ).toBe(FAKE_VALUE);
        expect(receiptCount(fixture.database, "secret.set.confirm")).toBe(1);
        expect(recordsOf(fixture.database)).not.toContain(OTHER_VALUE);
      }),
  );
});

describe("a retried confirmation", () => {
  it.effect(
    "replays its receipt whatever value the retry carries, so a retry tests no guess",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const preview = yield* previewOf(fixture);
        const first = yield* fixture.run(
          confirmationOf(preview, {
            commandId: "command_retry",
            secretValue: FAKE_VALUE,
          }),
        );
        const [right, wrong] = yield* Effect.forEach(
          [FAKE_VALUE, OTHER_VALUE],
          (secretValue) =>
            fixture.run(
              confirmationOf(preview, {
                commandId: "command_retry",
                secretValue,
              }),
            ),
        );
        expect(wrong).toEqual(right);
        expect(right).toMatchObject({
          delivery: "duplicate",
          receipt: {
            receiptId:
              first.method === "secret.set.confirm"
                ? first.receipt.receiptId
                : "",
          },
        });
        expect(JSON.stringify([right, wrong])).not.toContain(OTHER_VALUE);
        expect(JSON.stringify([right, wrong])).not.toContain(FAKE_VALUE);
        expect(
          Redacted.value(yield* fixture.store.get(namedSecretRef(NAME))),
        ).toBe(FAKE_VALUE);
        expect(receiptCount(fixture.database, "secret.set.confirm")).toBe(1);
      }),
  );

  it.effect(
    "takes the value a stopped attempt left in the store, and only that value",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        yield* fixture.store.put(
          namedSecretRef("left_key"),
          Redacted.make(FAKE_VALUE),
        );
        yield* fixture.store.put(
          namedSecretRef("held_key"),
          Redacted.make(FAKE_VALUE),
        );
        const completed = yield* setSecret(fixture, {
          commandId: "command_left",
          name: "left_key",
          secretValue: FAKE_VALUE,
        });
        expect(completed).toMatchObject({ delivery: "new", name: "left_key" });
        expect(yield* fixture.records.revision("left_key")).toBe("1");
        const refused = yield* failure(
          setSecret(fixture, {
            commandId: "command_held",
            name: "held_key",
            secretValue: OTHER_VALUE,
          }),
        );
        expect(refused.code).toBe("secret_already_set");
        expect(yield* fixture.records.revision("held_key")).toBe("0");
        expect(
          Redacted.value(yield* fixture.store.get(namedSecretRef("held_key"))),
        ).toBe(FAKE_VALUE);
        expect(recordsOf(fixture.database)).not.toContain(OTHER_VALUE);
      }),
  );
});

const request = (fixture: Fixture, commandId: string, name = NAME) =>
  fixture.records.request(ASKER, { commandId, name });

const ORIGIN = "https://api.example.com";

/** One whole `maia secret set --command-id`: a fresh preview under the command, then its confirmation. */
const setUnder = (
  fixture: Fixture,
  parameters: PreviewParameters & { readonly commandId: string },
) =>
  Effect.gen(function* () {
    const preview = yield* previewWith(fixture, parameters);
    const { header, origin, projectId, workspaceId } = preview;
    return yield* fixture.run(
      confirmationOf(preview, {
        commandId: parameters.commandId,
        secretValue: FAKE_VALUE,
        ...(origin === undefined ? {} : { header, origin }),
        ...(workspaceId === undefined ? {} : { projectId, workspaceId }),
      }),
    );
  });

describe("a retried set through a fresh preview (SECRET-SET-IDEMPOTENT)", () => {
  it.effect(
    "previews the set its command made and replays the first receipt",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const parameters = { commandId: "command_whole", name: NAME };
        const first = yield* setUnder(fixture, parameters);
        yield* TestClock.adjust("1 minute");
        const again = yield* previewWith(fixture, parameters);
        const retried = yield* fixture.run(
          confirmationOf(again, {
            commandId: "command_whole",
            secretValue: OTHER_VALUE,
          }),
        );
        expect(first).toMatchObject({ delivery: "new" });
        expect(retried).toMatchObject({
          delivery: "duplicate",
          receipt:
            first.method === "secret.set.confirm" ? first.receipt : undefined,
        });
        expect(
          Redacted.value(yield* fixture.store.get(namedSecretRef(NAME))),
        ).toBe(FAKE_VALUE);
        expect(receiptCount(fixture.database, "secret.set.confirm")).toBe(1);
        expect(recordsOf(fixture.database)).not.toContain(OTHER_VALUE);
      }),
  );

  it.effect(
    "replays a retry that names the same origin and refuses one that leaves it out",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const parameters = {
          commandId: "command_origin",
          name: NAME,
          origin: ORIGIN,
        };
        yield* setUnder(fixture, parameters);
        const named = yield* setUnder(fixture, parameters);
        const unnamed = yield* failure(
          previewWith(fixture, { commandId: "command_origin", name: NAME }),
        );
        expect(named).toMatchObject({ delivery: "duplicate", origin: ORIGIN });
        expect(unnamed.code).toBe("storage_conflict");
      }),
  );

  it.effect(
    "keeps the scope a Session's card gave, though the set settled the card",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        yield* request(fixture, "command_ask");
        const parameters = {
          commandId: "command_card_set",
          name: NAME,
          origin: ORIGIN,
        };
        const first = yield* setUnder(fixture, parameters);
        const retried = yield* setUnder(fixture, parameters);
        expect(first).toMatchObject({
          delivery: "new",
          projectId: "project_ports",
          workspaceId: "workspace_ports",
        });
        expect(retried).toEqual({ ...first, delivery: "duplicate" });
      }),
  );

  it.effect("replays before it checks the digest, and stores nothing new", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      const preview = yield* previewOf(fixture);
      const first = yield* fixture.run(
        confirmationOf(preview, {
          commandId: "command_digest",
          secretValue: FAKE_VALUE,
        }),
      );
      const replayed = yield* fixture.run(
        confirmationOf(preview, {
          commandId: "command_digest",
          inputDigest: `sha256:${"0".repeat(64)}`,
          secretValue: FAKE_VALUE,
        }),
      );
      // The SDK checks that a result echoes the digest its request carried.
      expect(replayed).toMatchObject({
        delivery: "duplicate",
        inputDigest: `sha256:${"0".repeat(64)}`,
        receipt:
          first.method === "secret.set.confirm" ? first.receipt : undefined,
      });
      expect(receiptCount(fixture.database, "secret.set.confirm")).toBe(1);
    }),
  );

  it.effect(
    "refuses a command ID that set another name, holds another operation or names another origin",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        yield* setUnder(fixture, {
          commandId: "command_first",
          name: NAME,
          origin: ORIGIN,
        });
        yield* request(fixture, "command_card", "other_key");
        const refused = yield* Effect.forEach(
          [
            { commandId: "command_first", name: "other_key" },
            { commandId: "command_card", name: "other_key" },
            {
              commandId: "command_first",
              name: NAME,
              origin: "https://other.example.com",
            },
            {
              commandId: "command_first",
              header: "x-other",
              name: NAME,
              origin: ORIGIN,
            },
            {
              commandId: "command_first",
              name: NAME,
              projectId: "project_ports",
              workspaceId: "workspace_ports",
            },
          ],
          (parameters) => failure(previewWith(fixture, parameters)),
        );
        expect(refused.map(({ code }) => code)).toEqual(
          Array.from({ length: 5 }, () => "storage_conflict"),
        );
        expect(
          yield* failure(
            fixture.records.setOfCommand({
              actorId: "actor_other",
              commandId: "command_first",
              name: NAME,
            }),
          ),
        ).toMatchObject({ code: "storage_conflict" });
        expect(
          yield* failure(previewWith(fixture, { name: NAME })),
        ).toMatchObject({ code: "secret_already_set" });
        expect(yield* fixture.records.revision("other_key")).toBe("0");
      }),
  );
});

const openCards = (database: DatabaseSync): number =>
  Number(
    database
      .prepare(
        "SELECT count(*) AS total FROM inbox_items WHERE kind = 'secret_request' AND state <> 'settled'",
      )
      .get()?.total,
  );

describe("a Session's request for a secret", () => {
  it.effect(
    "posts one card, replays a retry and refuses a command ID reused for another name",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const first = yield* request(fixture, "command_ask");
        expect(first).toMatchObject({
          delivery: "new",
          method: "secret.request",
          name: NAME,
          receipt: {
            actorId: ASKER.actorId,
            method: "secret.request",
            target: { id: first.itemId, type: "inbox_item" },
          },
        });
        const again = yield* request(fixture, "command_ask");
        expect(again).toMatchObject({
          delivery: "duplicate",
          itemId: first.itemId,
        });
        expect(openCards(fixture.database)).toBe(1);
        const reused = yield* failure(
          request(fixture, "command_ask", "other_key"),
        );
        expect(reused.code).toBe("storage_conflict");
      }),
  );

  it.effect(
    "holds a Session to 16 open requests and frees a place when a person sets one",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        yield* Effect.forEach(
          Array.from({ length: 16 }, (_, index) => index),
          (index) =>
            request(
              fixture,
              `command_ask_${String(index)}`,
              `key_${String(index)}`,
            ),
        );
        const refused = yield* failure(
          request(fixture, "command_ask_extra", "key_extra"),
        );
        expect(refused.code).toBe("secret_request_limit");
        expect(yield* request(fixture, "command_ask_0", "key_0")).toMatchObject(
          { delivery: "duplicate" },
        );
        yield* setSecret(fixture, {
          commandId: "command_set_0",
          name: "key_0",
          secretValue: FAKE_VALUE,
        });
        expect(openCards(fixture.database)).toBe(15);
        expect(
          yield* request(fixture, "command_ask_extra", "key_extra"),
        ).toMatchObject({ delivery: "new" });
        const held = yield* failure(
          request(fixture, "command_ask_again", "key_0"),
        );
        expect(held.code).toBe("secret_already_set");
      }),
  );

  it.effect("settles every open card for a name once a person sets it", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      yield* request(fixture, "command_ask_one");
      yield* request(fixture, "command_ask_two");
      yield* request(fixture, "command_ask_other", "other_key");
      expect(openCards(fixture.database)).toBe(3);
      yield* setSecret(fixture, {
        commandId: "command_set",
        secretValue: FAKE_VALUE,
      });
      expect(openCards(fixture.database)).toBe(1);
      expect(
        fixture.database
          .prepare(
            "SELECT secret_name AS name FROM inbox_items WHERE state = 'open'",
          )
          .all(),
      ).toEqual([{ name: "other_key" }]);
    }),
  );
});

const unauthorizedContexts = (
  operator: InvocationContextShowResult,
): readonly (readonly [string, InvocationContextShowResult])[] => [
  [
    "a client context that reports an attachment",
    { ...operator, attachmentUsed: true },
  ],
];

describe("who may set a secret", () => {
  it.effect(
    "refuses an Invocation credential and a context that reports an attachment",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const preview = yield* previewOf(fixture);
        const operator = yield* showAuthenticatedClientContext("fixture");
        const requests = [
          { method: "secret.set.preview", parameters: { name: NAME } },
          confirmationOf(preview, {
            commandId: "command_refused",
            secretValue: FAKE_VALUE,
          }),
        ] satisfies SecretRequest[];
        const callers = [
          ["an Invocation credential", operator, new Uint8Array(32).fill(7)],
          ...unauthorizedContexts(operator).map(
            ([label, context]) => [label, context, undefined] as const,
          ),
        ] as const;
        const outcomes = yield* Effect.forEach(
          callers,
          ([label, context, credential]) =>
            Effect.forEach(requests, (request) =>
              failure(
                executeSecretRequest(
                  {
                    client: Effect.succeed(context),
                    records: fixture.records,
                    store: fixture.store,
                  },
                  request,
                  credential,
                ),
              ).pipe(Effect.map(({ code }) => ({ code, label }))),
            ),
        );
        expect(outcomes.flat()).toEqual(
          callers.flatMap(([label]) =>
            requests.map(() => ({ code: "authentication_failed", label })),
          ),
        );
        expect(yield* holds(fixture.store)).toBe(false);
        expect(receiptCount(fixture.database, "secret.set.confirm")).toBe(0);
      }),
  );

  it.effect(
    "sends a person who asks for a secret to the Session credential",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const refused = yield* failure(
          fixture.run({
            method: "secret.request",
            parameters: { commandId: "command_person", name: NAME },
          }),
        );
        expect(refused.code).toBe("authentication_failed");
        expect(receiptCount(fixture.database, "secret.request")).toBe(0);
      }),
  );
});
