import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import test from "node:test";

import * as ByteSize from "effect/ByteSize";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import type * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";

import { MaiaClientError } from "../index.js";
import { statusResponse } from "../testing/node-status.js";

import { createNodeApiEffectClient } from "./http.js";
import {
  connectPairedNodeApiEffect,
  connectSessionNodeApiEffect,
  readSessionCredentialFileEffect,
  redeemPairingToFileEffect,
} from "./session.js";
import {
  closeServer,
  listen,
  startHttpFixture,
} from "./testing/discovery-fixture.js";

/** A deterministic SecureRandom service: every random byte is 171. */
const fixedCrypto = SecureRandom.make((size) => new Uint8Array(size).fill(171));

const run = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, SecureRandom.SecureRandom>,
) =>
  Effect.runPromise(
    Effect.provideService(
      Effect.flip(effect),
      SecureRandom.SecureRandom,
      fixedCrypto,
    ),
  );

void test("a Session connects with its own credential and no profile, descriptor or bearer", async () => {
  const http = await startHttpFixture("respond");
  const credential = randomBytes(32).toString("base64url");
  try {
    const connection = await Effect.runPromise(
      Effect.provideService(
        connectSessionNodeApiEffect({ credential, origin: http.origin }),
        SecureRandom.SecureRandom,
        fixedCrypto,
      ),
    );
    assert.equal(connection.status.method, "node.status");
    assert.deepEqual(http.requests, [
      { authorization: `Maia-Session ${credential}` },
    ]);
  } finally {
    await http.close();
  }
});

void test("a Session refuses an origin other than the exact loopback Node origin, a reach origin included", async () => {
  const credential = randomBytes(32).toString("base64url");
  const errors = await Promise.all(
    [
      "http://localhost:4100",
      "https://127.0.0.1:4100",
      "http://127.0.0.1:4100/api",
      // A reach origin (D-230) carries the operator's bearer alone.
      "http://127.0.0.2:4100",
      "http://10.0.0.5:8443",
      "",
    ].map((origin) => run(connectSessionNodeApiEffect({ credential, origin }))),
  );
  errors.forEach((error) => {
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "transport_failure");
  });
});

void test("a malformed Session credential never leaves the process", async () => {
  const http = await startHttpFixture("respond");
  try {
    const error = await run(
      connectSessionNodeApiEffect({
        credential: "not a credential",
        origin: http.origin,
      }),
    );
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "transport_failure");
    assert.deepEqual(http.requests, []);
  } finally {
    await http.close();
  }
});

void test("a Session credential never travels with an Invocation attachment", async () => {
  const http = await startHttpFixture("respond");
  try {
    const client = createNodeApiEffectClient({
      authorizationScheme: "session",
      credential: randomBytes(32).toString("base64url"),
      endpoint: {
        observationPath: "/api/v1/observations",
        operationPath: "/api/v1/operations",
        origin: http.origin,
        transport: "http-websocket",
      },
      invocationAuthentication: {
        credential: randomBytes(32).toString("base64url"),
        scheme: "maia.invocation-attachment/v1",
      },
    });
    const error = await Effect.runPromise(
      Effect.flip(client.status({ messageId: "request_session_attached" })),
    );
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "transport_failure");
    assert.deepEqual(http.requests, []);
  } finally {
    await http.close();
  }
});

const fixtureEndpoint = (origin: string) =>
  ({
    observationPath: "/api/v1/observations",
    operationPath: "/api/v1/operations",
    origin,
    transport: "http-websocket",
  }) as const;

void test("a coordinator marks its operator requests and never carries another authority", async () => {
  const http = await startHttpFixture("respond");
  try {
    const coordinator = createNodeApiEffectClient({
      credential: "a".repeat(43),
      endpoint: fixtureEndpoint(http.origin),
      principal: "coordinator",
    });
    await Effect.runPromise(
      coordinator.status({ messageId: "request_coordinator" }),
    );
    assert.deepEqual(http.requests, [
      { authorization: `Bearer ${"a".repeat(43)}`, principal: "coordinator" },
    ]);
    const session = createNodeApiEffectClient({
      authorizationScheme: "session",
      credential: randomBytes(32).toString("base64url"),
      endpoint: fixtureEndpoint(http.origin),
      principal: "coordinator",
    });
    const error = await Effect.runPromise(
      Effect.flip(session.status({ messageId: "request_session_marked" })),
    );
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "transport_failure");
    assert.equal(http.requests.length, 1);
  } finally {
    await http.close();
  }
});

