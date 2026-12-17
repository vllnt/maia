import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type { LocalNodeRequestPayload } from "@maiaos/protocol";
import { Duration, Effect, Fiber, Schedule } from "effect";
import { expect, vi } from "vitest";

import { type BrowserRequest, isBrowserRequest } from "../../browser/index.js";
import {
  makePortLeaseService,
  parsePortLeaseRange,
  systemPortProbe,
} from "../../port-lease/index.js";
import {
  browserInstalled,
  smallBrowserMemory,
  testBrowserNetwork,
} from "../../testing/browser.js";
import { setSessionState } from "../../testing/port-lease-database.js";
import { executeSessionRequest } from "../application/index.js";

import {
  actorId,
  bubblewrap,
  confirmSetupScript,
  makeCodingFixture,
  makeRoot,
  removeRoot,
  type RepositoryFiles,
} from "./testing/fixture.js";

// Each test runs real Git, a real dev server process and a real Chromium.
vi.setConfig({ testTimeout: 60_000 });

const installed = await browserInstalled();

/** Whether this host runs bubblewrap with user namespaces. */
const bubblewrapUsable =
  spawnSync("/usr/bin/bwrap", [
    "--ro-bind",
    "/",
    "/",
    "--unshare-user",
    "--unshare-pid",
    "/usr/bin/true",
  ]).status === 0;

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

const configWith = (withPreview: boolean, extra: readonly string[] = []) =>
  JSON.stringify({
    schemaVersion: 1,
    setup: ["/bin/sh", "setup.sh"],
    ...(withPreview ? { dev: [process.execPath, "dev.mjs", ...extra] } : {}),
  });

const request = (
  method: BrowserRequest["method"],
  parameters: Record<string, unknown>,
): BrowserRequest => {
  const payload: LocalNodeRequestPayload = JSON.parse(
    JSON.stringify({ method, parameters }),
  );
  if (!isBrowserRequest(payload)) throw new TypeError(method);
  return payload;
};

const committed: RepositoryFiles = [
  ["README.md", "fixture\n"],
  ["setup.sh", "true\n"],
  ["dev.mjs", DEV_SERVER],
];

