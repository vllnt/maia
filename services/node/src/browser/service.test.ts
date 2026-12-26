import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type { LocalNodeRequestPayload } from "@maiaos/protocol";
import { Effect, Option, Semaphore } from "effect";
import { afterEach, describe, expect } from "vitest";

import {
  browserInstalled,
  PUBLIC_TEST_HOST,
  serveBrowserFixture,
  smallBrowserMemory,
  testBrowserAutomation,
  testBrowserNetwork,
} from "../testing/network/index.js";
import {
  insertSession,
  openPortLeaseDatabase,
  setSessionState,
} from "../testing/port-lease-database.js";

import type { BrowserAutomation } from "./automation/index.js";
import {
  type BrowserRequest,
  isBrowserRequest,
  makeBrowserService,
} from "./service.js";

const installed = await browserInstalled();
const automation = Option.getOrUndefined(
  await Effect.runPromise(testBrowserAutomation),
);

/** Every driver this machine can run: the built-in one, and the external CLI when its pinned release is on PATH. */
const drivers = [
  { automation: undefined, kind: "built_in" },
  ...(automation === undefined ? [] : [{ automation, kind: "external" }]),
] as const;
const roots: string[] = [];
afterEach(() => {
  roots.splice(0).forEach((root) => {
    rmSync(root, { force: true, recursive: true });
  });
});