void test("the transport sends a Session credential, a coordinator mark or an attachment to loopback alone, never to a reach origin", async () => {
  const reach = await startHttpFixture("respond", "127.0.0.2");
  const endpoint = {
    observationPath: "/api/v1/observations",
    operationPath: "/api/v1/operations",
    origin: reach.origin,
    transport: "http-websocket",
  } as const;
  const credential = randomBytes(32).toString("base64url");
  try {
    const clients = [
      createNodeApiEffectClient({
        authorizationScheme: "session",
        credential,
        endpoint,
      }),
      createNodeApiEffectClient({
        credential,
        endpoint,
        principal: "coordinator",
      }),
      createNodeApiEffectClient({
        credential,
        endpoint,
        invocationAuthentication: {
          credential: randomBytes(32).toString("base64url"),
          scheme: "maia.invocation-attachment/v1",
        },
      }),
    ];
    const errors = await Promise.all(
      clients.map((client) =>
        Effect.runPromise(
          Effect.flip(client.status({ messageId: "request_reach_refused" })),
        ),
      ),
    );
    errors.forEach((error) => {
      assert.ok(error instanceof MaiaClientError);
      assert.equal(error.code, "transport_failure");
    });
    assert.deepEqual(reach.requests, []);
    const bearer = createNodeApiEffectClient({ credential, endpoint });
    await Effect.runPromise(
      Effect.exit(bearer.status({ messageId: "request_reach_bearer" })),
    );
    assert.equal(reach.requests.length, 1);
  } finally {
    await reach.close();
  }
});

void test("a malformed paired credential fails as the caller's request and never leaves the process", async () => {
  const http = await startHttpFixture("respond");
  try {
    const error = await run(
      connectPairedNodeApiEffect({
        credential: "not a credential",
        origin: http.origin,
      }),
    );
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "invalid_request");
    assert.deepEqual(http.requests, []);
  } finally {
    await http.close();
  }
});

void test("a paired client sends its credential as Maia-Pairing, to loopback or a reach origin, and never an attachment", async () => {
  const reach = await startHttpFixture("respond", "127.0.0.2");
  const credential = randomBytes(32).toString("base64url");
  try {
    const connection = await Effect.runPromise(
      Effect.provideService(
        connectPairedNodeApiEffect({ credential, origin: reach.origin }),
        SecureRandom.SecureRandom,
        fixedCrypto,
      ),
    );
    assert.equal(connection.status.method, "node.status");
    assert.deepEqual(reach.requests, [
      { authorization: `Maia-Pairing ${credential}` },
    ]);
    const attached = createNodeApiEffectClient({
      authorizationScheme: "pairing",
      credential,
      endpoint: fixtureEndpoint(reach.origin),
      invocationAuthentication: {
        credential: randomBytes(32).toString("base64url"),
        scheme: "maia.invocation-attachment/v1",
      },
    });
    const error = await Effect.runPromise(
      Effect.flip(attached.status({ messageId: "request_pairing_attached" })),
    );
    assert.ok(error instanceof MaiaClientError);
    assert.equal(reach.requests.length, 1);
  } finally {
    await reach.close();
  }
});

const DIRECTORY_PATH = "/home/owner";
const CREDENTIAL_PATH = `${DIRECTORY_PATH}/maia.credential`;
const OWN_USER = process.getuid?.() ?? 0;

/** The directory of the credential path: it belongs to the user of this run, and no other user can write it. */
const DIRECTORY = {
  mode: 0o755,
  type: "Directory",
  uid: Option.some(OWN_USER),
} as FileSystem.File.Info;

/** One file of the in-memory file system: a path or a handle names it, and it keeps its inode. */
type MemoryNode = { content: string; readonly inode: number };

type MemoryFiles = {
  /** Each path with the content of the file it names. */
  readonly contents: () => readonly (readonly [string, string])[];
  readonly layer: Layer.Layer<FileSystem.FileSystem>;
  /** Makes the path a link to the file. */
  readonly link: (path: string, node: MemoryNode) => void;
  /** Puts a new file at the path, in place of whatever the path named. */
  readonly put: (path: string, content: string) => MemoryNode;
  /** The paths removed, in order. */
  readonly removed: string[];
  /** The inodes of the files a handle flushed to disk, in order. */
  readonly synced: number[];
};

const fileInfo = (node: MemoryNode) =>
  ({
    dev: 1n,
    ino: Option.some(BigInt(node.inode)),
    mode: 0o600,
    type: "File",
  }) as FileSystem.File.Info;

const refused = (tag: "AlreadyExists" | "NotFound", method: string) =>
  PlatformError.systemError({ _tag: tag, method, module: "FileSystem" });

