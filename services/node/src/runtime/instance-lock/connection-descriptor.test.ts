import {
  lstat,
  mkdtemp,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_CONNECTION_DESCRIPTOR_VERSION,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
  type NodeApiConnectionDescriptor,
  nodeApiConnectionDescriptorSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { afterEach, expect, it } from "vitest";

import { LocalConnectionDescriptor } from "./connection-descriptor.js";

const roots = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...roots].map((root) => rm(root, { force: true, recursive: true })),
  );
  roots.clear();
});

const makeRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "maia-descriptor-test-"));
  roots.add(root);
  return root;
};

const makeDescriptor = (root: string): NodeApiConnectionDescriptor =>
  nodeApiConnectionDescriptorSchema.parse({
    credentialPath: join(root, "auth.token"),
    descriptorVersion: NODE_API_CONNECTION_DESCRIPTOR_VERSION,
    endpoint: {
      observationPath: NODE_API_OBSERVATION_PATH,
      operationPath: NODE_API_OPERATION_PATH,
      origin: "http://127.0.0.1:43123",
      transport: "http-websocket",
    },
    instanceId: "instance_descriptor_test",
    kind: "maia.node-api.connection",
    lifecycle: "ready",
    lifecycleOwner: "desktop",
    pid: process.pid,
    profile: "default",
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
    startedAt: new Date().toISOString(),
  });

const acquireDescriptor = (
  path: string,
  root: string,
  descriptor = makeDescriptor(root),
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* LocalConnectionDescriptor;
      return yield* service.acquire({ descriptor, path });
    }).pipe(Effect.provide(LocalConnectionDescriptor.layer)),
  );

it("publishes a private descriptor and removes its exact generation", async () => {
  const root = await makeRoot();
  const path = join(root, "connection.json");
  const descriptor = makeDescriptor(root);
  const resource = await acquireDescriptor(path, root, descriptor);

  const metadata = await lstat(path);
  expect(metadata.isFile()).toBe(true);
  expect(metadata.nlink).toBe(1);
  if (process.platform !== "win32") expect(metadata.mode & 0o077).toBe(0);
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual(descriptor);

  await Effect.runPromise(resource.release);
  await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
});

it("rejects the retired local IPC descriptor shape", async () => {
  const root = await makeRoot();
  const path = join(root, "connection.json");
  const retiredDescriptor = {
    controlEndpoint: {
      address: join(root, "control.sock"),
      transport: "unix",
    },
    credentialPath: join(root, "auth.token"),
    descriptorVersion: 2,
    endpoint: {
      address: join(root, "node.sock"),
      transport: "unix",
    },
    instanceId: "instance_retired_descriptor_test",
    kind: "maia.node.connection",
    lifecycle: "ready",
    lifecycleOwner: "desktop",
    pid: process.pid,
    profile: "default",
    protocolVersion: MAIA_PROTOCOL_VERSION,
    startedAt: new Date().toISOString(),
  } as unknown as NodeApiConnectionDescriptor;

  await expect(
    acquireDescriptor(path, root, retiredDescriptor),
  ).rejects.toMatchObject({ code: "internal_error" });
  await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
});

it.runIf(process.platform !== "win32")(
  "rejects a stale symbolic-link descriptor without changing its target",
  async () => {
    const root = await makeRoot();
    const path = join(root, "connection.json");
    const target = join(root, "target.json");
    await writeFile(target, "target\n", { flag: "wx", mode: 0o600 });
    await symlink(target, path);

    await expect(acquireDescriptor(path, root)).rejects.toMatchObject({
      code: "path_invalid",
    });
    await expect(readFile(target, "utf8")).resolves.toBe("target\n");
  },
);

it("does not remove a replacement descriptor during release", async () => {
  const root = await makeRoot();
  const path = join(root, "connection.json");
  const resource = await acquireDescriptor(path, root);
  await unlink(path);
  await writeFile(path, "replacement\n", { flag: "wx", mode: 0o600 });

  await Effect.runPromise(resource.release);

  await expect(readFile(path, "utf8")).resolves.toBe("replacement\n");
});
