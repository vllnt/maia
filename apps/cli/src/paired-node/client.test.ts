import assert from "node:assert/strict";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test from "node:test";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import { MAIA_PROTOCOL_VERSION, NODE_API_SCHEMA_VERSION } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { CliIo } from "../index.js";
import {
  type CliNodeConnector,
  makeCliNodeOperations,
} from "../local-node/index.js";
import { makeAttachClient } from "../session/index.js";
import { makeTestCli } from "../testing/cli.js";
import { NODE_STATUS } from "../testing/node-status.js";
import {
  absentNodeConnector,
  scriptedDependencies,
} from "../testing/scripted-node.js";

import { pairedOr } from "./client.js";

// ROW5: `maia session attach <id> --node <paired>` while this machine's own
// Node is down streams over the pairing's HTTP origin and observation
// socket, with the paired credential, and never reports a local outage.

const home = process.env.MAIA_HOME ?? "";
const CREDENTIAL = Buffer.alloc(32, 7).toString("base64url");

type Subscribe = {
  readonly authentication: { readonly token: string };
  readonly messageId: string;
  readonly parameters: { readonly sessionId: string };
};

/** One message's started and completed records, then `synchronized`, as a Node streams a Session. */
const framesFor = (correlationId: string) => {
  const shell = {
    correlationId,
    operationId: "session.attach",
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
    streamId: "stream_paired",
    terminal: false,
  };
  const base = {
    epoch: "epoch_paired",
    itemId: "item_1",
    recordedAt: "2026-10-02T10:00:00.000Z",
    schemaVersion: "maia.session-stream/v1",
    sessionId: "session_cli",
    turnId: "turn_01",
  };
  const item = { kind: "message", role: "assistant", text: "over pairing" };
  return [
    {
      ...shell,
      data: {
        epoch: "epoch_paired",
        mode: "snapshot",
        sessionId: "session_cli",
      },
      kind: "attached",
    },
    {
      ...shell,
      data: {
        records: [
          {
            ...base,
            item: { ...item, text: "" },
            sequence: 1,
            type: "item.started",
          },
          {
            ...base,
            item,
            sequence: 2,
            status: "completed",
            type: "item.completed",
          },
        ],
      },
      kind: "records",
    },
    { ...shell, data: { openItems: [], sequence: 2 }, kind: "synchronized" },
  ];
};