/** A handle writes to the file it opened, whatever its path names by then. */
const handleOf = (node: MemoryNode, synced: number[]): FileSystem.File => ({
  [FileSystem.FileTypeId]: FileSystem.FileTypeId,
  read: () => Effect.succeed(0),
  readAlloc: () => Effect.succeed(Option.none()),
  seek: () => Effect.succeed(0n),
  stat: Effect.sync(() => fileInfo(node)),
  sync: Effect.sync(() => void synced.push(node.inode)),
  truncate: () => Effect.void,
  write: (buffer) => Effect.succeed(buffer.length),
  writeAll: (buffer) =>
    Effect.sync(() => {
      node.content += new TextDecoder().decode(buffer);
    }),
});

/**
 * An in-memory file system of one directory. A path names a file and a handle
 * keeps the file it opened, as on a real file system; a write by path reaches
 * whatever the path names. `afterCreate` runs when the exclusive create
 * returns, with the new file: the moment another process could swap the path.
 * The first file gets the inode `firstInode`, and each later file the next one.
 */
const memoryFiles = (
  directory = DIRECTORY,
  afterCreate?: (files: MemoryFiles, reserved: MemoryNode) => void,
  firstInode = 1,
): MemoryFiles => {
  const paths = new Map<string, { link: boolean; node: MemoryNode }>();
  const removed: string[] = [];
  const synced: number[] = [];
  let nextInode = firstInode;
  const put = (path: string, content: string) => {
    const node = { content, inode: nextInode };
    nextInode += 1;
    paths.set(path, { link: false, node });
    return node;
  };
  const create = (path: string, method: string) =>
    Effect.suspend(() => {
      if (paths.has(path)) return Effect.fail(refused("AlreadyExists", method));
      const node = put(path, "");
      afterCreate?.(files, node);
      return Effect.succeed(node);
    });
  const stat = (path: string) => {
    const entry = paths.get(path);
    if (entry !== undefined) return Effect.succeed(fileInfo(entry.node));
    return path === DIRECTORY_PATH
      ? Effect.succeed(directory)
      : Effect.fail(refused("NotFound", "stat"));
  };
  const files: MemoryFiles = {
    contents: () =>
      [...paths].map(([path, { node }]) => [path, node.content] as const),
    layer: FileSystem.layerNoop({
      open: (path, options) =>
        options?.flag === "wx"
          ? Effect.map(create(path, "open"), (node) => handleOf(node, synced))
          : Effect.fail(refused("NotFound", "open")),
      readLink: (path) =>
        paths.get(path)?.link === true
          ? Effect.succeed(path)
          : Effect.fail(refused("NotFound", "readLink")),
      remove: (path) =>
        Effect.sync(() => {
          removed.push(path);
          paths.delete(path);
        }),
      stat,
      writeFileString: (path, data, options) =>
        options?.flag === "wx"
          ? Effect.asVoid(create(path, "writeFileString"))
          : Effect.sync(() => {
              const entry = paths.get(path);
              if (entry === undefined) put(path, data);
              else entry.node.content = data;
            }),
    }),
    link: (path, node) => void paths.set(path, { link: true, node }),
    put,
    removed,
    synced,
  };
  return files;
};

const redeem = (files: MemoryFiles, origin: string, code = "c".repeat(43)) =>
  redeemPairingToFileEffect({
    clientId: "laptop",
    code,
    credentialPath: CREDENTIAL_PATH,
    origin,
  }).pipe(
    Effect.provide(files.layer),
    Effect.provideService(SecureRandom.SecureRandom, fixedCrypto),
  );

const redeemInto = (files: MemoryFiles, origin: string, code?: string) =>
  Effect.runPromise(Effect.flip(redeem(files, origin, code)));

const CREDENTIAL = "s".repeat(43);

/** A Node that answers each request with a first redemption, which carries the credential. */
const startRedeemingNode = async () => {
  const sockets = new Set<Socket>();
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.once("end", () => {
      const { messageId } = JSON.parse(body) as { readonly messageId: string };
      const result = {
        clientId: "laptop",
        credential: CREDENTIAL,
        expiresAt: "2026-09-09T00:00:00.000Z",
        method: "node.pairing.redeem",
        pairingId: "pairing_1",
        receiptId: "receipt_1",
        replayed: false,
        role: "reader",
      };
      response.writeHead(200, [
        ["cache-control", "no-store"],
        ["content-type", "application/json"],
      ]);
      response.end(
        JSON.stringify({
          ...statusResponse(messageId),
          payload: { ok: true, result },
        }),
      );
    });
  });
  server.on("connection", (socket) => sockets.add(socket));
  const port = await listen(server);
  return {
    close: () => closeServer(server, sockets),
    origin: `http://127.0.0.1:${String(port)}`,
  };
};

