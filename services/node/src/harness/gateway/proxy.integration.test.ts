import { spawnSync } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { describe, expect, it } from "@effect/vitest";
import type { Connection } from "@maiaos/protocol";
import {
  Effect,
  Exit,
  Layer,
  Option,
  Redacted,
  Schedule,
  Scope,
  Stream,
} from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as ChildProcess from "effect/process/ChildProcess";
import {
  ChildProcessSpawner,
  make as makeSpawner,
} from "effect/process/ChildProcessSpawner";

import { makeGatewayFileSecretStore } from "../../connection/index.js";
import { isTransientRuntimeFailure } from "../../runtime/errors/index.js";
import {
  BUBBLEWRAP_PATH,
  BUBBLEWRAP_SANDBOX_FLAGS,
} from "../../runtime/process/resource/contract/index.js";
import { gatewayKeyRef } from "../../secret-store/index.js";
import {
  type FakeGateway,
  startFakeGateway,
} from "../../testing/network/index.js";

import {
  GATEWAY_PROXY_RESTARTS,
  type GatewayProxyEndpoint,
  type GatewayProxySupervisorOptions,
  makeGatewayProxySupervisor,
  nodeGatewayProxy,
} from "./proxy.js";

const BIN = new URL("../../../dist/bin/maia-model-proxy.mjs", import.meta.url)
  .pathname;
/** Credential-shaped values built from plainly fake parts. */
const KEY = ["fake", "gateway", "key", "0123456789"].join("-");
const CONNECTION = "connection_proxy";
const SESSION = "session_proxy";
const VARIABLE = "MAIA_GATEWAY_API_KEY_TEST";

const nodeSpawner = NodeChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
);
const platform = Layer.mergeAll(
  FetchHttpClient.layer,
  NodeCrypto.layer,
  NodeFileSystem.layer,
  nodeSpawner,
);

const gatewayConnection = (
  baseUrl: string,
  keyEnvironment?: string,
): Connection => ({
  configRoot: { kind: "maia-managed", path: "/nonexistent" },
  connectionId: CONNECTION,
  createdAt: "2026-12-12T00:00:00.000Z",
  executor: "gateway",
  gateway: {
    baseUrl,
    ...(keyEnvironment === undefined ? {} : { keyEnv: keyEnvironment }),
  },
  limitedUntil: JSON.parse("null") as null,
  maxConcurrentSessions: 1,
  name: "proxy-test",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-12-12T00:00:00.000Z",
});

/** A fresh folder, removed with the test's scope. */
const temporary = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "maia-gateway-proxy-"))),
  (root) => Effect.promise(() => rm(root, { force: true, recursive: true })),
);

/** The repository's loopback test gateway, closed with the test's scope. */
const loopbackGateway = Effect.acquireRelease(
  Effect.promise(() => startFakeGateway()),
  (gateway) => Effect.promise(() => gateway.close()),
);

/** A profile whose accounts folder holds the Connection's key file. */
const profileWithKey = Effect.gen(function* () {
  const root = yield* temporary;
  const accounts = join(root, "accounts");
  yield* Effect.promise(() =>
    mkdir(join(accounts, CONNECTION), { mode: 0o700, recursive: true }),
  );
  const files = yield* makeGatewayFileSecretStore(accounts);
  yield* files.put(gatewayKeyRef(CONNECTION), Redacted.make(KEY));
  return { accounts, root, state: join(root, "state") };
});

type Spawned = {
  readonly command: ChildProcess.StandardCommand;
  readonly pid: number;
};

/** The Node's spawner, recording each command and process it starts. */
const recordingSpawner = Effect.gen(function* () {
  const real = yield* ChildProcessSpawner;
  const spawned: Spawned[] = [];
  const spawner = makeSpawner((command) =>
    real.spawn(command).pipe(
      Effect.tap((handle) =>
        Effect.sync(() => {
          if (ChildProcess.isStandardCommand(command))
            spawned.push({ command, pid: Number(handle.pid) });
        }),
      ),
    ),
  );
  return { spawned, spawner };
});

/** Starts one Session's supervised proxy with the recording spawner. */
const startProxy = (
  options: GatewayProxySupervisorOptions,
  connection: Connection,
) =>
  Effect.gen(function* () {
    const { spawned, spawner } = yield* recordingSpawner;
    const supervisor = yield* makeGatewayProxySupervisor(options).pipe(
      Effect.provideService(ChildProcessSpawner, spawner),
    );
    const endpoint = yield* supervisor({
      access: {
        baseUrl: connection.gateway?.baseUrl ?? "",
        key: Redacted.make(KEY),
      },
      connection,
      sessionId: SESSION,
    });
    return { endpoint, spawned };
  });

