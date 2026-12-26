import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_INVOCATION_CREDENTIAL_HEADER,
  NODE_API_OPERATION_PATH,
  NODE_API_PRINCIPAL_HEADER,
  NODE_API_SESSION_CREDENTIAL_SCHEME,
} from "@maiaos/protocol";
import { redeemPairingToFileEffect } from "@maiaos/sdk/node/effect";
import {
  Effect,
  FileSystem,
  Layer,
  Logger,
  References,
  type Scope,
  Semaphore,
} from "effect";
import { describe, expect, it } from "vitest";

import { resolvePairedPersonContext } from "../../../invocation-context/index.js";
import { makePairingDatabaseOperations } from "../../../pairing/index.js";
import { makeSessionTestDatabase } from "../../../testing/database/index.js";
import { freePort } from "../../../testing/processes/index.js";
import { NodeApiServer } from "../index.js";
import { token } from "../testing/observation-socket.js";
import { input } from "../testing/server-fixture.js";

import { makePairingCredentialRequestExecutor } from "./pairing-executor.js";

// N3: a client pairs over the private-network listener with a one-time code,
// then acts with the credential that redemption returned. The listener binds
// 127.0.0.2, an address in the loopback range, on a port the test owns, which
// runs the same code path as a private address. The server is the real Node
// API server with the real pairing executor over an in-memory database; the
// operator's executor is the shared test double.

const ADDRESS = "127.0.0.2";
const OPERATOR = "actor_local_user";
const platform = Layer.mergeAll(NodeFileSystem.layer, NodeCrypto.layer);

const read = {
  method: "project.list",
  parameters: { afterCursor: "0", limit: 1 },
} as const;
const write = {
  method: "turn.cancel",
  parameters: {
    commandId: "command_01",
    expectedRevision: "1",
    turnId: "turn_01",
  },
} as const;
const showPairings = { method: "node.pairing.show", parameters: {} } as const;
const previewPairing = {
  method: "node.pairing.preview",
  parameters: {
    change: { kind: "create", role: "reader" },
    commandId: "command_pair_preview",
  },
} as const;
const previewSecret = {
  method: "secret.set.preview",
  parameters: { name: "deploy_key" },
} as const;
const confirmSecret = {
  method: "secret.set.confirm",
  parameters: {
    commandId: "command_secret",
    expectedRevision: "0",
    expiresAt: "2026-11-24T10:05:00.000Z",
    inputDigest: `sha256:${"a".repeat(64)}`,
    name: "deploy_key",
    secretValue: "fake-value-not-real",
  },
} as const;

/** A PEM-shaped fake key, assembled at run time so no key text sits in the source. */
const pemLabel = ["PRIVATE", "KEY"].join(" ");
const fakePem = `-----BEGIN ${pemLabel}-----\nZmFrZS1rZXktbm90LXJlYWw=\n-----END ${pemLabel}-----\n`;
/** SEC-05: the requests besides `secret.set.confirm` that carry a secret value in. */
const githubCreate = {
  method: "connection.github.create",
  parameters: {
    appId: 1,
    commandId: "command_github",
    installationId: 2,
    name: "github",
    privateKey: fakePem,
  },
} as const;
const triggerConfirm = {
  method: "routine.trigger.create.confirm",
  parameters: {
    commandId: "command_trigger",
    filters: [],
    inputDigest: `sha256:${"b".repeat(64)}`,
    proof: "p".repeat(43),
    ratePerMinute: 6,
    routineId: `routine_${"c".repeat(32)}`,
    signingSecret: "fake-signing-secret-not-real-0123456789",
  },
} as const;
const gatewayCreate = {
  method: "connection.gateway.create",
  parameters: {
    apiKey: "fake-gateway-key-not-real",
    baseUrl: "https://gateway.example",
    commandId: "command_gateway",
    name: "gateway",
  },
} as const;
const secretCarrying = [githubCreate, triggerConfirm, gatewayCreate] as const;
/** D-356: what a paired client may not add on loopback either, a gateway with its key or off the Node's loopback. */
const pairedGatewayRefused = [
  {
    method: "connection.gateway.create",
    parameters: {
      apiKey: "fake-gateway-key-not-real",
      baseUrl: "http://127.0.0.1:8080",
      commandId: "command_gateway_key",
      name: "gateway-key",
    },
  },
  {
    method: "connection.gateway.create",
    parameters: {
      apiKeyEnv: "MAIA_GATEWAY_API_KEY",
      baseUrl: "https://gateway.example",
      commandId: "command_gateway_remote",
      name: "gateway-remote",
    },
  },
] as const;
const privateChange = {
  kind: "add",
  spec: {
    allowPrivate: true,
    events: ["session.idle"],
    filters: [],
    secretEnv: "MAIA_WEBHOOK_SECRET_BUILDS",
    url: "http://127.0.0.1:8080/hook",
  },
} as const;
/** The two phases of a webhook that may reach the Node's own loopback and network; a paired client never adds one. */
const privateWebhook = [
  {
    method: "webhooks.change.preview",
    parameters: { change: privateChange, commandId: "command_hook" },
  },
  {
    method: "webhooks.change.confirm",
    parameters: {
      change: privateChange,
      commandId: "command_hook",
      inputDigest: `sha256:${"d".repeat(64)}`,
      proof: "q".repeat(43),
    },
  },
] as const;