void test("a redemption writes the credential into the file it reserved and reports none", async () => {
  const node = await startRedeemingNode();
  const files = memoryFiles();
  try {
    const saved = await Effect.runPromise(redeem(files, node.origin));
    assert.equal("credential" in saved, false);
    assert.equal(saved.pairingId, "pairing_1");
    assert.deepEqual(files.contents(), [[CREDENTIAL_PATH, `${CREDENTIAL}\n`]]);
    assert.deepEqual(files.removed, []);
    assert.deepEqual(files.synced, [1]);
  } finally {
    await node.close();
  }
});

void test("an inode of 0 proves no file: the run fails and removes nothing (SEC-12)", async () => {
  const node = await startRedeemingNode();
  const http = await startHttpFixture("respond");
  const answered = memoryFiles(DIRECTORY, undefined, 0);
  const unanswered = memoryFiles(DIRECTORY, undefined, 0);
  try {
    const errors = [
      await redeemInto(answered, node.origin),
      await redeemInto(unanswered, http.origin),
    ];
    errors.forEach((error) => {
      assert.ok(error instanceof MaiaClientError);
      assert.equal(error.code, "outcome_unknown");
    });
    assert.deepEqual([answered.removed, unanswered.removed], [[], []]);
  } finally {
    await node.close();
    await http.close();
  }
});

void test("a file put at the path after the create gets no credential, and the run fails (SEC-12)", async () => {
  const node = await startRedeemingNode();
  const files = memoryFiles(
    DIRECTORY,
    (swapped) => void swapped.put(CREDENTIAL_PATH, "theirs"),
  );
  try {
    const error = await Effect.runPromise(
      Effect.match(redeem(files, node.origin), {
        onFailure: (failure) => failure,
        onSuccess: () => "saved" as const,
      }),
    );
    assert.deepEqual(files.contents(), [[CREDENTIAL_PATH, "theirs"]]);
    assert.deepEqual(files.removed, []);
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "outcome_unknown");
    assert.equal(error.message.includes(CREDENTIAL), false);
  } finally {
    await node.close();
  }
});

void test("a failed pairing leaves whatever replaced the file it reserved (SEC-12)", async () => {
  const http = await startHttpFixture("respond");
  try {
    const replaced = memoryFiles(
      DIRECTORY,
      (files) => void files.put(CREDENTIAL_PATH, "theirs"),
    );
    const linked = memoryFiles(DIRECTORY, (files, reserved) => {
      files.link(CREDENTIAL_PATH, reserved);
    });
    const errors = [
      await redeemInto(replaced, http.origin),
      await redeemInto(linked, http.origin),
    ];
    errors.forEach((error) => {
      assert.ok(error instanceof MaiaClientError);
      assert.equal(error.code, "outcome_unknown");
    });
    assert.deepEqual(replaced.contents(), [[CREDENTIAL_PATH, "theirs"]]);
    assert.deepEqual(linked.contents(), [[CREDENTIAL_PATH, ""]]);
    assert.deepEqual([replaced.removed, linked.removed], [[], []]);
  } finally {
    await http.close();
  }
});

void test("an interrupted redemption removes the file it reserved (SEC-12)", async () => {
  const http = await startHttpFixture("hold");
  const files = memoryFiles();
  try {
    const fiber = Effect.runFork(redeem(files, http.origin));
    await http.requestsReady;
    assert.deepEqual(files.contents(), [[CREDENTIAL_PATH, ""]]);
    await Effect.runPromise(Fiber.interrupt(fiber));
    assert.deepEqual(files.contents(), []);
    assert.deepEqual(files.removed, [CREDENTIAL_PATH]);
  } finally {
    await http.close();
  }
});

void test("a redemption that fails removes the file it reserved, no other, and names no code", async () => {
  const http = await startHttpFixture("respond");
  const files = memoryFiles();
  files.put("/home/owner/other.credential", "kept");
  try {
    const error = await redeemInto(files, http.origin);
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "outcome_unknown");
    assert.equal(error.message.includes("c".repeat(43)), false);
    assert.deepEqual(files.contents(), [
      ["/home/owner/other.credential", "kept"],
    ]);
    assert.deepEqual(files.removed, [CREDENTIAL_PATH]);
    assert.deepEqual(http.requests, [
      { authorization: `Maia-Pairing ${"c".repeat(43)}` },
    ]);
  } finally {
    await http.close();
  }
});

/** A file system that already holds a file at the credential path. */
const filesHoldingThePath = (directory = DIRECTORY) => {
  const files = memoryFiles(directory);
  files.put(CREDENTIAL_PATH, "kept");
  return files;
};

