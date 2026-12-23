import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { MAX_HOST_WATCHED_LINKS, MAX_WATCHED_LINKS } from "../client/index.js";
import { PULL_NUMBER, REPOSITORY } from "../testing/api-fixtures.js";
import {
  createConnectionRequest,
  insertSession,
  makeGithubTestStore,
  OPERATOR,
  TEST_APP_KEY_PEM,
} from "../testing/store-fixture.js";

import type { GithubRequest, GithubResult } from "./contract.js";

const revokeRequest = (input: {
  readonly commandId?: string;
  readonly connectionId: string;
  readonly expectedRevision?: string;
}) =>
  ({
    method: "connection.github.revoke",
    parameters: {
      commandId: input.commandId ?? "command_revoke",
      connectionId: input.connectionId,
      expectedRevision: input.expectedRevision ?? "1",
    },
  }) as const;

const linkRequest = (input: {
  readonly commandId?: string;
  /** Absent: the link reads through the host's `gh`. */
  readonly connectionId?: string;
  readonly number?: number;
  readonly repository?: string;
  readonly sessionId?: string;
}) =>
  ({
    method: "pr.link",
    parameters: {
      commandId: input.commandId ?? "command_link",
      ...(input.connectionId === undefined
        ? {}
        : { connectionId: input.connectionId }),
      number: input.number ?? PULL_NUMBER,
      repository: input.repository ?? REPOSITORY,
      sessionId: input.sessionId ?? "session_01",
    },
  }) as const;

const watchRequest = (input: {
  readonly allowedAuthors?: readonly string[];
  readonly commandId?: string;
  readonly expectedRevision?: string;
  readonly linkId: string;
  readonly watching: boolean;
}) =>
  ({
    method: "pr.watch",
    parameters: {
      allowedAuthors: input.allowedAuthors ?? [],
      commandId: input.commandId ?? "command_watch",
      expectedRevision: input.expectedRevision ?? "1",
      linkId: input.linkId,
      watching: input.watching,
    },
  }) as const;

const connectionOf = (result: GithubResult) => {
  if (
    result.method !== "connection.github.create" &&
    result.method !== "connection.github.revoke"
  )
    throw new Error("The result carries no Connection.");
  return result.connection;
};

const unlinkRequest = (input: {
  readonly commandId?: string;
  readonly expectedRevision?: string;
  readonly linkId: string;
}) =>
  ({
    method: "pr.unlink",
    parameters: {
      commandId: input.commandId ?? "command_unlink",
      expectedRevision: input.expectedRevision ?? "1",
      linkId: input.linkId,
    },
  }) as const;

const PULL_URL = `https://github.com/${REPOSITORY}/pull/${String(PULL_NUMBER)}/files`;

const linkOf = (result: GithubResult) => {
  if (
    result.method !== "pr.link" &&
    result.method !== "pr.unlink" &&
    result.method !== "pr.watch"
  )
    throw new Error("The result carries no link.");
  return result.link;
};

const statusesOf = (result: GithubResult) => {
  if (result.method !== "pr.status")
    throw new Error("The result is not a status.");
  return result.statuses;
};

/** A Node with one active Connection and the Session `session_01`. */
const withConnection = Effect.gen(function* () {
  const store = yield* makeGithubTestStore;
  const run = (request: GithubRequest) =>
    store.operations.executeGithubRequest(OPERATOR, request);
  const connection = connectionOf(yield* run(createConnectionRequest()));
  return { ...store, connection, run };
});

const journalText = (database: DatabaseSync): string =>
  [
    "command_receipts",
    "domain_events",
    "github_connections",
    "pr_links",
    "pr_events",
  ]
    .flatMap((table) => database.prepare(`SELECT * FROM ${table}`).all())
    .map((row) => JSON.stringify(row))
    .join("\n");