type Payload =
  | (typeof pairedGatewayRefused)[number]
  | (typeof privateWebhook)[number]
  | (typeof secretCarrying)[number]
  | typeof confirmSecret
  | typeof previewPairing
  | typeof previewSecret
  | typeof read
  | typeof showPairings
  | typeof write;
/** The operation, then any extra headers to send beside the authorization. */
type SendRequest = readonly [
  payload: Payload,
  ...extra: (readonly [string, string])[],
];
type Sent = {
  readonly error?: { readonly code?: string; readonly message?: string };
  readonly ok: boolean;
  readonly status: number;
};

/** A 32-byte secret in canonical base64url, as the Node's own mint makes, but predictable. */
const makeMint = () => {
  let counter = 0;
  return {
    id: () => `pairing_${String((counter += 1))}`,
    secret: () => Buffer.alloc(32, (counter += 1)).toString("base64url"),
  };
};

const storedText = (database: ReturnType<typeof makeSessionTestDatabase>) =>
  database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((table) =>
      JSON.stringify(
        database.prepare(`SELECT * FROM "${String(table.name)}"`).all(),
      ),
    )
    .join("\n");

const logs: string[] = [];
const logger = Logger.make(({ fiber, message }) => {
  logs.push(
    JSON.stringify({
      annotations: fiber.getRef(References.CurrentLogAnnotations),
      message,
    }),
  );
});

const withNode = <TValue, TError>(
  use: (
    node: NodeFixture,
  ) => Effect.Effect<TValue, TError, FileSystem.FileSystem | Scope.Scope>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const database = makeSessionTestDatabase();
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          database.close();
        }),
      );
      const store = makePairingDatabaseOperations(
        database,
        yield* Semaphore.make(1),
        makeMint(),
      );
      const delegated: string[] = [];
      const base = input();
      const serverInput = {
        ...base,
        executePairingRequest: makePairingCredentialRequestExecutor({
          delegate: (request) => {
            delegated.push(request.payload.method);
            return Effect.logInfo("delegated").pipe(
              Effect.andThen(base.executeRequest(request, token)),
            );
          },
          person: resolvePairedPersonContext("Ada"),
          redeem: store.redeemPairing,
          resolve: store.resolvePairingSecret,
        }),
      };
      const service = yield* NodeApiServer;
      const port = yield* Effect.promise(() => freePort(ADDRESS));
      const loopback = yield* service.acquire(serverInput);
      const reach = yield* service.acquireReach(serverInput, {
        address: ADDRESS,
        port,
      });
      const bodies: string[] = [];
      const send = (
        origin: string,
        authorization: string,
        ...[payload, ...extra]: SendRequest
      ) =>
        Effect.gen(function* () {
          const response = yield* Effect.tryPromise((signal) =>
            fetch(`${origin}${NODE_API_OPERATION_PATH}`, {
              body: JSON.stringify({
                kind: "request",
                messageId: "request_pairing_01",
                payload,
                protocolVersion: MAIA_PROTOCOL_VERSION,
              }),
              headers: new Headers([
                ["authorization", authorization],
                ["content-type", "application/json"],
                ...extra.map(([name, value]): [string, string] => [
                  name,
                  value,
                ]),
              ]),
              method: "POST",
              signal,
            }),
          );
          const text = yield* Effect.tryPromise(() => response.text());
          bodies.push(text);
          const parsed = JSON.parse(text) as {
            readonly payload: {
              readonly error?: Sent["error"];
              readonly ok: boolean;
            };
          };
          return {
            ...(parsed.payload.error === undefined
              ? {}
              : { error: parsed.payload.error }),
            ok: parsed.payload.ok,
            status: response.status,
          } satisfies Sent;
        });
      /** A person on the Node asks for a code, as the CLI does over loopback. */
      const mintCode = (role: "operator" | "reader", commandId: string) =>
        Effect.gen(function* () {
          const shown = yield* store.previewPairing(OPERATOR, {
            change: { kind: "create", role },
            commandId,
          });
          const receipt = yield* store.confirmPairing(OPERATOR, shown);
          return { code: receipt.code ?? "", pairingId: receipt.pairingId };
        });
      const revoke = (pairingId: string, commandId: string) =>
        Effect.gen(function* () {
          const shown = yield* store.previewPairing(OPERATOR, {
            change: { kind: "revoke", pairingId },
            commandId,
          });
          yield* store.confirmPairing(OPERATOR, shown);
        });
      return yield* use({
        bodies,
        database,
        delegated,
        logs,
        loopback: loopback.origin,
        mintCode,
        reach: reach.origin,
        revoke,
        send,
      });
    }),
  ).pipe(
    Effect.provide(NodeApiServer.layer),
    Effect.provide(Logger.layer([logger])),
  );