const operator = { actorId: "actor_local_user" };
const asSession = (sessionId: string) => ({
  actorId: `actor_${sessionId}`,
  sessionId,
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

const service = (database: DatabaseSync, cli?: BrowserAutomation) =>
  Effect.gen(function* () {
    const root = mkdtempSync(join(tmpdir(), "maia-browser-"));
    roots.push(root);
    const artifactDirectory = join(root, "browser-artifacts");
    const browser = yield* makeBrowserService({
      artifactDirectory,
      database,
      host: {
        ...(cli === undefined ? {} : { automation: cli }),
        memory: smallBrowserMemory,
        network: testBrowserNetwork,
      },
      semaphore: yield* Semaphore.make(1),
    });
    return { artifactDirectory, browser };
  });

const failureCode = <TValue, TError extends { readonly code: string }>(
  effect: Effect.Effect<TValue, TError>,
) => Effect.map(Effect.flip(effect), ({ code }) => code);

const browserEvents = (database: DatabaseSync, sessionId: string) =>
  database
    .prepare(
      "SELECT event_type AS kind FROM domain_events WHERE aggregate_type = 'browser' AND aggregate_id = ? ORDER BY global_sequence",
    )
    .all(sessionId)
    .map(({ kind }) => String(kind));

const allowPrivateNetwork = (database: DatabaseSync) => {
  database
    .prepare(
      `INSERT INTO project_session_guards(
        project_id, max_depth, max_live_children, max_messages_per_minute,
        max_leases_per_session, updated_at, browser_network
      ) VALUES ('project_ports', 2, 4, 60, 4, '2026-12-04T12:00:00.000Z', 'private')`,
    )
    .run();
  database
    .prepare(
      "INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision) VALUES ('project_guard', 'project_ports', 1)",
    )
    .run();
};

describe("who may drive a Session's browser", () => {
  it.effect(
    "refuses another Session's browser, an unnamed one and a missing or ended Session",
    () =>
      Effect.gen(function* () {
        const database = openPortLeaseDatabase();
        insertSession(database, "session_a");
        insertSession(database, "session_b");
        insertSession(database, "session_ended");
        setSessionState(database, "session_ended", "stopped");
        const { browser } = yield* service(database);
        const open = (sessionId?: string) =>
          request("browser.open", {
            commandId: `command_${sessionId ?? "none"}`,
            ...(sessionId === undefined ? {} : { sessionId }),
          });
        expect(
          yield* failureCode(
            browser.execute(asSession("session_a"), open("session_b")),
          ),
        ).toBe("role_denied");
        expect(yield* failureCode(browser.execute(operator, open()))).toBe(
          "resource_not_found",
        );
        expect(
          yield* failureCode(browser.execute(operator, open("session_gone"))),
        ).toBe("resource_not_found");
        expect(
          yield* failureCode(browser.execute(operator, open("session_ended"))),
        ).toBe("browser_not_open");
        expect(
          yield* failureCode(
            browser.execute(
              operator,
              request("browser.snapshot", { sessionId: "session_a" }),
            ),
          ),
        ).toBe("browser_not_open");
      }).pipe(Effect.scoped),
  );
});

describe.skipIf(!installed).each(drivers)(
  "a Session's receipted browser, $kind driver",
  ({ automation: cli, kind }) => {
    it.live(
      "receipts each action on the Session's browser, replays a retry and stores the screenshot as an artifact",
      () =>
        Effect.gen(function* () {
          const { port } = yield* serveBrowserFixture;
          const database = openPortLeaseDatabase();
          insertSession(database, "session_a");
          const { artifactDirectory, browser } = yield* service(database, cli);
          const own = asSession("session_a");

          const opened = yield* browser.execute(
            own,
            request("browser.open", { commandId: "c_open" }),
          );
          expect(opened).toMatchObject({
            browser: {
              driver: kind,
              network: "public",
              sessionId: "session_a",
            },
            delivery: "new",
            receipt: {
              actorId: "actor_session_a",
              target: { id: "session_a", type: "browser" },
            },
          });
          const navigate = request("browser.navigate", {
            commandId: "c_nav",
            url: `http://${PUBLIC_TEST_HOST}:${String(port)}/`,
          });
          const first = yield* browser.execute(own, navigate);
          const retry = yield* browser.execute(own, navigate);
          expect(first).toMatchObject({
            delivery: "new",
            page: { title: "Fixture" },
          });
          expect(retry).toMatchObject({
            delivery: "duplicate",
            page: { title: "Fixture" },
          });

          const shot = yield* browser.execute(
            own,
            request("browser.screenshot", { commandId: "c_shot" }),
          );
          const replayed = yield* browser.execute(
            own,
            request("browser.screenshot", { commandId: "c_shot" }),
          );
          if (
            shot.method !== "browser.screenshot" ||
            replayed.method !== "browser.screenshot"
          )
            throw new TypeError("not a screenshot");
          expect(shot.image.data?.startsWith("iVBOR")).toBe(true);
          expect(replayed.image.data).toBeUndefined();
          expect(replayed.image.artifactId).toBe(shot.image.artifactId);
          const file = statSync(
            join(
              artifactDirectory,
              "session_a",
              `${shot.image.artifactId}.png`,
            ),
          );
          expect(file.size).toBe(shot.image.bytes);
          expect(file.mode & 0o777).toBe(0o600);

          const snapshot = yield* browser.execute(
            own,
            request("browser.snapshot", {}),
          );
          expect(snapshot).toMatchObject({
            method: "browser.snapshot",
            sessionId: "session_a",
          });

          setSessionState(database, "session_a", "stopped");
          yield* browser.releaseEndedSession("session_a");
          const closed = yield* browser.execute(
            own,
            request("browser.close", { commandId: "c_close" }),
          );
          expect(closed).toMatchObject({ closed: false });
          expect(browserEvents(database, "session_a")).toEqual([
            "browser.opened",
            "browser.navigated",
            "browser.screenshot.taken",
            "browser.closed",
            "browser.closed",
          ]);
        }).pipe(Effect.scoped),
      60_000,
    );

    it.live(
      "opens a private browser only where the Project guard allows it",
      () =>
        Effect.gen(function* () {
          const { port } = yield* serveBrowserFixture;
          const database = openPortLeaseDatabase();
          insertSession(database, "session_a");
          allowPrivateNetwork(database);
          const { browser } = yield* service(database, cli);
          const opened = yield* browser.execute(
            operator,
            request("browser.open", {
              commandId: "c_open",
              sessionId: "session_a",
            }),
          );
          expect(opened).toMatchObject({ browser: { network: "private" } });
          const loaded = yield* browser.execute(
            operator,
            request("browser.navigate", {
              commandId: "c_nav",
              sessionId: "session_a",
              url: `http://127.0.0.1:${String(port)}/`,
            }),
          );
          expect(loaded).toMatchObject({
            page: { title: "Fixture" },
            status: 200,
          });
        }).pipe(Effect.scoped),
      60_000,
    );
    it.live(
      "replays a retried action without acting again, and refuses a Session naming another",
      () =>
        Effect.gen(function* () {
          const { port } = yield* serveBrowserFixture;
          const database = openPortLeaseDatabase();
          insertSession(database, "session_a");
          insertSession(database, "session_b");
          const { browser } = yield* service(database, cli);
          const own = asSession("session_a");
          yield* browser.execute(
            own,
            request("browser.open", { commandId: "c_open" }),
          );
          yield* browser.execute(
            own,
            request("browser.navigate", {
              commandId: "c_nav",
              url: `http://${PUBLIC_TEST_HOST}:${String(port)}/count`,
            }),
          );
          const tree = yield* browser.execute(
            own,
            request("browser.snapshot", {}),
          );
          if (tree.method !== "browser.snapshot")
            throw new TypeError("not a snapshot");
          const ref = /button "Add" \[(?:[^\]]*, )?ref=([^\]]+)\]/u.exec(
            tree.snapshot,
          )?.[1];
          const add = request("browser.act", {
            action: "click",
            commandId: "c_add",
            ref,
          });
          const first = yield* browser.execute(own, add);
          const retry = yield* browser.execute(own, add);
          expect(first).toMatchObject({
            delivery: "new",
            page: { title: "Count 1" },
          });
          expect(retry).toMatchObject({
            delivery: "duplicate",
            page: { title: "Count 1" },
          });
          const after = yield* browser.execute(
            own,
            request("browser.snapshot", {}),
          );
          expect(after).toMatchObject({ page: { title: "Count 1" } });

          expect(
            yield* failureCode(
              browser.execute(
                asSession("session_b"),
                request("browser.act", {
                  action: "click",
                  commandId: "c_steal",
                  ref,
                  sessionId: "session_a",
                }),
              ),
            ),
          ).toBe("role_denied");
          const untouched = yield* browser.execute(
            own,
            request("browser.snapshot", {}),
          );
          expect(untouched).toMatchObject({ page: { title: "Count 1" } });
          expect(browserEvents(database, "session_a")).toEqual([
            "browser.opened",
            "browser.navigated",
            "browser.acted",
          ]);
        }).pipe(Effect.scoped),
      60_000,
    );

    it.live(
      "records a before and after pair of one URL and viewport, and refuses a pair it cannot prove",
      () =>
        Effect.gen(function* () {
          const { port } = yield* serveBrowserFixture;
          const database = openPortLeaseDatabase();
          insertSession(database, "session_a");
          const { artifactDirectory, browser } = yield* service(database, cli);
          const own = asSession("session_a");
          const shoot = (commandId: string, before?: string) =>
            browser.execute(
              own,
              request("browser.screenshot", {
                commandId,
                ...(before === undefined ? {} : { before }),
              }),
            );
          const go = (commandId: string, path: string) =>
            browser.execute(
              own,
              request("browser.navigate", {
                commandId,
                url: `http://${PUBLIC_TEST_HOST}:${String(port)}${path}`,
              }),
            );
          yield* browser.execute(
            own,
            request("browser.open", { commandId: "c_open" }),
          );
          yield* go("c_nav", "/count");
          const before = yield* shoot("c_before");
          if (before.method !== "browser.screenshot")
            throw new TypeError("not a screenshot");
          expect(before.pair).toBeUndefined();
          expect(Object.keys(before.image).toSorted()).toEqual([
            "artifactId",
            "bytes",
            "data",
            "mediaType",
            "sha256",
          ]);
          const tree = yield* browser.execute(
            own,
            request("browser.snapshot", {}),
          );
          if (tree.method !== "browser.snapshot")
            throw new TypeError("not a snapshot");
          const ref = /button "Add" \[(?:[^\]]*, )?ref=([^\]]+)\]/u.exec(
            tree.snapshot,
          )?.[1];
          yield* browser.execute(
            own,
            request("browser.act", {
              action: "click",
              commandId: "c_add",
              ref,
            }),
          );

          const after = yield* shoot("c_after", before.image.artifactId);
          if (after.method !== "browser.screenshot")
            throw new TypeError("not a screenshot");
          const digest = (artifactId: string) =>
            createHash("sha256")
              .update(
                readFileSync(
                  join(artifactDirectory, "session_a", `${artifactId}.png`),
                ),
              )
              .digest("hex");
          expect(after.pair).toEqual({
            after: {
              artifactId: after.image.artifactId,
              bytes: after.image.bytes,
              sha256: digest(after.image.artifactId),
            },
            before: {
              artifactId: before.image.artifactId,
              bytes: before.image.bytes,
              sha256: digest(before.image.artifactId),
            },
            url: `http://${PUBLIC_TEST_HOST}:${String(port)}/count`,
            viewport: { height: 800, width: 1280 },
          });
          expect(after.pair?.before.sha256).not.toBe(after.pair?.after.sha256);
          const replayed = yield* shoot("c_after", before.image.artifactId);
          expect(replayed).toMatchObject({
            delivery: "duplicate",
            pair: after.pair,
          });

          expect(
            yield* failureCode(shoot("c_unknown", "artifact_missing")),
          ).toBe("resource_not_found");
          const stored = () =>
            readdirSync(join(artifactDirectory, "session_a")).length;
          const kept = stored();
          yield* go("c_home", "/");
          expect(
            yield* failureCode(shoot("c_other_url", before.image.artifactId)),
          ).toBe("browser_pair_mismatch");
          expect(stored()).toBe(kept);
          yield* go("c_back", "/count");
          writeFileSync(
            join(
              artifactDirectory,
              "session_a",
              `${before.image.artifactId}.png`,
            ),
            "changed",
          );
          expect(
            yield* failureCode(shoot("c_changed", before.image.artifactId)),
          ).toBe("resource_not_found");
          yield* browser.execute(
            own,
            request("browser.close", { commandId: "c_close" }),
          );
          expect(
            yield* failureCode(shoot("c_closed", after.image.artifactId)),
          ).toBe("browser_not_open");
          const receipts = database
            .prepare(
              "SELECT command_id AS id FROM command_receipts WHERE method = 'browser.screenshot' ORDER BY id",
            )
            .all()
            .map(({ id }) => String(id));
          expect(receipts).toEqual(["c_after", "c_before"]);
        }).pipe(Effect.scoped),
      60_000,
    );

    it.live(
      "keeps the before capture of a pair when the after capture fills the Session's 32 screenshots",
      () =>
        Effect.gen(function* () {
          const { port } = yield* serveBrowserFixture;
          const database = openPortLeaseDatabase();
          insertSession(database, "session_a");
          const { artifactDirectory, browser } = yield* service(database, cli);
          const own = asSession("session_a");
          const shoot = (commandId: string, before?: string) =>
            browser.execute(
              own,
              request("browser.screenshot", {
                commandId,
                ...(before === undefined ? {} : { before }),
              }),
            );
          yield* browser.execute(
            own,
            request("browser.open", { commandId: "c_open" }),
          );
          yield* browser.execute(
            own,
            request("browser.navigate", {
              commandId: "c_nav",
              url: `http://${PUBLIC_TEST_HOST}:${String(port)}/`,
            }),
          );
          const before = yield* shoot("c_before");
          if (before.method !== "browser.screenshot")
            throw new TypeError("not a screenshot");
          yield* Effect.forEach(
            Array.from({ length: 31 }, (_, index) => `c_fill_${String(index)}`),
            (commandId) => shoot(commandId),
            { discard: true },
          );
          const folder = join(artifactDirectory, "session_a");
          expect(readdirSync(folder)).toHaveLength(32);
          const after = yield* shoot("c_after", before.image.artifactId);
          expect(after).toMatchObject({
            pair: { before: { artifactId: before.image.artifactId } },
          });
          expect(readdirSync(folder)).toHaveLength(32);
          expect(readdirSync(folder)).toContain(
            `${before.image.artifactId}.png`,
          );

          const [paired] = yield* Effect.all(
            [
              Effect.result(shoot("c_raced", before.image.artifactId)),
              ...Array.from({ length: 4 }, (_, index) =>
                shoot(`c_race_${String(index)}`),
              ),
            ],
            { concurrency: "unbounded" },
          );
          const last = database
            .prepare(
              "SELECT command_id AS id FROM command_receipts WHERE method = 'browser.screenshot' ORDER BY aggregate_revision DESC LIMIT 1",
            )
            .get();
          if (paired._tag === "Failure")
            expect(paired.failure.code).toBe("resource_not_found");
          else if (last?.id === "c_raced")
            expect(readdirSync(folder)).toContain(
              `${before.image.artifactId}.png`,
            );
        }).pipe(Effect.scoped),
      120_000,
    );
  },
);