void test("a failed pairing leaves a file it did not create (SEC-12)", async () => {
  const http = await startHttpFixture("respond");
  try {
    const malformed = filesHoldingThePath();
    const taken = filesHoldingThePath();
    const shared = filesHoldingThePath({ ...DIRECTORY, mode: 0o777 });
    const errors = [
      await redeemInto(malformed, http.origin, "not a code"),
      await redeemInto(taken, http.origin),
      await redeemInto(shared, http.origin),
    ];
    errors.forEach((error) => {
      assert.ok(error instanceof MaiaClientError);
      assert.equal(error.code, "invalid_request");
    });
    [malformed, taken, shared].forEach((files) => {
      assert.deepEqual(files.contents(), [[CREDENTIAL_PATH, "kept"]]);
      assert.deepEqual(files.removed, []);
    });
    assert.deepEqual(http.requests, []);
  } finally {
    await http.close();
  }
});

void test("a malformed code creates no file and sends no request", async () => {
  const http = await startHttpFixture("respond");
  try {
    const files = memoryFiles();
    const error = await redeemInto(files, http.origin, "not a code");
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "invalid_request");
    assert.equal(error.message, "The pairing code is not valid.");
    assert.deepEqual(files.contents(), []);
    assert.deepEqual(http.requests, []);
  } finally {
    await http.close();
  }
});

void test("a path that cannot hold the credential never sends the code", async () => {
  const http = await startHttpFixture("respond");
  try {
    const shared = memoryFiles({ ...DIRECTORY, mode: 0o777 });
    const foreign = memoryFiles({
      ...DIRECTORY,
      uid: Option.some(OWN_USER + 1),
    });
    const taken = memoryFiles();
    taken.put("/home/owner/maia.credential", "x");
    const errors = await Promise.all([
      redeemInto(shared, http.origin),
      redeemInto(foreign, http.origin),
      redeemInto(taken, http.origin),
      redeemInto(memoryFiles(), "http://localhost:1"),
    ]);
    errors.forEach((error) => {
      assert.ok(error instanceof MaiaClientError);
      assert.equal(error.code, "invalid_request");
    });
    assert.deepEqual(http.requests, []);
    assert.deepEqual([shared.contents(), foreign.contents()], [[], []]);
    assert.deepEqual(taken.contents(), [["/home/owner/maia.credential", "x"]]);
  } finally {
    await http.close();
  }
});

/** One Session credential file as `stat` reports it: its text, mode, owner and whether the path is a link. */
type HeldFile = {
  content: string;
  link?: boolean;
  mode?: number;
  uid?: number;
};

const SESSION_FILE = "/state/session-credentials/session_01/credential";

const readHeld = (held: HeldFile) =>
  Effect.runPromise(
    Effect.result(readSessionCredentialFileEffect(SESSION_FILE)).pipe(
      Effect.provide(
        FileSystem.layerNoop({
          readFileString: () => Effect.sync(() => held.content),
          readLink: (path) =>
            held.link === true
              ? Effect.succeed(path)
              : Effect.fail(refused("NotFound", "readLink")),
          stat: () =>
            Effect.sync(
              () =>
                ({
                  mode: held.mode ?? 0o600,
                  size: ByteSize.bytes(Buffer.byteLength(held.content)),
                  type: "File",
                  uid: Option.some(held.uid ?? process.getuid?.() ?? 0),
                }) as FileSystem.File.Info,
            ),
        }),
      ),
    ),
  );

void test("reads the Session credential file on every call and refuses one another user could read, a link, another owner's or an oversized one (G1)", async () => {
  const held: HeldFile = { content: `${"a".repeat(43)}\n` };
  const first = await readHeld(held);
  held.content = `${"b".repeat(43)}\n`;
  const rotated = await readHeld(held);
  assert.deepEqual(
    [first, rotated].map((result) =>
      result._tag === "Success" ? result.success : "refused",
    ),
    ["a".repeat(43), "b".repeat(43)],
  );
  const refusals = await Promise.all(
    [
      { ...held, mode: 0o644 },
      { ...held, mode: 0o620 },
      { ...held, link: true },
      { ...held, uid: (process.getuid?.() ?? 0) + 1 },
      { content: "c".repeat(129) },
    ].map(readHeld),
  );
  refusals.forEach((result) => {
    assert.equal(result._tag, "Failure");
    if (result._tag !== "Failure") return;
    assert.ok(result.failure instanceof MaiaClientError);
    assert.equal(result.failure.code, "invalid_request");
    assert.ok(!result.failure.message.includes(SESSION_FILE));
  });
});