/** A coding Session whose confirmed setup ran, with one leased port and a browser service. */
const previewFixture = (input: {
  readonly bubblewrap?: boolean;
  readonly dev: boolean;
  readonly extra?: readonly string[];
}) =>
  Effect.gen(function* () {
    const fixture = yield* Effect.acquireRelease(
      Effect.promise(async () => {
        const root = await makeRoot();
        const made = await makeCodingFixture({
          committed,
          ...(input.bubblewrap === true ? { contain: bubblewrap } : {}),
          ignored: [
            [".maia/worktree.json", configWith(input.dev, input.extra)],
          ],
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
    const browser = yield* fixture.database.makeBrowserService({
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
    const lease = leased.lease;
    const port = lease.ports[0];
    if (port === undefined) throw new Error("No port.");
    return { browser, fixture, leaseId: lease.leaseId, port, sessionId };
  });

type Preview = Effect.Success<ReturnType<typeof previewFixture>>;

const operator = { actorId };

const send = (
  preview: Preview,
  method: BrowserRequest["method"],
  parameters: Record<string, unknown>,
) =>
  preview.browser.execute(
    operator,
    request(method, { ...parameters, sessionId: preview.sessionId }),
  );

const failureOf = <TValue, TError extends { readonly code: string }>(
  effect: Effect.Effect<TValue, TError>,
) => Effect.flip(effect);

const listening = (port: number) => systemPortProbe.listening(port);

/** The browser events the journal holds for the Session, read over a second connection. */
const browserEvents = (preview: Preview) => {
  const second = new DatabaseSync(join(preview.fixture.root, "maia.sqlite"));
  try {
    return second
      .prepare(
        "SELECT event_type AS kind, payload_json AS payload FROM domain_events WHERE aggregate_type = 'browser' AND aggregate_id = ? ORDER BY global_sequence",
      )
      .all(preview.sessionId)
      .map(({ kind, payload }) => ({
        kind: String(kind),
        payload: JSON.parse(String(payload)) as Record<string, unknown>,
      }));
  } finally {
    second.close();
  }
};

/** Starts the preview, opens the browser and loads the preview's page. */
const reachPreview = (preview: Preview) =>
  Effect.gen(function* () {
    const started = yield* send(preview, "browser.preview.start", {
      commandId: "command_preview",
      leaseId: preview.leaseId,
    });
    if (started.method !== "browser.preview.start")
      throw new Error("Not a preview.");
    yield* send(preview, "browser.open", { commandId: "command_open" });
    const loaded = yield* send(preview, "browser.navigate", {
      commandId: "command_load",
      url: started.preview.url,
    });
    return { loaded, started };
  });

it.live.skipIf(!installed)(
  "refuses a preview while the Project names no dev command a person confirmed",
  () =>
    Effect.gen(function* () {
      const preview = yield* previewFixture({ dev: false });
      const refused = yield* failureOf(
        send(preview, "browser.preview.start", {
          commandId: "command_preview",
          leaseId: preview.leaseId,
        }),
      );

      expect(refused.code).toBe("configuration_invalid");
      expect(refused.message).toMatch(/dev/u);
      expect(yield* listening(preview.port)).toBe(false);
    }).pipe(Effect.scoped),
);

it.live.skipIf(!installed)(
  "opens the Session's dev server on its leased loopback port, then stops it",
  () =>
    Effect.gen(function* () {
      const preview = yield* previewFixture({ dev: true });
      yield* send(preview, "browser.open", { commandId: "command_first" });
      const url = `http://127.0.0.1:${String(preview.port)}/`;
      const before = yield* failureOf(
        send(preview, "browser.navigate", { commandId: "command_early", url }),
      );
      const { loaded, started } = yield* reachPreview(preview);
      const away = yield* failureOf(
        send(preview, "browser.navigate", {
          commandId: "command_away",
          url: `${url}away`,
        }),
      );
      const stopped = yield* send(preview, "browser.preview.stop", {
        commandId: "command_stop",
      });

      expect(before.code).toBe("browser_navigation_blocked");
      expect(started.preview).toEqual({
        leaseId: preview.leaseId,
        port: preview.port,
        url,
      });
      expect(loaded.method === "browser.navigate" && loaded.page.title).toBe(
        "Dev preview",
      );
      expect(away.code).toBe("browser_navigation_blocked");
      expect(stopped.method === "browser.preview.stop" && stopped.stopped).toBe(
        true,
      );
      expect(yield* listening(preview.port)).toBe(false);
    }).pipe(Effect.scoped),
);

it.live.skipIf(!installed)("stops the dev server when its Session ends", () =>
  Effect.gen(function* () {
    const preview = yield* previewFixture({ dev: true });
    yield* reachPreview(preview);
    expect(yield* listening(preview.port)).toBe(true);
    const second = new DatabaseSync(join(preview.fixture.root, "maia.sqlite"));
    setSessionState(second, preview.sessionId, "stopped");
    second.close();
    yield* preview.browser.releaseEndedSession(preview.sessionId);

    expect(yield* listening(preview.port)).toBe(false);
    expect(
      browserEvents(preview)
        .filter(({ kind }) => kind.startsWith("browser.preview."))
        .map(({ kind, payload }) => [kind, payload.reason ?? "none"]),
    ).toEqual([
      ["browser.preview.started", "none"],
      ["browser.preview.stopped", "session_ended"],
    ]);
  }).pipe(Effect.scoped),
);

/** Fails the test, naming `what`, when it takes over 10 s. */
const within =
  (what: string) =>
  <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
    Effect.timeoutOrElse(effect, {
      duration: Duration.seconds(10),
      orElse: () => Effect.die(new Error(`${what} took over 10 s.`)),
    });

/** Whether a process whose arguments hold `marker` still runs. */
const running = (marker: string) =>
  spawnSync("ps", ["-eo", "args"], { encoding: "utf8" })
    .stdout.split("\n")
    .some((line) => line.includes(marker));

/** A preview whose dev server never listens, its start in progress once the server runs. */
const hungStart = Effect.gen(function* () {
  const marker = `hang-${String(process.pid)}-${String(Date.now())}`;
  const preview = yield* previewFixture({
    dev: true,
    extra: ["--hang", marker],
  });
  const start = yield* Effect.forkChild(
    failureOf(
      send(preview, "browser.preview.start", {
        commandId: "command_preview",
        leaseId: preview.leaseId,
      }),
    ),
  );
  yield* Effect.sync(() => running(marker)).pipe(
    Effect.repeat({
      schedule: Schedule.spaced(Duration.millis(100)),
      until: (found) => found,
    }),
    within("The dev server's launch"),
  );
  return { marker, preview, start };
});

it.live.skipIf(!installed)(
  "a stop during the start stops a dev server that has not listened yet",
  () =>
    Effect.gen(function* () {
      const { marker, preview, start } = yield* hungStart;

      const stopped = yield* send(preview, "browser.preview.stop", {
        commandId: "command_stop",
      }).pipe(within("The stop"));
      const refused = yield* Fiber.join(start).pipe(
        within("The refused start"),
      );

      expect(stopped.method === "browser.preview.stop" && stopped.stopped).toBe(
        true,
      );
      expect(refused.code).toBe("browser_preview_failed");
      expect(running(marker)).toBe(false);
    }).pipe(Effect.scoped),
);

it.live.skipIf(!installed)(
  "stops a dev server that has not listened yet when its Session ends",
  () =>
    Effect.gen(function* () {
      const { marker, preview, start } = yield* hungStart;
      const second = new DatabaseSync(
        join(preview.fixture.root, "maia.sqlite"),
      );
      setSessionState(second, preview.sessionId, "stopped");
      second.close();

      yield* preview.browser
        .releaseEndedSession(preview.sessionId)
        .pipe(within("Releasing the ended Session"));
      const refused = yield* Fiber.join(start).pipe(
        within("The refused start"),
      );

      expect(refused.code).toBe("browser_preview_failed");
      expect(running(marker)).toBe(false);
      expect(yield* listening(preview.port)).toBe(false);
      expect(
        browserEvents(preview).filter(
          ({ kind }) => kind === "browser.preview.stopped",
        ),
      ).toEqual([]);
    }).pipe(Effect.scoped),
);

it.live.skipIf(!installed || !bubblewrapUsable)(
  "reaches a dev server that runs in bubblewrap, as on a Node",
  () =>
    Effect.gen(function* () {
      const preview = yield* previewFixture({ bubblewrap: true, dev: true });
      const { loaded } = yield* reachPreview(preview);

      expect(loaded.method === "browser.navigate" && loaded.page.title).toBe(
        "Dev preview",
      );
    }).pipe(Effect.scoped),
);

it.live.skipIf(!installed)(
  "refuses a dev command changed since the Session's setup ran, naming a new Session",
  () =>
    Effect.gen(function* () {
      const preview = yield* previewFixture({ dev: true });
      writeFileSync(
        join(preview.fixture.repository, ".maia", "worktree.json"),
        configWith(true, ["--changed"]),
      );
      const refused = yield* failureOf(
        send(preview, "browser.preview.start", {
          commandId: "command_preview",
          leaseId: preview.leaseId,
        }),
      );

      expect(refused.code).toBe("configuration_invalid");
      expect(refused.message).toMatch(/start a new Session/u);
      expect(yield* listening(preview.port)).toBe(false);
    }).pipe(Effect.scoped),
);

it.live.skipIf(!installed)(
  "journals the exit code of a dev server that ends by itself and admits its URL no more",
  () =>
    Effect.gen(function* () {
      const preview = yield* previewFixture({ dev: true });
      const { started } = yield* reachPreview(preview);
      yield* Effect.ignore(
        send(preview, "browser.navigate", {
          commandId: "command_quit",
          url: `${started.preview.url}quit`,
        }),
      );
      const exited = yield* Effect.sync(() =>
        browserEvents(preview).filter(
          ({ kind }) => kind === "browser.preview.exited",
        ),
      ).pipe(
        Effect.repeat({
          schedule: Schedule.spaced(Duration.millis(100)),
          until: (found) => found.length > 0,
        }),
        Effect.timeout(Duration.seconds(10)),
      );
      const after = yield* failureOf(
        send(preview, "browser.navigate", {
          commandId: "command_after",
          url: started.preview.url,
        }),
      );

      expect(exited.map(({ payload }) => payload)).toMatchObject([
        { code: 3, sessionId: preview.sessionId, state: "exited" },
      ]);
      expect(exited[0]?.payload.signal).toBeNull();
      expect(after.code).toBe("browser_navigation_blocked");
    }).pipe(Effect.scoped),
);
