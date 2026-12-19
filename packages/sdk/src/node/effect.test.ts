import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import * as ConfigProvider from "effect/ConfigProvider";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";

import { MaiaClientError } from "../index.js";

import {
  connectNodeApiEffect,
  localNodeFolders,
  readFileNoFollow,
} from "./effect.js";
import {
  cleanup,
  createDiscoveryFixture,
  SOCKET_CLOSE_PROOF_MS,
  withDeadline,
} from "./testing/discovery-fixture.js";

/** A deterministic SecureRandom service: every random byte is 171. */
const fixedCrypto = SecureRandom.make((size) => new Uint8Array(size).fill(171));

const provideCrypto = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, SecureRandom.SecureRandom>,
) => Effect.provideService(effect, SecureRandom.SecureRandom, fixedCrypto);

void test("connects through the Effect entry and reads status with its Effect client", async () => {
  const fixture = await createDiscoveryFixture("respond");
  try {
    const exit = await Effect.runPromiseExit(
      provideCrypto(
        Effect.gen(function* () {
          const connection = yield* connectNodeApiEffect({
            runtimeRootOverride: fixture.root,
          });
          const status = yield* connection.client.status({
            hostHealth: true,
            messageId: "request_effect_status",
          });
          return { connection, status };
        }),
      ),
    );
    assert.ok(Exit.isSuccess(exit));
    assert.equal(exit.value.connection.status.method, "node.status");
    assert.equal(exit.value.connection.status.hostHealth, undefined);
    assert.equal(exit.value.status.instanceId, "fixture_node_api_instance");
    assert.deepEqual(exit.value.status.hostHealth?.pressure, {
      level: "busy",
      resources: ["memory"],
    });
    assert.equal(exit.value.status.hostHealth?.diskFreeGib, undefined);
    assert.equal(
      exit.value.connection.descriptor.endpoint.origin,
      fixture.http.origin,
    );
    assert.deepEqual(fixture.http.requests, [
      { authorization: `Bearer ${fixture.token}` },
      { authorization: `Bearer ${fixture.token}` },
    ]);
  } finally {
    await cleanup(fixture);
  }
});

void test("reads legacy status when an older Node refuses detailed host health", async () => {
  const fixture = await createDiscoveryFixture("legacy-status");
  try {
    const status = await Effect.runPromise(
      provideCrypto(
        Effect.gen(function* () {
          const connection = yield* connectNodeApiEffect({
            runtimeRootOverride: fixture.root,
          });
          return yield* connection.client.status({
            hostHealth: true,
            messageId: "request_effect_legacy_status",
          });
        }),
      ),
    );
    assert.equal(status.instanceId, "fixture_node_api_instance");
    assert.equal(status.hostHealth, undefined);
    assert.equal(fixture.http.requests.length, 3);
  } finally {
    await cleanup(fixture);
  }
});

void test("fails typed with an unknown outcome after the status request is dispatched", async () => {
  const fixture = await createDiscoveryFixture("drop");
  try {
    const error = await Effect.runPromise(
      provideCrypto(
        Effect.flip(
          connectNodeApiEffect({ runtimeRootOverride: fixture.root }),
        ),
      ),
    );
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "outcome_unknown");
  } finally {
    await cleanup(fixture);
  }
});

void test("reports a connection-limit refusal as saturated, with the cause", async () => {
  const fixture = await createDiscoveryFixture("saturated");
  try {
    const error = await Effect.runPromise(
      provideCrypto(
        Effect.flip(
          connectNodeApiEffect({ runtimeRootOverride: fixture.root }),
        ),
      ),
    );
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "saturated");
    // The wrapper's own cause is the client error that carried the refusal.
    const inner = (error.cause as { cause?: unknown }).cause;
    assert.ok(inner instanceof MaiaClientError);
    assert.equal(inner.remoteError?.code, "saturated");
  } finally {
    await cleanup(fixture);
  }
});

void test("interrupting discovery aborts and closes its HTTP request", async () => {
  const fixture = await createDiscoveryFixture("hold");
  const fiber = Effect.runFork(
    provideCrypto(connectNodeApiEffect({ runtimeRootOverride: fixture.root })),
  );
  try {
    await withDeadline(fixture.http.requestsReady, SOCKET_CLOSE_PROOF_MS);
    await Effect.runPromise(Fiber.interrupt(fiber));
    const exit = await Effect.runPromise(Fiber.await(fiber));
    assert.ok(Exit.hasInterrupts(exit));
    assert.equal(
      await withDeadline(fixture.http.closed, SOCKET_CLOSE_PROOF_MS),
      true,
    );
  } finally {
    await cleanup(fixture);
  }
});

const MAX_READ_BYTES = 8;

/** The text at a path, or `failed:` and the step that stopped the read; `held` is what the decoder received. */
const readNoFollow = async (path: string) => {
  const held: Buffer[] = [];
  const result = await Effect.runPromise(
    readFileNoFollow({
      decode: (bytes) =>
        Effect.sync(() => {
          held.push(bytes);
          return bytes.toString("utf8");
        }),
      fail: (step) => step,
      maxBytes: MAX_READ_BYTES,
      path,
    }).pipe(
      Effect.match({
        onFailure: (step) => `failed:${step}`,
        onSuccess: (text) => text,
      }),
    ),
  );
  return { held, result };
};

const withFolder = async (
  run: (folder: string) => Promise<void>,
): Promise<void> => {
  const folder = await mkdtemp(join(tmpdir(), "maia-no-follow-read-"));
  try {
    await run(folder);
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
};

void test("the no-follow read returns a regular file within its bound and zeroes the bytes after decoding", async () => {
  await withFolder(async (folder) => {
    await writeFile(join(folder, "file"), "inside");
    assert.deepEqual(await readNoFollow(join(folder, "file")), {
      held: [Buffer.alloc("inside".length)],
      result: "inside",
    });
  });
});

void test("the no-follow read never follows a symbolic link at its path", async () => {
  await withFolder(async (folder) => {
    await writeFile(join(folder, "target"), "outside");
    await symlink(join(folder, "target"), join(folder, "link"));
    const { held, result } = await readNoFollow(join(folder, "link"));
    assert.match(result, /^failed:(?:open|unsafe)$/u);
    assert.deepEqual(held, []);
  });
});

void test("the no-follow read refuses a folder, a file over its bound and a missing path", async () => {
  await withFolder(async (folder) => {
    await writeFile(join(folder, "large"), "x".repeat(MAX_READ_BYTES + 1));
    const reads = await Promise.all(
      [folder, join(folder, "large"), join(folder, "missing")].map(
        readNoFollow,
      ),
    );
    assert.deepEqual(
      reads.map(({ result }) => result),
      ["failed:unsafe", "failed:unsafe", "failed:open"],
    );
  });
});

void test("names the Node's runtime and state folders, both under runtime.root when it is set", async () => {
  await withFolder(async (folder) => {
    const rooted = await Effect.runPromise(
      localNodeFolders({ runtimeRootOverride: folder }),
    );
    assert.ok(rooted !== undefined);
    assert.equal(rooted.state, rooted.runtime);
    assert.ok(rooted.runtime.startsWith(folder));
    const platform = await Effect.runPromise(
      localNodeFolders({}).pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnvRecord({
              ["MAIA_HOME"]: folder,
              ["XDG_STATE_HOME"]: folder,
            }),
          ),
        ),
      ),
    );
    assert.ok(platform !== undefined);
    assert.notEqual(platform.state, platform.runtime);
    if (process.platform === "linux")
      assert.ok(platform.state.startsWith(join(folder, "maia", "state")));
  });
});
