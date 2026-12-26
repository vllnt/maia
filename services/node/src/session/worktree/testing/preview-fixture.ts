import { mkdtempSync } from "node:fs";
import { join } from "node:path";

import { Effect } from "effect";

import {
  makePortLeaseService,
  parsePortLeaseRange,
  systemPortProbe,
} from "../../../port-lease/index.js";
import {
  smallBrowserMemory,
  testBrowserNetwork,
} from "../../../testing/network/index.js";
import { executeSessionRequest } from "../../application/index.js";

import {
  actorId,
  bubblewrap,
  confirmSetupScript,
  makeCodingFixture,
  makeRoot,
  removeRoot,
  type RepositoryFiles,
} from "./fixture.js";

/**
 * A dev server that listens where the Node says, redirects `/away` to the
 * next loopback port and exits with 3 at `/quit`. Given `--hang`, it never
 * listens and runs until something stops it.
 */
const DEV_SERVER = `import { createServer } from "node:http";
if (process.argv.includes("--hang")) setInterval(() => {}, 1000);
else createServer((request, response) => {
  if (request.url === "/quit") {
    response.end("bye", () => process.exit(3));
    return;
  }
  if (request.url === "/away") {
    const next = Number(process.env.PORT) + 1;
    response.writeHead(302, { location: \`http://127.0.0.1:\${next}/\` });
    response.end();
    return;
  }
  response.writeHead(200, { "content-type": "text/html" });
  response.end("<!doctype html><title>Dev preview</title><h1>Preview</h1>");
}).listen(Number(process.env.PORT), process.env.HOST);
`;

export const configWith = (
  withPreview: boolean,
  extra: readonly string[] = [],
) =>
  JSON.stringify({
    schemaVersion: 1,
    setup: ["/bin/sh", "setup.sh"],
    ...(withPreview ? { dev: [process.execPath, "dev.mjs", ...extra] } : {}),
  });

const committed: RepositoryFiles = [
  ["README.md", "fixture\n"],
  ["setup.sh", "true\n"],
  ["dev.mjs", DEV_SERVER],
];

type PreviewOptions = {
  readonly bubblewrap?: boolean;
  readonly dev: boolean;
  readonly extra?: readonly string[];
};

/** A repository whose Project config names a dev command or not, removed at the scope's end. */
const codingFixture = (input: PreviewOptions) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const root = await makeRoot();
      const made = await makeCodingFixture({
        committed,
        ...(input.bubblewrap === true ? { contain: bubblewrap } : {}),
        ignored: [[".maia/worktree.json", configWith(input.dev, input.extra)]],
        root,
      });
      return { ...made, root };
    }),
    (made) =>
      Effect.promise(async () => {
        await made.release();
        await removeRoot(made.root);
      }),
  );

type CodingFixture = Effect.Success<ReturnType<typeof codingFixture>>;

/** A coding Session whose setup a person confirmed and that ran. */
const setUpSession = (fixture: CodingFixture) =>
  Effect.gen(function* () {
    const created = yield* executeSessionRequest(
      {
        database: fixture.database,
        inspector: fixture.inspector,
        runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
        worktrees: fixture.service,
      },
      {
        method: "session.create",
        parameters: {
          commandId: "command_create_coder",
          connectionId: fixture.connectionId,
          expectedRevision: "0",
          workspaceId: fixture.workspaceId,
          worktree: { baseRef: "main" },
        },
      },
    );
    if (created.method !== "session.create") throw new Error("No Session.");
    const sessionId = created.session.id;
    yield* Effect.promise(() => confirmSetupScript(fixture.service, sessionId));
    yield* fixture.service.prepare(sessionId);
    return sessionId;
  });

type SessionId = Effect.Success<ReturnType<typeof setUpSession>>;

/** The one dev-server port lease the Session holds. */
const leasePort = (fixture: CodingFixture, sessionId: SessionId) =>
  Effect.gen(function* () {
    const leases = yield* makePortLeaseService({
      probe: systemPortProbe,
      ...(parsePortLeaseRange() === undefined
        ? {}
        : { range: parsePortLeaseRange() }),
      store: fixture.database.makePortLeaseStore("epoch_preview"),
    });
    const leased = yield* leases.execute(
      { actorId, principalId: actorId, sessionId },
      {
        method: "port.lease.acquire",
        parameters: { commandId: "command_lease", purpose: "dev-server" },
      },
    );
    if (leased.method !== "port.lease.acquire") throw new Error("No lease.");
    return leased.lease;
  });

/** A browser service that starts the Session's preview server. */
const browserService = (fixture: CodingFixture) =>
  fixture.database.makeBrowserService({
    artifactDirectory: join(
      mkdtempSync(join(fixture.root, "artifacts-")),
      "browser",
    ),
    host: { memory: smallBrowserMemory, network: testBrowserNetwork },
    previewServers: {
      start: (session, port) =>
        fixture.service.startPreviewServer(session, port),
    },
  });

/** A coding Session whose confirmed setup ran, with one leased port and a browser service. */
export const previewFixture = (input: PreviewOptions) =>
  Effect.gen(function* () {
    const fixture = yield* codingFixture(input);
    const sessionId = yield* setUpSession(fixture);
    const lease = yield* leasePort(fixture, sessionId);
    const browser = yield* browserService(fixture);
    const port = lease.ports[0];
    if (port === undefined) throw new Error("No port.");
    return { browser, fixture, leaseId: lease.leaseId, port, sessionId };
  });

export type Preview = Effect.Success<ReturnType<typeof previewFixture>>;