/** A paired Node on loopback: `node.status` over HTTP and a Session stream on its observation socket, for the paired credential alone. */
const startPairedNode = async (role: "operator" | "reader" = "operator") => {
  const authorizations: string[] = [];
  const subscribes: Subscribe[] = [];
  const server = createServer((request, response) => {
    authorizations.push(request.headers.authorization ?? "");
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.once("end", () => {
      const { messageId } = JSON.parse(body) as { messageId: string };
      const encoded = JSON.stringify({
        correlationId: messageId,
        kind: "response",
        messageId: "response_paired_01",
        payload: { ok: true, result: NODE_STATUS },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
      response.writeHead(200, [
        ["cache-control", "no-store"],
        ["content-length", String(Buffer.byteLength(encoded))],
        ["content-type", "application/json"],
      ]);
      response.end(encoded);
    });
  });
  const sockets = new NodeWS.WebSocketServer({
    handleProtocols: (protocols: Set<string>) => [...protocols][0] ?? false,
    noServer: true,
  });
  server.on("upgrade", (request, socket, head) => {
    sockets.handleUpgrade(request, socket, head, (webSocket) => {
      webSocket.once("message", (data: Buffer) => {
        const subscribe = JSON.parse(data.toString()) as Subscribe;
        subscribes.push(subscribe);
        if (subscribe.authentication.token !== CREDENTIAL) {
          webSocket.close(4401, "authentication_failed");
          return;
        }
        if (role === "reader") {
          webSocket.close(4403, "role_denied");
          return;
        }
        framesFor(subscribe.messageId).forEach((frame) => {
          webSocket.send(JSON.stringify(frame));
        });
      });
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    authorizations,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        sockets.close();
        server.close(() => {
          resolve();
        });
      }),
    origin: `http://127.0.0.1:${String(port)}`,
    subscribes,
  };
};

/** The pairing `maia node pair redeem` leaves for `profile`, at `origin`. */
const seedPairing = async (
  profile: string,
  origin: string,
  role: "operator" | "reader" = "operator",
) => {
  const folder = join(home, "clients", profile, "nodes");
  await mkdir(folder, { mode: 0o700, recursive: true });
  const record = join(folder, "studio.json");
  const credential = join(folder, "studio.credential");
  await writeFile(
    record,
    JSON.stringify({
      clientId: "laptop",
      expiresAt: "2027-03-01T00:00:00.000Z",
      name: "studio",
      origin,
      pairingId: "pairing_1",
      role,
      version: 1,
    }),
  );
  await writeFile(credential, `${CREDENTIAL}\n`);
  await Promise.all([chmod(record, 0o600), chmod(credential, 0o600)]);
};

/** Runs `maia session attach session_cli --no-follow` through `connector`, with no local Node. */
const attachThrough = async (connector: CliNodeConnector) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  };
  const node = makeCliNodeOperations({
    connector,
    discoveryOptions: {},
    remote: true,
  });
  const code = await makeTestCli(
    scriptedDependencies(absentNodeConnector, {
      attachSession: makeAttachClient(node).attachSession,
    }),
  )(["session", "attach", "session_cli", "--no-follow"], "0.0.0", io);
  return { code, node, stderr: stderr.join(""), stdout: stdout.join("") };
};

void test("session attach --node <paired> streams over the pairing with its credential while the local Node is down, and a unary read answers too", async () => {
  const paired = await startPairedNode();
  try {
    await seedPairing("row5", paired.origin);
    const connector = pairedOr({
      fallback: absentNodeConnector,
      name: "studio",
      profile: "row5",
      // The local Node is down, so no registry reads the name as an SSH Node's.
      registered: () => Effect.succeed(false),
    });
    const run = await attachThrough(connector);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /assistant> over pairing/u);
    assert.deepEqual(
      paired.subscribes.map(({ authentication, parameters }) => [
        authentication.token,
        parameters.sessionId,
      ]),
      [[CREDENTIAL, "session_cli"]],
    );
    const read = await Effect.runPromise(
      run.node
        .runNodeClientOperation((client, options) => client.status(options))
        .pipe(Effect.provide(NodeCrypto.layer)),
    );
    assert.ok(read.ok);
    assert.equal(read.value.method, "node.status");
    assert.ok(paired.authorizations.length > 0);
    paired.authorizations.forEach((authorization) => {
      assert.equal(authorization, `Maia-Pairing ${CREDENTIAL}`);
    });
  } finally {
    await paired.close();
  }
});

void test("a paired reader's 4403 exits 77 after one attach attempt", async () => {
  const paired = await startPairedNode("reader");
  try {
    const profile = "row5-reader";
    await seedPairing(profile, paired.origin, "reader");
    const run = await attachThrough(
      pairedOr({
        fallback: absentNodeConnector,
        name: "studio",
        profile,
        registered: () => Effect.succeed(false),
      }),
    );
    assert.equal(run.code, 77, run.stderr);
    assert.match(run.stderr, /policy was revoked/u);
    assert.equal(run.stdout, "");
    assert.equal(paired.subscribes.length, 1);
  } finally {
    await paired.close();
  }
});

void test("session attach over a remote connection that carries no Session stream exits 64 as not implemented, never 69 as a stopped Node", async () => {
  const run = await attachThrough(() =>
    Effect.succeed({
      client: {} as never,
      status: NODE_STATUS,
    }),
  );
  assert.equal(run.code, 64);
  assert.match(run.stderr, /carries no Session stream/u);
});
