import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  type LocalNodeProfileLocation,
  resolveCurrentLocalNodeProfileLocation,
} from "@maiaos/protocol/node-profile";
import * as Effect from "effect/Effect";

import { MaiaClientError } from "../../index.js";
import { connectNodeApi } from "../local-node/index.js";
import {
  closeServer,
  descriptor,
  listen,
  responseForBody,
} from "../testing/discovery-fixture.js";

import { discoveryFailureOf } from "./failure.js";
import { localNodeFolders } from "./location.js";

/** A running profile's Node: its runtime files and a loopback server that answers `node.status` as that profile. */
type ProfileNode = {
  readonly close: () => Promise<void>;
  readonly origin: string;
  readonly requests: () => number;
};

const startProfileNode = async (
  location: LocalNodeProfileLocation,
): Promise<ProfileNode> => {
  await mkdir(location.runtimeDirectory, { mode: 0o700, recursive: true });
  const token = randomBytes(32).toString("base64url");
  await writeFile(location.credentialPath, `${token}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  let requests = 0;
  const sockets = new Set<Socket>();
  const server = createServer((request, response) => {
    requests += 1;
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.once("end", () => {
      const answer = JSON.parse(responseForBody(body)) as {
        payload: { result: { profile: string } };
      };
      answer.payload.result.profile = location.profile;
      const encoded = JSON.stringify(answer);
      response.writeHead(200, [
        ["cache-control", "no-store"],
        ["content-length", String(Buffer.byteLength(encoded))],
        ["content-type", "application/json"],
      ]);
      response.end(encoded);
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  const origin = `http://127.0.0.1:${String(await listen(server))}`;
  await writeFile(
    location.connectionDescriptorPath,
    `${JSON.stringify({
      ...descriptor(location.credentialPath, origin),
      profile: location.profile,
    })}\n`,
    { flag: "wx", mode: 0o600 },
  );
  return {
    close: () => closeServer(server, sockets),
    origin,
    requests: () => requests,
  };
};

/**
 * Two profiles on one machine: `default` in the platform runtime folder
 * (`XDG_RUNTIME_DIR` on Linux, the temporary folder elsewhere) and `work`
 * under its own root, each with its own port.
 */
type Machine = {
  readonly defaultNode: ProfileNode;
  readonly platformRuntime: string;
  readonly scratch: string;
  readonly workNode: ProfileNode;
  readonly workRoot: string;
};

const withMachine = async (
  run: (machine: Machine) => Promise<void>,
): Promise<void> => {
  const scratch = await mkdtemp(join(tmpdir(), "maia-bare-discovery-"));
  const platformRuntime = join(scratch, "xdg-runtime");
  const workRoot = join(scratch, "work-root");
  await mkdir(platformRuntime, { mode: 0o700 });
  await mkdir(workRoot, { mode: 0o700 });
  const previous = process.env.XDG_RUNTIME_DIR;
  process.env.XDG_RUNTIME_DIR = platformRuntime;
  const nodes: ProfileNode[] = [];
  try {
    const defaultNode = await startProfileNode(
      resolveCurrentLocalNodeProfileLocation({ profile: "default" }),
    );
    nodes.push(defaultNode);
    const workNode = await startProfileNode(
      resolveCurrentLocalNodeProfileLocation({
        profile: "work",
        runtimeRootOverride: workRoot,
      }),
    );
    nodes.push(workNode);
    await run({ defaultNode, platformRuntime, scratch, workNode, workRoot });
  } finally {
    await Promise.all(nodes.map((node) => node.close()));
    if (previous === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = previous;
    await rm(scratch, { force: true, recursive: true });
  }
};

/** Writes `text` as a `config.toml` under the test's Maia home for `run`, then removes it. */
const withConfig = async (
  relativePath: string,
  text: string,
  run: () => Promise<void>,
): Promise<void> => {
  const home = process.env.MAIA_HOME;
  assert.ok(home !== undefined, "the test environment sets MAIA_HOME");
  const path = join(home, relativePath);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, text);
  try {
    await run();
  } finally {
    await rm(path, { force: true });
  }
};

const isNoNodeForProfile = (error: unknown): boolean =>
  error instanceof MaiaClientError &&
  error.message.includes("No Maia Node is running for this profile.");

void test(
  "bare discovery reaches the default profile's Node and no other",
  { skip: process.platform === "win32" },
  () =>
    withMachine(async ({ defaultNode, workNode }) => {
      const connection = await connectNodeApi();
      assert.equal(connection.descriptor.profile, "default");
      assert.equal(connection.descriptor.endpoint.origin, defaultNode.origin);
      assert.notEqual(defaultNode.origin, workNode.origin);
      assert.equal(defaultNode.requests(), 1);
      assert.equal(workNode.requests(), 0);
    }),
);

void test(
  "an explicit profile and root reach only that profile's Node",
  { skip: process.platform === "win32" },
  () =>
    withMachine(async ({ defaultNode, workNode, workRoot }) => {
      const connection = await connectNodeApi({
        profile: "work",
        runtimeRootOverride: workRoot,
      });
      assert.equal(connection.descriptor.profile, "work");
      assert.equal(connection.descriptor.endpoint.origin, workNode.origin);
      assert.equal(workNode.requests(), 1);
      assert.equal(defaultNode.requests(), 0);
    }),
);

void test(
  "an explicit root wins over the platform folder and an unread config.toml",
  { skip: process.platform === "win32" },
  () =>
    withMachine(async ({ defaultNode, scratch, workNode }) => {
      const otherRoot = join(scratch, "other-root");
      await mkdir(otherRoot, { mode: 0o700 });
      const otherNode = await startProfileNode(
        resolveCurrentLocalNodeProfileLocation({
          profile: "default",
          runtimeRootOverride: otherRoot,
        }),
      );
      try {
        await withConfig("config.toml", "[runtime\nroot = \n", async () => {
          const connection = await connectNodeApi({
            runtimeRootOverride: otherRoot,
          });
          assert.equal(connection.descriptor.endpoint.origin, otherNode.origin);
        });
        assert.equal(otherNode.requests(), 1);
        assert.equal(defaultNode.requests(), 0);
        assert.equal(workNode.requests(), 0);
      } finally {
        await otherNode.close();
      }
    }),
);

void test(
  "an explicit profile without its root never falls back to the default Node",
  { skip: process.platform === "win32" },
  () =>
    withMachine(async ({ defaultNode, workNode }) => {
      await assert.rejects(
        connectNodeApi({ profile: "work" }),
        isNoNodeForProfile,
      );
      assert.equal(defaultNode.requests(), 0);
      assert.equal(workNode.requests(), 0);
    }),
);

void test(
  "an invalid profile name fails as unresolved before config or any Node",
  { skip: process.platform === "win32" },
  () =>
    withMachine(async ({ defaultNode, workNode }) => {
      await assert.rejects(
        connectNodeApi({ profile: "Not A Profile" }),
        (error: unknown) => {
          assert.ok(error instanceof MaiaClientError);
          assert.deepEqual(discoveryFailureOf(error), {
            message: "The Maia local profile could not be resolved.",
            reason: "profile_invalid",
          });
          return true;
        },
      );
      assert.equal(
        await Effect.runPromise(localNodeFolders({ profile: "Not A Profile" })),
        undefined,
      );
      assert.equal(defaultNode.requests(), 0);
      assert.equal(workNode.requests(), 0);
    }),
);

void test(
  "a root under a file is marked as a folder no Node can create, and an absent root is not",
  { skip: process.platform === "win32" },
  () =>
    withMachine(async ({ scratch }) => {
      await writeFile(join(scratch, "blocker"), "");
      await assert.rejects(
        connectNodeApi({
          profile: "work",
          runtimeRootOverride: join(scratch, "blocker", "root"),
        }),
        (error: unknown) => {
          const failure = discoveryFailureOf(error);
          assert.equal(failure?.reason, "discovery_invalid");
          assert.equal(failure.folderUnusable, true);
          return true;
        },
      );
      await assert.rejects(
        connectNodeApi({
          profile: "work",
          runtimeRootOverride: join(scratch, "absent-root"),
        }),
        (error: unknown) => {
          assert.equal(discoveryFailureOf(error)?.folderUnusable, undefined);
          return true;
        },
      );
    }),
);

void test(
  "bare discovery follows runtime.root in the default profile's config.toml",
  { skip: process.platform === "win32" },
  () =>
    withMachine(async ({ defaultNode, scratch, workNode }) => {
      const configuredRoot = join(scratch, "configured-root");
      await mkdir(configuredRoot, { mode: 0o700 });
      const configuredNode = await startProfileNode(
        resolveCurrentLocalNodeProfileLocation({
          profile: "default",
          runtimeRootOverride: configuredRoot,
        }),
      );
      try {
        await withConfig(
          "config.toml",
          `[runtime]\nroot = ${JSON.stringify(configuredRoot)}\n`,
          async () => {
            const connection = await connectNodeApi();
            assert.equal(
              connection.descriptor.endpoint.origin,
              configuredNode.origin,
            );
            assert.equal(configuredNode.requests(), 1);
            assert.equal(defaultNode.requests(), 0);
            assert.equal(workNode.requests(), 0);
          },
        );
      } finally {
        await configuredNode.close();
      }
    }),
);

void test(
  "a malformed config.toml fails discovery before any Node is contacted",
  { skip: process.platform === "win32" },
  () =>
    withMachine(async ({ defaultNode, workNode }) =>
      withConfig("config.toml", "[runtime\nroot = \n", async () => {
        await assert.rejects(
          connectNodeApi(),
          (error: unknown) =>
            error instanceof MaiaClientError &&
            error.message.includes("config.toml could not be read"),
        );
        assert.equal(await Effect.runPromise(localNodeFolders({})), undefined);
        assert.equal(defaultNode.requests(), 0);
        assert.equal(workNode.requests(), 0);
      }),
    ),
);

void test(
  "a named profile's configured folder is the one its discovery reaches",
  { skip: process.platform === "win32" },
  () =>
    withMachine(async ({ defaultNode, workNode, workRoot }) =>
      withConfig(
        join("profiles", "work", "config.toml"),
        `[runtime]\nroot = ${JSON.stringify(workRoot)}\n`,
        async () => {
          const connection = await connectNodeApi({ profile: "work" });
          assert.equal(connection.descriptor.profile, "work");
          assert.equal(connection.descriptor.endpoint.origin, workNode.origin);
          const folders = await Effect.runPromise(
            localNodeFolders({ profile: "work" }),
          );
          const workLocation = resolveCurrentLocalNodeProfileLocation({
            profile: "work",
            runtimeRootOverride: workRoot,
          });
          assert.ok(folders !== undefined);
          assert.equal(folders.runtime, workLocation.runtimeDirectory);
          assert.equal(folders.state, workLocation.runtimeDirectory);
          assert.equal(workNode.requests(), 1);
          assert.equal(defaultNode.requests(), 0);
        },
      ),
    ),
);
