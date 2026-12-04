import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

type ProfileLocation = {
  readonly connectionDescriptorPath: string;
  readonly credentialPath: string;
  readonly runtimeDirectory: string;
};

type ProfileModule = {
  readonly resolveLocalNodeProfileLocation: (input: {
    readonly effectiveUserIdentity: string;
    readonly platform: NodeJS.Platform;
    readonly profile: string;
    readonly systemTemporaryDirectory: string;
    readonly xdgRuntimeDirectory: string;
  }) => ProfileLocation;
};

/**
 * A protocol module the SDK depends on. The CLI does not, and a copy of the
 * profile rules here could drift from the ones the CLI reads.
 */
const protocolModule = async <TModule>(specifier: string): Promise<TModule> => {
  const sdk = createRequire(import.meta.resolve("@maiaos/sdk"));
  return (await import(pathToFileURL(sdk.resolve(specifier)).href)) as TModule;
};

/** Where the `default` profile lives for runtime folders under `root`. */
const defaultProfileIn = async (root: string) => {
  const temporary = join(root, "tmp");
  const xdg = join(root, "xdg");
  await Promise.all(
    [temporary, xdg].map((path) => mkdir(path, { mode: 0o700 })),
  );
  const { resolveLocalNodeProfileLocation } =
    await protocolModule<ProfileModule>("@maiaos/protocol/node-profile");
  const location = resolveLocalNodeProfileLocation({
    effectiveUserIdentity: String(process.getuid?.() ?? userInfo().username),
    platform: process.platform,
    profile: "default",
    systemTemporaryDirectory: temporary,
    xdgRuntimeDirectory: xdg,
  });
  return { location, temporary, xdg };
};

/** The connection descriptor a ready Node writes, naming `origin`. */
const descriptorFor = async (credentialPath: string, origin: string) => {
  const protocol =
    await protocolModule<Readonly<Record<string, unknown>>>("@maiaos/protocol");
  return {
    credentialPath,
    descriptorVersion: protocol.NODE_API_CONNECTION_DESCRIPTOR_VERSION,
    endpoint: {
      observationPath: protocol.NODE_API_OBSERVATION_PATH,
      operationPath: protocol.NODE_API_OPERATION_PATH,
      origin,
      transport: "http-websocket",
    },
    instanceId: "ambient_node_instance",
    kind: "maia.node-api.connection",
    lifecycle: "ready",
    lifecycleOwner: "desktop",
    pid: process.pid,
    profile: "default",
    protocolVersion: protocol.MAIA_PROTOCOL_VERSION,
    schemaVersion: protocol.NODE_API_SCHEMA_VERSION,
    startedAt: "2026-08-09T00:00:00.000Z",
  };
};

/** Writes a ready Node's token and descriptor at `location`. */
const writeProfile = async (location: ProfileLocation, origin: string) => {
  await mkdir(location.runtimeDirectory, { mode: 0o700, recursive: true });
  await writeFile(
    location.credentialPath,
    `${randomBytes(32).toString("base64url")}\n`,
    { mode: 0o600 },
  );
  await writeFile(
    location.connectionDescriptorPath,
    `${JSON.stringify(await descriptorFor(location.credentialPath, origin))}\n`,
    { mode: 0o600 },
  );
};

/** A loopback server that counts each request and refuses it. */
const countingServer = async () => {
  const counter = { requests: 0 };
  const server: Server = createServer((_request, response) => {
    counter.requests += 1;
    response.writeHead(503).end();
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return { counter, origin: `http://127.0.0.1:${String(port)}`, server };
};

/** A `default` Node the inherited environment names, and the requests that reached it. */
export type AmbientNode = {
  readonly close: () => Promise<void>;
  /** The test runner's environment, its runtime folders pointing here. */
  readonly environment: NodeJS.ProcessEnv;
  readonly requests: () => number;
};

/** Variables that pick a Node or profile; the stand-in leaves the choice to its folders. */
const SELECTION = new Set([
  "MAIA_CLI_TEST_NODE_ORIGIN",
  "MAIA_CLI_TEST_RUNTIME_ROOT",
  "MAIA_NODE",
  "MAIA_PROFILE",
  "MAIA_TEST_MODE",
]);

/**
 * Stands in for the Node a developer runs beside the suite: its descriptor
 * and token sit where the `default` profile lives for an environment whose
 * `TMPDIR` and `XDG_RUNTIME_DIR` point into `root`.
 */
export const startAmbientNode = async (root: string): Promise<AmbientNode> => {
  await mkdir(root, { mode: 0o700 });
  const { location, temporary, xdg } = await defaultProfileIn(root);
  const { counter, origin, server } = await countingServer();
  await writeProfile(location, origin);
  const inherited = Object.entries(process.env).filter(
    ([name]) => !SELECTION.has(name),
  );
  return {
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
    environment: {
      ...Object.fromEntries(inherited),
      ["TMPDIR"]: temporary,
      ["XDG_RUNTIME_DIR"]: xdg,
    },
    requests: () => counter.requests,
  };
};
