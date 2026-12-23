import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import test from "node:test";

import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import type * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { MaiaClientError } from "../../index.js";
import { statusResponse } from "../../testing/node-status.js";
import {
  closeServer,
  listen,
  startHttpFixture,
} from "../testing/discovery-fixture.js";

import { redeemPairingToFileEffect } from "./redeem.js";
import { fixedCrypto, refused } from "./testing/session-fixture.js";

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