describe("connection.github.create, show and revoke", () => {
  it.effect("creates an active Connection with a receipt and lists it", () =>
    Effect.gen(function* () {
      const { connection, run } = yield* withConnection;
      expect(connection).toMatchObject({
        appId: 12_345,
        installationId: 67_890,
        name: "example-org",
        revision: "1",
        state: "active",
      });
      const listed = yield* run({
        method: "connection.github.show",
        parameters: {},
      });
      expect(listed).toEqual({
        connections: [connection],
        method: "connection.github.show",
      });
      const shown = yield* run({
        method: "connection.github.show",
        parameters: { connectionId: connection.connectionId },
      });
      expect(shown).toMatchObject({ connections: [connection] });
      const missing = yield* Effect.flip(
        run({
          method: "connection.github.show",
          parameters: { connectionId: "githubconn_absent" },
        }),
      );
      expect(missing).toMatchObject({ code: "resource_not_found" });
    }),
  );

  it.effect("keeps no key material in any row it writes", () =>
    Effect.gen(function* () {
      const { connection, database, run } = yield* withConnection;
      yield* run(linkRequest({ connectionId: connection.connectionId }));
      const body = TEST_APP_KEY_PEM.split("\n")[1] ?? "";
      expect(body.length).toBeGreaterThan(20);
      const rows = journalText(database);
      expect(rows).toContain("command_create");
      expect(rows).not.toContain(body);
      expect(rows).not.toContain("PRIVATE KEY");
    }),
  );

  it.effect(
    "replays a retried command id and refuses it for another request",
    () =>
      Effect.gen(function* () {
        const { connection, database, run } = yield* withConnection;
        const replay = yield* run(createConnectionRequest());
        expect(replay).toMatchObject({ delivery: "duplicate" });
        expect(connectionOf(replay)).toEqual(connection);
        const other = yield* Effect.flip(
          run(createConnectionRequest({ name: "other-org" })),
        );
        expect(other).toMatchObject({ code: "storage_conflict" });
        expect(
          database
            .prepare("SELECT count(*) AS n FROM github_connections")
            .get(),
        ).toEqual({ n: 1 });
      }),
  );

  it.effect("refuses a second Connection with the same name", () =>
    Effect.gen(function* () {
      const { run } = yield* withConnection;
      const error = yield* Effect.flip(
        run(createConnectionRequest({ commandId: "command_again" })),
      );
      expect(error).toMatchObject({ code: "storage_conflict" });
    }),
  );

  it.effect("revokes once, at the expected revision", () =>
    Effect.gen(function* () {
      const { connection, run } = yield* withConnection;
      const { connectionId } = connection;
      const stale = yield* Effect.flip(
        run(revokeRequest({ connectionId, expectedRevision: "2" })),
      );
      expect(stale).toMatchObject({ code: "storage_conflict" });
      const revoked = connectionOf(yield* run(revokeRequest({ connectionId })));
      expect(revoked).toMatchObject({ revision: "2", state: "revoked" });
      const again = yield* Effect.flip(
        run(
          revokeRequest({
            commandId: "command_revoke_again",
            connectionId,
            expectedRevision: "2",
          }),
        ),
      );
      expect(again).toMatchObject({ code: "storage_conflict" });
    }),
  );
});