/** One request through the proxy with `token` as its bearer; answers the status. */
const send = (endpoint: GatewayProxyEndpoint, token: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.post(`${endpoint.baseUrl}/v1/messages`).pipe(
        HttpClientRequest.bearerToken(token),
      ),
    );
    return response.status;
  }).pipe(Effect.scoped);

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Polls until `check` holds, for at most ten seconds. */
const eventually = <TRequirements>(
  check: Effect.Effect<boolean, unknown, TRequirements>,
) =>
  check.pipe(
    Effect.filterOrFail((held) => held),
    Effect.retry(Schedule.spaced("50 millis")),
    Effect.timeout("10 seconds"),
  );

const seen = (gateway: FakeGateway) =>
  gateway.requests.map(
    ({ authorization, path }) => `${path} ${authorization ?? ""}`,
  );

const proxyOptions = (
  profile: { readonly accounts: string; readonly state: string },
  entry = BIN,
): GatewayProxySupervisorOptions => ({
  accountsDirectory: profile.accounts,
  entry,
  node: process.execPath,
  stateDirectory: profile.state,
});

describe("a gateway Session's supervised model proxy", () => {
  it.live(
    "serves the Session on loopback with its own token, the key read from the profile and never passed to the proxy",
    () =>
      Effect.gen(function* () {
        const profile = yield* profileWithKey;
        const gateway = yield* loopbackGateway;
        const { endpoint, spawned } = yield* startProxy(
          proxyOptions(profile),
          gatewayConnection(gateway.baseUrl),
        );
        const token = Redacted.value(endpoint.token);

        expect(endpoint.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
        expect(token).not.toBe(KEY);
        expect(yield* send(endpoint, token)).toBe(200);
        expect(yield* send(endpoint, KEY)).toBe(401);
        expect(seen(gateway)).toEqual([`/v1/messages Bearer ${KEY}`]);

        expect(spawned).toHaveLength(1);
        const { args, options } = spawned[0]?.command ?? {
          args: [],
          options: {},
        };
        expect(args).toEqual([
          BIN,
          "--host",
          "127.0.0.1",
          "--port",
          "0",
          "--upstream",
          gateway.baseUrl,
          "--connection",
          CONNECTION,
          "--accounts-directory",
          profile.accounts,
          "--state-directory",
          profile.state,
          "--allow-loopback-upstream",
        ]);
        expect(options.env).toEqual({});
        expect(options.extendEnv).toBe(false);
        expect(options.stderr).toBe("ignore");
        expect(JSON.stringify(args)).not.toContain(token);
        expect(yield* Effect.promise(() => readdir(profile.root))).toEqual([
          "accounts",
        ]);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  );

  it.live(
    "hands an environment-referenced key to the proxy in that one variable alone",
    () =>
      Effect.gen(function* () {
        const profile = yield* profileWithKey;
        const gateway = yield* loopbackGateway;
        const { endpoint, spawned } = yield* startProxy(
          proxyOptions(profile),
          gatewayConnection(gateway.baseUrl, VARIABLE),
        );

        expect(yield* send(endpoint, Redacted.value(endpoint.token))).toBe(200);
        expect(seen(gateway)).toEqual([`/v1/messages Bearer ${KEY}`]);
        const { args, options } = spawned[0]?.command ?? {
          args: [],
          options: {},
        };
        expect(Object.keys(options.env ?? {})).toEqual([VARIABLE]);
        expect(args).toContain("--key-env");
        expect(args).not.toContain("--accounts-directory");
        expect(JSON.stringify(args)).not.toContain(KEY);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  );

  it.live(
    "stops the proxy when the Session's scope closes",
    () =>
      Effect.gen(function* () {
        const profile = yield* profileWithKey;
        const gateway = yield* loopbackGateway;
        const session = yield* Scope.make();
        const { endpoint, spawned } = yield* startProxy(
          proxyOptions(profile),
          gatewayConnection(gateway.baseUrl),
        ).pipe(Scope.provide(session));
        const pid = spawned[0]?.pid ?? 0;
        expect(alive(pid)).toBe(true);

        yield* Scope.close(session, Exit.void);

        yield* eventually(Effect.sync(() => !alive(pid)));
        const after = yield* Effect.exit(
          send(endpoint, Redacted.value(endpoint.token)),
        );
        expect(Exit.isFailure(after)).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  );

  it.live(
    "brings a crashed proxy back on the same port with the same token",
    () =>
      Effect.gen(function* () {
        const profile = yield* profileWithKey;
        const gateway = yield* loopbackGateway;
        const { endpoint, spawned } = yield* startProxy(
          proxyOptions(profile),
          gatewayConnection(gateway.baseUrl),
        );
        const token = Redacted.value(endpoint.token);
        const first = spawned[0]?.pid ?? 0;

        process.kill(first, "SIGKILL");
        yield* eventually(
          send(endpoint, token).pipe(
            Effect.map((status) => status === 200),
            Effect.orElseSucceed(() => false),
          ),
        );

        expect(spawned).toHaveLength(2);
        expect(spawned[1]?.pid).not.toBe(first);
        const port = new URL(endpoint.baseUrl).port;
        expect(spawned[1]?.command.args.slice(3, 5)).toEqual(["--port", port]);
        expect(
          Option.isNone(
            yield* Effect.timeoutOption(endpoint.lost, "10 millis"),
          ),
        ).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  );

  it.live(
    "reports the proxy lost once it cannot come back on its port",
    () =>
      Effect.gen(function* () {
        const profile = yield* profileWithKey;
        /* Serves once on a fresh port, then exits; on a fixed port it fails before its ready line. */
        const once = join(profile.root, "serve-once.mjs");
        yield* Effect.promise(() =>
          writeFile(
            once,
            [
              'import { createServer } from "node:net";',
              'const port = process.argv[process.argv.indexOf("--port") + 1];',
              'if (port !== "0") process.exit(1);',
              "const server = createServer();",
              'server.listen(0, "127.0.0.1", () => {',
              "  process.stdout.write(`${JSON.stringify({ port: server.address().port })}\\n`);",
              "  setTimeout(() => process.exit(0), 100);",
              "});",
            ].join("\n"),
          ),
        );
        const { endpoint, spawned } = yield* startProxy(
          proxyOptions(profile, once),
          gatewayConnection("https://gateway.example.com"),
        );

        const loss = yield* Effect.flip(endpoint.lost).pipe(
          Effect.timeout("20 seconds"),
        );

        expect(loss).toMatchObject({
          code: "transport_failed",
          message: expect.stringContaining("could not restart on its port"),
          processExit: true,
        });
        expect(isTransientRuntimeFailure(loss)).toBe(true);
        expect(spawned).toHaveLength(1 + GATEWAY_PROXY_RESTARTS);
        const port = new URL(endpoint.baseUrl).port;
        expect(
          spawned.slice(1).map(({ command }) => command.args.slice(3, 5)),
        ).toEqual(
          Array.from({ length: GATEWAY_PROXY_RESTARTS }, () => [
            "--port",
            port,
          ]),
        );
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  );

  it.live(
    "fails the launch when the proxy does not start",
    () =>
      Effect.gen(function* () {
        const profile = yield* profileWithKey;
        const failed = yield* Effect.flip(
          startProxy(
            proxyOptions(profile, join(profile.root, "missing.mjs")),
            gatewayConnection("https://gateway.example.com"),
          ),
        );

        expect(failed).toMatchObject({
          code: "transport_failed",
          message: expect.stringContaining("did not start"),
        });
        expect(failed.message).not.toContain(KEY);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  );

  it.live(
    "fails the launch when the proxy names a port that is not a TCP port",
    () =>
      Effect.gen(function* () {
        const profile = yield* profileWithKey;
        const stub = join(profile.root, "bad-port.mjs");
        yield* Effect.promise(() =>
          writeFile(
            stub,
            "process.stdout.write('{\"port\":70000}\\n'); setTimeout(() => {}, 5000);",
          ),
        );
        const failed = yield* Effect.flip(
          startProxy(
            proxyOptions(profile, stub),
            gatewayConnection("https://gateway.example.com"),
          ),
        );

        expect(failed).toMatchObject({ code: "transport_failed" });
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  );
});

/** The built proxy, copied as `name` into a fresh private folder. */
const ownCopy = (name = "maia-model-proxy.mjs") =>
  Effect.gen(function* () {
    const folder = yield* temporary;
    const copy = join(folder, name);
    yield* Effect.promise(() => copyFile(BIN, copy));
    yield* Effect.promise(() => chmod(copy, 0o644));
    return { copy, folder };
  });

const requestFor = (connection: Connection) => ({
  access: {
    baseUrl: connection.gateway?.baseUrl ?? "",
    key: Redacted.make(KEY),
  },
  connection,
  sessionId: SESSION,
});

describe("the Node's own model proxy file", () => {
  it.live(
    "runs a proxy file only its owner can change, reached through its owner's link",
    () =>
      Effect.gen(function* () {
        const profile = yield* profileWithKey;
        const gateway = yield* loopbackGateway;
        const { folder } = yield* ownCopy();
        yield* Effect.promise(() => symlink(folder, join(folder, "via")));
        const endpoint = yield* nodeGatewayProxy(
          profile.state,
          profile.accounts,
          join(folder, "via", "maia-model-proxy.mjs"),
        )(requestFor(gatewayConnection(gateway.baseUrl)));

        expect(yield* send(endpoint, Redacted.value(endpoint.token))).toBe(200);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  );

  it.live(
    "refuses a link, a file others can write, a file in a folder others can write and a path through a link there, starting nothing",
    () =>
      Effect.gen(function* () {
        const profile = yield* profileWithKey;
        const { copy, folder } = yield* ownCopy();
        const link = join(folder, "linked.mjs");
        yield* Effect.promise(() => symlink(copy, link));
        const writable = yield* ownCopy();
        yield* Effect.promise(() => chmod(writable.copy, 0o666));
        const shared = yield* ownCopy();
        yield* Effect.promise(() => chmod(shared.folder, 0o777));
        const reached = yield* ownCopy();
        const open = yield* temporary;
        yield* Effect.promise(() => chmod(open, 0o777));
        yield* Effect.promise(() => symlink(reached.folder, join(open, "via")));
        const request = requestFor(
          gatewayConnection("https://gateway.example.com"),
        );

        const entries = [
          link,
          writable.copy,
          shared.copy,
          join(open, "via", "maia-model-proxy.mjs"),
        ];
        const refusals = yield* Effect.forEach(entries, (entry) =>
          Effect.flip(
            nodeGatewayProxy(profile.state, profile.accounts, entry)(request),
          ),
        );
        expect(refusals.map(({ code }) => code)).toEqual(
          entries.map(() => "configuration_invalid"),
        );
        expect(
          refusals.filter(
            ({ message }, index) => !message.includes(entries[index] ?? "?"),
          ),
        ).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  );
});

/** Runs `node -e` inside bubblewrap with the extra flags and answers what it printed. */
const inBubblewrap = (
  flags: readonly string[],
  script: string,
  environment: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const handle = yield* ChildProcess.make(
      BUBBLEWRAP_PATH,
      [
        ...BUBBLEWRAP_SANDBOX_FLAGS,
        ...flags,
        "--",
        process.execPath,
        "-e",
        script,
      ],
      { env: environment, extendEnv: false, stderr: "pipe", stdout: "pipe" },
    );
    const [code, output] = yield* Effect.all(
      [
        handle.exitCode,
        handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
      ],
      { concurrency: "unbounded" },
    );
    return { code: Number(code), output: output.trim() };
  }).pipe(Effect.scoped);

const REACH = [
  "fetch(process.env.PROXY_URL + '/v1/messages', {",
  "  method: 'POST',",
  "  headers: { authorization: 'Bearer ' + process.env.PROXY_TOKEN },",
  "}).then((response) => console.log(String(response.status)),",
  "  () => console.log('unreachable'));",
].join("\n");

/** Whether this host runs bubblewrap with user namespaces; a host without them skips the sandbox case. */
const bubblewrapUsable =
  process.platform === "linux" &&
  spawnSync(BUBBLEWRAP_PATH, [
    "--ro-bind",
    "/",
    "/",
    "--unshare-user",
    "--unshare-pid",
    "/usr/bin/true",
  ]).status === 0;

describe("a gateway Session's proxy from inside Linux bubblewrap", () => {
  it.live.skipIf(!bubblewrapUsable)(
    "is reached over loopback from a sandbox that shares the network, and not from one without it",
    () =>
      Effect.gen(function* () {
        const profile = yield* profileWithKey;
        const gateway = yield* loopbackGateway;
        const { endpoint } = yield* startProxy(
          proxyOptions(profile),
          gatewayConnection(gateway.baseUrl),
        );
        const environment = {
          ["PROXY_TOKEN"]: Redacted.value(endpoint.token),
          ["PROXY_URL"]: endpoint.baseUrl,
        };

        const shared = yield* inBubblewrap([], REACH, environment);
        const isolated = yield* inBubblewrap(
          ["--unshare-net"],
          REACH,
          environment,
        );

        expect(shared.output).toBe("200");
        expect(isolated.output).toBe("unreachable");
        expect(seen(gateway)).toEqual([`/v1/messages Bearer ${KEY}`]);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  );
});