type NodeFixture = {
  readonly bodies: string[];
  readonly database: ReturnType<typeof makeSessionTestDatabase>;
  readonly delegated: string[];
  readonly logs: string[];
  readonly loopback: string;
  readonly mintCode: (
    role: "operator" | "reader",
    commandId: string,
  ) => Effect.Effect<{ code: string; pairingId: string }, unknown>;
  readonly reach: string;
  readonly revoke: (
    pairingId: string,
    commandId: string,
  ) => Effect.Effect<void, unknown>;
  readonly send: (
    origin: string,
    authorization: string,
    ...request: SendRequest
  ) => Effect.Effect<Sent, unknown>;
};

const pairing = (secret: string) => `Maia-Pairing ${secret}`;

const redeemToFile = (
  node: NodeFixture,
  code: string,
  credentialPath: string,
) =>
  redeemPairingToFileEffect({
    clientId: "laptop",
    code,
    credentialPath,
    origin: node.reach,
  }).pipe(Effect.provide(platform));

const temporaryDirectory = Effect.gen(function* () {
  const files = yield* FileSystem.FileSystem;
  return yield* files.makeTempDirectoryScoped({
    directory: "/tmp",
    prefix: "m-n3-",
  });
});

const run = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, FileSystem.FileSystem>,
) => Effect.runPromise(Effect.provide(effect, NodeFileSystem.layer));