describe("pr.link and pr.status", () => {
  it.effect("links a pull request to a Session without watching it", () =>
    Effect.gen(function* () {
      const { connection, run } = yield* withConnection;
      const link = linkOf(
        yield* run(linkRequest({ connectionId: connection.connectionId })),
      );
      expect(link).toMatchObject({
        allowedAuthors: [],
        number: PULL_NUMBER,
        repository: REPOSITORY,
        revision: "1",
        sessionId: "session_01",
        watching: false,
      });
      const status = yield* run({
        method: "pr.status",
        parameters: { sessionId: "session_01" },
      });
      expect(status).toEqual({
        method: "pr.status",
        sessionId: "session_01",
        statuses: [{ link, wakes: { delivered: 0, skipped: 0 } }],
      });
    }),
  );

  it.effect(
    "refuses a link on a revoked Connection and names the Connection",
    () =>
      Effect.gen(function* () {
        const { connection, run } = yield* withConnection;
        const { connectionId, name } = connection;
        yield* run(revokeRequest({ connectionId }));
        const error = yield* Effect.flip(run(linkRequest({ connectionId })));
        expect(error).toMatchObject({
          code: "configuration_invalid",
          message: expect.stringContaining(`${name} (${connectionId})`),
        });
      }),
  );

  it.effect("refuses an unknown Session and an unknown Connection", () =>
    Effect.gen(function* () {
      const { connection, run } = yield* withConnection;
      const noSession = yield* Effect.flip(
        run(
          linkRequest({
            connectionId: connection.connectionId,
            sessionId: "session_absent",
          }),
        ),
      );
      const noConnection = yield* Effect.flip(
        run(linkRequest({ connectionId: "githubconn_absent" })),
      );
      const noStatus = yield* Effect.flip(
        run({
          method: "pr.status",
          parameters: { sessionId: "session_absent" },
        }),
      );
      expect([noSession, noConnection, noStatus]).toMatchObject([
        { code: "resource_not_found" },
        { code: "resource_not_found" },
        { code: "resource_not_found" },
      ]);
    }),
  );

  it.effect(
    "refuses the same pull request twice, whatever the repository case",
    () =>
      Effect.gen(function* () {
        const { connection, run } = yield* withConnection;
        const { connectionId } = connection;
        yield* run(linkRequest({ connectionId }));
        const error = yield* Effect.flip(
          run(
            linkRequest({
              commandId: "command_link_again",
              connectionId,
              repository: REPOSITORY.toUpperCase(),
            }),
          ),
        );
        expect(error).toMatchObject({ code: "storage_conflict" });
      }),
  );

  it.effect("refuses a sixth link for one Session", () =>
    Effect.gen(function* () {
      const { connection, run } = yield* withConnection;
      const { connectionId } = connection;
      yield* Effect.forEach([1, 2, 3, 4, 5], (number) =>
        run(
          linkRequest({
            commandId: `command_link_${String(number)}`,
            connectionId,
            number,
          }),
        ),
      );
      const error = yield* Effect.flip(
        run(
          linkRequest({ commandId: "command_link_6", connectionId, number: 6 }),
        ),
      );
      expect(error).toMatchObject({
        code: "storage_conflict",
        message: expect.stringContaining("at most 5"),
      });
    }),
  );
});

describe("pr.watch", () => {
  const linked = Effect.gen(function* () {
    const setup = yield* withConnection;
    const link = linkOf(
      yield* setup.run(
        linkRequest({ connectionId: setup.connection.connectionId }),
      ),
    );
    return { ...setup, link };
  });

  it.effect(
    "stores the allow-list in lower case, advances the revision and replays",
    () =>
      Effect.gen(function* () {
        const { link, run } = yield* linked;
        const request = watchRequest({
          allowedAuthors: ["Alice", "Build-Bot[bot]"],
          linkId: link.linkId,
          watching: true,
        });
        const watched = linkOf(yield* run(request));
        expect(watched).toMatchObject({
          allowedAuthors: ["alice", "build-bot[bot]"],
          revision: "2",
          watching: true,
        });
        expect(yield* run(request)).toMatchObject({ delivery: "duplicate" });
      }),
  );

  it.effect("refuses a change at a stale revision", () =>
    Effect.gen(function* () {
      const { link, run } = yield* linked;
      const error = yield* Effect.flip(
        run(
          watchRequest({
            expectedRevision: "5",
            linkId: link.linkId,
            watching: true,
          }),
        ),
      );
      expect(error).toMatchObject({ code: "storage_conflict" });
    }),
  );

  it.effect(
    "refuses to start watching on a revoked Connection but lets watching stop",
    () =>
      Effect.gen(function* () {
        const { connection, link, run } = yield* linked;
        yield* run(watchRequest({ linkId: link.linkId, watching: true }));
        yield* run(revokeRequest({ connectionId: connection.connectionId }));
        const stopped = yield* run(
          watchRequest({
            commandId: "command_stop",
            expectedRevision: "2",
            linkId: link.linkId,
            watching: false,
          }),
        );
        expect(linkOf(stopped)).toMatchObject({
          revision: "3",
          watching: false,
        });
        const restart = yield* Effect.flip(
          run(
            watchRequest({
              commandId: "command_restart",
              expectedRevision: "3",
              linkId: link.linkId,
              watching: true,
            }),
          ),
        );
        expect(restart).toMatchObject({
          code: "configuration_invalid",
          message: expect.stringContaining(connection.connectionId),
        });
      }),
  );

  it.effect("watches at most fifteen pull requests across the Node", () =>
    Effect.gen(function* () {
      const { connection, database, run } = yield* withConnection;
      const sessions = Array.from(
        { length: MAX_WATCHED_LINKS + 1 },
        (_, index) => `session_w${String(index)}`,
      );
      sessions.forEach((sessionId) => {
        insertSession(database, sessionId);
      });
      const links = yield* Effect.forEach(sessions, (sessionId) =>
        run(
          linkRequest({
            commandId: `command_link_${sessionId}`,
            connectionId: connection.connectionId,
            sessionId,
          }),
        ).pipe(Effect.map(linkOf)),
      );
      yield* Effect.forEach(links.slice(0, MAX_WATCHED_LINKS), (link) =>
        run(
          watchRequest({
            commandId: `command_watch_${link.linkId}`,
            linkId: link.linkId,
            watching: true,
          }),
        ),
      );
      const lastLink = links[MAX_WATCHED_LINKS];
      const error = yield* Effect.flip(
        run(
          watchRequest({
            commandId: "command_watch_last",
            linkId: lastLink?.linkId ?? "",
            watching: true,
          }),
        ),
      );
      expect(error).toMatchObject({
        code: "storage_conflict",
        message: expect.stringContaining("at most 15"),
      });
    }),
  );

  it.effect(
    "watches at most four pull requests through the host's gh, and App links on beside them",
    () =>
      Effect.gen(function* () {
        const { connection, database, run } = yield* withConnection;
        const sessions = Array.from(
          { length: MAX_HOST_WATCHED_LINKS + 2 },
          (_, index) => `session_h${String(index)}`,
        );
        sessions.forEach((sessionId) => {
          insertSession(database, sessionId);
        });
        const links = yield* Effect.forEach(sessions, (sessionId, index) =>
          run(
            linkRequest({
              commandId: `command_link_${sessionId}`,
              ...(index > MAX_HOST_WATCHED_LINKS
                ? { connectionId: connection.connectionId }
                : {}),
              sessionId,
            }),
          ).pipe(Effect.map(linkOf)),
        );
        const watch = (linkId: string) =>
          run(
            watchRequest({
              commandId: `command_watch_${linkId}`,
              linkId,
              watching: true,
            }),
          );
        yield* Effect.forEach(
          links.slice(0, MAX_HOST_WATCHED_LINKS),
          ({ linkId }) => watch(linkId),
        );
        const refused = yield* Effect.flip(
          watch(links[MAX_HOST_WATCHED_LINKS]?.linkId ?? ""),
        );
        expect(refused).toMatchObject({
          code: "storage_conflict",
          message: expect.stringContaining(
            "at most 4 pull requests through the host's gh",
          ),
        });
        const appLink = links[MAX_HOST_WATCHED_LINKS + 1];
        expect(appLink?.connectionId).toBe(connection.connectionId);
        yield* watch(appLink?.linkId ?? "");
      }),
  );
});