describe.skipIf(process.platform !== "linux")(
  "pairing over the private-network listener",
  () => {
    it("redeems a code once from another origin and keeps the credential in one owner-only file", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const files = yield* FileSystem.FileSystem;
            const directory = yield* temporaryDirectory;
            const { code, pairingId } = yield* node.mintCode(
              "reader",
              "command_pair_1",
            );
            const path = `${directory}/credential`;
            const saved = yield* redeemToFile(node, code, path);
            expect(saved).toMatchObject({
              clientId: "laptop",
              pairingId,
              replayed: false,
              role: "reader",
            });
            expect(saved).not.toHaveProperty("credential");
            const stat = yield* files.stat(path);
            expect(stat.mode & 0o777).toBe(0o600);
            const credential = (yield* files.readFileString(path)).trim();
            expect(credential).toHaveLength(43);
            expect(credential).not.toBe(code);

            // A second client with the same code gets a refusal and no file.
            const before = storedText(node.database);
            const second = yield* redeemToFile(
              node,
              code,
              `${directory}/second`,
            ).pipe(Effect.flip);
            expect(second.message).toContain(
              "The pairing code was used already.",
            );
            expect(yield* files.exists(`${directory}/second`)).toBe(false);
            expect(storedText(node.database)).toBe(before);

            // The credential, not the code, now runs the reader's operations.
            const used = yield* node.send(
              node.reach,
              pairing(credential),
              read,
            );
            expect(used).toMatchObject({ ok: true, status: 200 });
            expect(node.delegated).toEqual(["project.list"]);
          }),
        ),
      ));

    it("admits a credential to the operations of its role and nothing past them", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const files = yield* FileSystem.FileSystem;
            const directory = yield* temporaryDirectory;
            const { code } = yield* node.mintCode("reader", "command_pair_1");
            yield* redeemToFile(node, code, `${directory}/credential`);
            const credential = (yield* files.readFileString(
              `${directory}/credential`,
            )).trim();
            const writeDenied = yield* node.send(
              node.reach,
              pairing(credential),
              write,
            );
            expect(writeDenied).toMatchObject({
              error: { code: "role_denied" },
              status: 403,
            });
            // Access setup stays with a person: the reach listener never
            // serves it, and a loopback credential reads the pairing list
            // (WEB-R1a, #538) but has no role for a change.
            const setupOnReach = yield* node.send(
              node.reach,
              pairing(credential),
              showPairings,
            );
            expect(setupOnReach.error?.message).toContain(
              "is not served on the private-network listener",
            );
            const changeOnLoopback = yield* node.send(
              node.loopback,
              pairing(credential),
              previewPairing,
            );
            expect(changeOnLoopback.error?.code).toBe("role_denied");
            expect(node.delegated).toEqual([]);
            const listOnLoopback = yield* node.send(
              node.loopback,
              pairing(credential),
              showPairings,
            );
            expect(listOnLoopback.status).toBe(200);
            expect(node.delegated).toEqual(["node.pairing.show"]);
          }),
        ),
      ));

    it("refuses an operator credential a secret preview and a secret confirmation, which stay with a person on the Node", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const files = yield* FileSystem.FileSystem;
            const directory = yield* temporaryDirectory;
            const { code } = yield* node.mintCode("operator", "command_pair_1");
            yield* redeemToFile(node, code, `${directory}/credential`);
            const credential = (yield* files.readFileString(
              `${directory}/credential`,
            )).trim();
            const before = storedText(node.database);
            const sent = yield* Effect.forEach(
              [previewSecret, confirmSecret],
              (payload) =>
                node.send(node.loopback, pairing(credential), payload),
            );
            expect(sent).toMatchObject([
              { error: { code: "role_denied" }, status: 403 },
              { error: { code: "role_denied" }, status: 403 },
            ]);
            expect(sent[0]?.error?.message).toBe(
              "The operator role of this pairing credential does not allow secret.set.preview.",
            );
            expect(node.delegated).toEqual([]);
            expect(storedText(node.database)).toBe(before);
            expect(node.bodies.join("\n")).not.toContain("fake-value-not-real");
          }),
        ),
      ));

    it("refuses a revoked or an expired credential and an expired code before any mutation", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const files = yield* FileSystem.FileSystem;
            const directory = yield* temporaryDirectory;
            const credentialOf = (name: string) =>
              files
                .readFileString(`${directory}/${name}`)
                .pipe(Effect.map((text) => text.trim()));
            const revoked = yield* node.mintCode("reader", "command_pair_1");
            yield* redeemToFile(node, revoked.code, `${directory}/revoked`);
            const expired = yield* node.mintCode("reader", "command_pair_2");
            yield* redeemToFile(node, expired.code, `${directory}/expired`);
            const stale = yield* node.mintCode("reader", "command_pair_3");
            const credentials = {
              expired: yield* credentialOf("expired"),
              revoked: yield* credentialOf("revoked"),
            };
            expect(
              yield* node.send(node.reach, pairing(credentials.revoked), read),
            ).toMatchObject({ ok: true });
            yield* node.revoke(revoked.pairingId, "command_revoke_1");
            node.database
              .prepare(
                "UPDATE node_pairings SET credential_expires_at = ? WHERE pairing_id = ?",
              )
              .run("2026-01-01T00:00:00.000Z", expired.pairingId);
            node.database
              .prepare(
                "UPDATE node_pairings SET code_expires_at = ? WHERE pairing_id = ?",
              )
              .run("2026-01-01T00:00:00.000Z", stale.pairingId);

            const delegatedBefore = [...node.delegated];
            const before = storedText(node.database);
            const attempts = [
              [credentials.revoked, "The pairing credential was revoked."],
              [
                credentials.expired,
                "The pairing credential has expired. Pair this client again.",
              ],
              [stale.code, "The pairing code has expired. Ask for a new one."],
            ] as const;
            // A write fails authentication, not the role gate: the Node resolves the secret before the role and before any handler.
            const answers = yield* Effect.forEach(
              attempts.flatMap(([secret, message]) =>
                [read, write].map((payload) => ({ message, payload, secret })),
              ),
              ({ message, payload, secret }) =>
                node
                  .send(node.reach, pairing(secret), payload)
                  .pipe(Effect.map((answer) => ({ answer, message }))),
            );
            expect(answers).toHaveLength(attempts.length * 2);
            answers.forEach(({ answer, message }) => {
              expect(answer).toMatchObject({
                error: { code: "authentication_failed" },
                status: 401,
              });
              expect(answer.error?.message).toBe(message);
            });
            expect(node.delegated).toEqual(delegatedBefore);
            expect(storedText(node.database)).toBe(before);

            // An expired code redeems nothing either.
            const failure = yield* redeemToFile(
              node,
              stale.code,
              `${directory}/stale`,
            ).pipe(Effect.flip);
            expect(failure.message).toContain("expired");
            expect(storedText(node.database)).toBe(before);
          }),
        ),
      ));

    it("lets a code redeem and nothing else", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const { code } = yield* node.mintCode("operator", "command_pair_1");
            const denied = yield* node.send(node.reach, pairing(code), read);
            expect(denied).toMatchObject({
              error: { code: "role_denied" },
              status: 403,
            });
            expect(node.delegated).toEqual([]);
            const directory = yield* temporaryDirectory;
            const saved = yield* redeemToFile(
              node,
              code,
              `${directory}/credential`,
            );
            expect(saved.role).toBe("operator");
          }),
        ),
      ));

    it("refuses a pairing secret beside any other authority or in a bad shape", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const { code } = yield* node.mintCode("reader", "command_pair_1");
            const stacked = [
              [NODE_API_PRINCIPAL_HEADER, "coordinator"],
              [NODE_API_INVOCATION_CREDENTIAL_HEADER, "a".repeat(43)],
            ] as const;
            const before = storedText(node.database);
            const refusals = yield* Effect.forEach(
              [node.reach, node.loopback].flatMap((origin) => [
                ...stacked.map((header) =>
                  node.send(origin, pairing(code), read, header),
                ),
                node.send(origin, pairing("short"), read),
                node.send(origin, pairing(`${code.slice(0, -1)}B`), read),
                node.send(
                  origin,
                  `${NODE_API_SESSION_CREDENTIAL_SCHEME} ${code}`,
                  read,
                ),
              ]),
              (attempt) => attempt,
            );
            refusals.forEach((refusal) => {
              expect(refusal.status).toBe(401);
              expect(refusal.error?.code).toBe("authentication_failed");
            });
            expect(node.delegated).toEqual([]);
            expect(storedText(node.database)).toBe(before);
          }),
        ),
      ));

    it("serves a person's pairing changes on loopback and never across the private network", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const methods = [
              showPairings,
              {
                method: "node.pairing.preview",
                parameters: {
                  change: { kind: "create", role: "reader" },
                  commandId: "command_pair_1",
                },
              },
            ] as const;
            const across = yield* Effect.forEach(methods, (payload) =>
              node.send(node.reach, `Bearer ${token}`, payload as Payload),
            );
            across.forEach((answer) => {
              expect(answer.error?.code).toBe("role_denied");
              expect(answer.error?.message).toContain(
                "is not served on the private-network listener",
              );
            });
          }),
        ),
      ));

    it("keeps every request that carries a secret value off the private-network listener, for a paired credential and the operator's bearer", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const files = yield* FileSystem.FileSystem;
            const directory = yield* temporaryDirectory;
            const { code } = yield* node.mintCode("operator", "command_pair_1");
            yield* redeemToFile(node, code, `${directory}/credential`);
            const credential = (yield* files.readFileString(
              `${directory}/credential`,
            )).trim();
            const across = yield* Effect.forEach(
              [pairing(credential), `Bearer ${token}`],
              (authorization) =>
                Effect.forEach(secretCarrying, (payload) =>
                  node.send(node.reach, authorization, payload),
                ),
            );
            across.flat().forEach((answer) => {
              expect(answer).toMatchObject({
                error: { code: "role_denied" },
                status: 403,
              });
              expect(answer.error?.message).toContain(
                "is not served on the private-network listener",
              );
            });
            expect(node.delegated).toEqual([]);
            expect(node.bodies.join("\n")).not.toContain("not-real");
          }),
        ),
      ));

    it("refuses a paired credential on loopback a gateway that carries its key or sits off the Node's loopback, before any handler (D-356)", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const files = yield* FileSystem.FileSystem;
            const directory = yield* temporaryDirectory;
            const { code } = yield* node.mintCode("operator", "command_pair_1");
            yield* redeemToFile(node, code, `${directory}/credential`);
            const credential = (yield* files.readFileString(
              `${directory}/credential`,
            )).trim();
            const before = storedText(node.database);
            const sent = yield* Effect.forEach(
              pairedGatewayRefused,
              (payload) =>
                node.send(node.loopback, pairing(credential), payload),
            );
            expect(sent).toMatchObject([
              { error: { code: "role_denied" }, status: 403 },
              { error: { code: "role_denied" }, status: 403 },
            ]);
            expect(sent.map(({ error }) => error?.message)).toEqual([
              "A paired client never sends an API key. Name the environment variable that holds it, or run 'maia login gateway --api-key-stdin' on the Node's machine.",
              "A paired client adds a gateway at a loopback base URL on the Node's machine only. Add a remote gateway with 'maia login gateway' on the Node's machine.",
            ]);
            expect(node.delegated).toEqual([]);
            expect(storedText(node.database)).toBe(before);
            expect(node.bodies.join("\n")).not.toContain("not-real");
          }),
        ),
      ));

    it("refuses a paired operator both phases of a webhook that may reach the Node's loopback, on either listener, before any handler, and lets the operator's bearer on loopback add one", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const files = yield* FileSystem.FileSystem;
            const directory = yield* temporaryDirectory;
            const { code } = yield* node.mintCode("operator", "command_pair_1");
            yield* redeemToFile(node, code, `${directory}/credential`);
            const credential = (yield* files.readFileString(
              `${directory}/credential`,
            )).trim();
            const before = storedText(node.database);
            const sent = yield* Effect.forEach(
              [node.reach, node.loopback],
              (origin) =>
                Effect.forEach(privateWebhook, (payload) =>
                  node.send(origin, pairing(credential), payload),
                ),
            );
            expect(sent.flat()).toHaveLength(4);
            sent.flat().forEach((answer) => {
              expect(answer).toMatchObject({
                error: { code: "role_denied" },
                status: 403,
              });
              expect(answer.error?.message).toBe(
                "A paired client adds a webhook that reaches public addresses only. Add one that may reach the Node's loopback or private network on the Node's machine.",
              );
            });
            expect(node.delegated).toEqual([]);
            expect(storedText(node.database)).toBe(before);
            const owner = yield* Effect.forEach(privateWebhook, (payload) =>
              node.send(node.loopback, `Bearer ${token}`, payload),
            );
            expect(owner).toMatchObject([
              { ok: true, status: 200 },
              { ok: true, status: 200 },
            ]);
          }),
        ),
      ));

    it("keeps every code and credential out of logs, responses and storage except the one redemption", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const files = yield* FileSystem.FileSystem;
            const directory = yield* temporaryDirectory;
            const { code } = yield* node.mintCode("reader", "command_pair_1");
            yield* redeemToFile(node, code, `${directory}/credential`);
            const credential = (yield* files.readFileString(
              `${directory}/credential`,
            )).trim();
            yield* node.send(node.reach, pairing(credential), read);
            yield* node.send(node.reach, pairing(code), read);
            yield* node.send(node.reach, pairing("z".repeat(43)), read);
            const everything = [
              ...node.logs,
              ...node.bodies,
              storedText(node.database),
            ].join("\n");
            expect(everything).not.toContain(credential);
            expect(everything).not.toContain(code);
            // The delegated call carries who made it, by IDs alone.
            expect(node.logs.join("\n")).toContain("laptop");
          }),
        ),
      ));

    it("answers a pairing secret as an authentication failure where the Node composes no pairing executor", () =>
      Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const service = yield* NodeApiServer;
            const server = yield* service.acquire(input());
            const response = yield* Effect.tryPromise(() =>
              fetch(`${server.origin}${NODE_API_OPERATION_PATH}`, {
                body: JSON.stringify({
                  kind: "request",
                  messageId: "request_pairing_01",
                  payload: read,
                  protocolVersion: MAIA_PROTOCOL_VERSION,
                }),
                headers: new Headers([
                  ["authorization", pairing("A".repeat(43))],
                  ["content-type", "application/json"],
                ]),
                method: "POST",
              }),
            );
            expect(response.status).toBe(401);
          }),
        ).pipe(Effect.provide(NodeApiServer.layer)),
      ));
  },
);