describe("pr.link by address and pr.unlink", () => {
  const linkedByUrl = Effect.gen(function* () {
    const setup = yield* withConnection;
    const link = linkOf(
      yield* setup.run({
        method: "pr.link",
        parameters: {
          commandId: "command_link_url",
          sessionId: "session_01",
          url: PULL_URL,
        },
      }),
    );
    return { ...setup, link };
  });

  it.effect(
    "links the repository and number an address names, and refuses the same pull request by number",
    () =>
      Effect.gen(function* () {
        const { link, run } = yield* linkedByUrl;
        expect(link).toMatchObject({
          number: PULL_NUMBER,
          repository: REPOSITORY,
          revision: "1",
          watching: false,
        });
        expect(link).not.toHaveProperty("connectionId");
        const again = yield* Effect.flip(run(linkRequest({})));
        expect(again).toMatchObject({ code: "storage_conflict" });
      }),
  );

  it.effect(
    "unlinks with a receipt, stops watching, leaves the status and replays a retry",
    () =>
      Effect.gen(function* () {
        const { link, operations, run } = yield* linkedByUrl;
        yield* run(watchRequest({ linkId: link.linkId, watching: true }));
        const request = unlinkRequest({
          expectedRevision: "2",
          linkId: link.linkId,
        });
        const result = yield* run(request);
        expect(result).toMatchObject({
          delivery: "new",
          expectedRevision: "2",
          link: {
            revision: "3",
            unlinkedAt: expect.any(String),
            watching: false,
          },
          method: "pr.unlink",
          receipt: { method: "pr.unlink", target: { id: link.linkId } },
        });
        expect(yield* run(request)).toMatchObject({ delivery: "duplicate" });
        expect(
          statusesOf(
            yield* run({
              method: "pr.status",
              parameters: { sessionId: "session_01" },
            }),
          ),
        ).toEqual([]);
        expect(yield* operations.listWatchedPrLinks).toEqual([]);
      }),
  );

  it.effect(
    "refuses to change an unlinked link or one at a stale revision, and links the pull request again",
    () =>
      Effect.gen(function* () {
        const { link, run } = yield* linkedByUrl;
        const stale = yield* Effect.flip(
          run(unlinkRequest({ expectedRevision: "4", linkId: link.linkId })),
        );
        yield* run(unlinkRequest({ linkId: link.linkId }));
        const twice = yield* Effect.flip(
          run(
            unlinkRequest({
              commandId: "command_unlink_again",
              expectedRevision: "2",
              linkId: link.linkId,
            }),
          ),
        );
        const watch = yield* Effect.flip(
          run(
            watchRequest({
              expectedRevision: "2",
              linkId: link.linkId,
              watching: true,
            }),
          ),
        );
        expect([stale, twice, watch]).toMatchObject([
          {
            code: "storage_conflict",
            message: expect.stringContaining("revision"),
          },
          {
            code: "storage_conflict",
            message: expect.stringContaining("unlinked"),
          },
          {
            code: "storage_conflict",
            message: expect.stringContaining("unlinked"),
          },
        ]);
        const again = linkOf(yield* run(linkRequest({})));
        expect(again.linkId).not.toBe(link.linkId);
        expect(again.revision).toBe("1");
      }),
  );

  it.effect("frees a place under the cap of five live links", () =>
    Effect.gen(function* () {
      const { run } = yield* withConnection;
      const links = yield* Effect.forEach([1, 2, 3, 4, 5], (number) =>
        run(
          linkRequest({ commandId: `command_link_${String(number)}`, number }),
        ).pipe(Effect.map(linkOf)),
      );
      yield* run(unlinkRequest({ linkId: links[0]?.linkId ?? "" }));
      const sixth = linkOf(
        yield* run(linkRequest({ commandId: "command_link_6", number: 6 })),
      );
      expect(sixth.number).toBe(6);
    }),
  );
});
