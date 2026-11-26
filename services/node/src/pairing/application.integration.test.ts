import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_PANEL_OPERATION_PATH,
  NODE_API_PANEL_SESSION_HEADER,
  NODE_API_PANEL_SESSION_PATH,
  nodeApiReadyRecordSchema,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { createNodeApiClient } from "@maiaos/sdk/node";
import {
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Metric,
  type Scope,
} from "effect";
import { constVoid } from "effect/Function";
import { describe, expect, it } from "vitest";

import { runDesktopNode } from "../application/index.js";
import {
  INBOX_PERSON_PRINCIPAL,
  inboxItemIdOf,
  postInboxItem,
} from "../inbox/index.js";
import { call } from "../testing/restart-session.js";

/** Starts the Node from source on a scratch root and returns its owner fiber, its profile location and the operator's SDK client. */
const startNode = (root: string) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const location = resolveCurrentLocalNodeProfileLocation({
      profile: "default",
      runtimeRootOverride: root,
    });
    let stdout = "";
    const ready = yield* Deferred.make<true>();
    const owner = yield* Effect.acquireRelease(
      runDesktopNode({
        io: {
          stderr: constVoid,
          stdout: (text: string) => {
            stdout += text;
            if (stdout.includes("\n"))
              Deferred.doneUnsafe(ready, Effect.succeed(true));
          },
        },
        profile: "default",
        runtimeRootOverride: root,
        version: "0.0.0-panel-test",
      }).pipe(Effect.forkChild),
      Fiber.interrupt,
    );
    yield* Deferred.await(ready);
    const { endpoint } = nodeApiReadyRecordSchema.parse(
      JSON.parse(stdout.trim()),
    );
    const credential = (yield* filesystem.readFileString(
      location.credentialPath,
    )).trim();
    return {
      client: createNodeApiClient({ credential, endpoint }),
      location,
      origin: endpoint.origin,
      owner,
    };
  });

const runTest = <TError>(
  program: (
    root: string,
  ) => Effect.Effect<void, TError, FileSystem.FileSystem | Scope.Scope>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const filesystem = yield* FileSystem.FileSystem;
      yield* program(
        yield* filesystem.makeTempDirectoryScoped({ prefix: "m-ps-" }),
      );
    }).pipe(
      Effect.timeout("25 seconds"),
      Effect.scoped,
      Effect.provide(NodeFileSystem.layer),
      Effect.provideService(Metric.MetricRegistry, new Map()),
    ),
  );

// WEB-R1 (#538, #539): a reader's panel session on a started Node, through
// its real pairing store, gate, operator executor and inbox.
const MINE = {
  kind: "finished_session",
  principalId: INBOX_PERSON_PRINCIPAL,
  sessionId: "session_mine",
} as const;
const THEIRS = {
  kind: "finished_session",
  principalId: "actor_other_person",
  sessionId: "session_theirs",
} as const;

/** Starts the Node, stops it, posts one item for its person and one for another principal, and starts it again. */
const startWithInbox = (root: string) =>
  Effect.gen(function* () {
    const first = yield* startNode(root);
    yield* Fiber.interrupt(first.owner);
    yield* Effect.acquireUseRelease(
      Effect.sync(
        () =>
          new DatabaseSync(
            join(first.location.runtimeDirectory, "maia.sqlite"),
          ),
      ),
      (database) =>
        Effect.sync(() => {
          postInboxItem(database, MINE, "2026-11-26T00:00:00.000Z");
          postInboxItem(database, THEIRS, "2026-11-26T00:00:01.000Z");
        }),
      (database) =>
        Effect.sync(() => {
          database.close();
        }),
    );
    return yield* startNode(root);
  });

/** A person on the Node pairs a reader, or revokes a pairing, as `maia node pair` does. */
const changePairing = (
  client: ReturnType<typeof createNodeApiClient>,
  change:
    | { readonly kind: "create"; readonly role: "reader" }
    | { readonly kind: "revoke"; readonly pairingId: string },
  commandId: string,
) =>
  call(async (signal) => {
    const shown = await client.previewPairing(
      { change, commandId },
      { messageId: `preview_${commandId}`, signal },
    );
    return client.confirmPairing(
      {
        change: shown.change,
        commandId: shown.commandId,
        inputDigest: shown.inputDigest,
        proof: shown.proof,
        revision: shown.revision,
        validUntil: shown.validUntil,
      },
      { messageId: `confirm_${commandId}`, signal },
    );
  });

type PanelReply = {
  readonly payload: {
    readonly error?: { readonly code: string };
    readonly ok: boolean;
    readonly result?: unknown;
  };
  readonly status: number;
};

/** One panel request from the panel's own origin: a sign-in, or an operation with both session halves. */
type PanelSession = { readonly cookie: string; readonly session: string };

const panelPost = (
  origin: string,
  sent: {
    readonly body: object;
    readonly path: string;
    readonly session?: PanelSession;
  },
) =>
  call(async (signal) => {
    const { body, path, session } = sent;
    const response = await fetch(`${origin}${path}`, {
      body: JSON.stringify(body),
      headers: [
        ["content-type", "application/json"],
        ["origin", origin],
        ...(session === undefined
          ? []
          : [
              ["cookie", `maia-panel=${session.cookie}`] as [string, string],
              [NODE_API_PANEL_SESSION_HEADER, session.session] as [
                string,
                string,
              ],
            ]),
      ],
      method: "POST",
      signal,
    });
    return {
      cookie: /^maia-panel=([^;]+);/u.exec(
        response.headers.get("set-cookie") ?? "",
      )?.[1],
      json: (await response.json()) as Record<string, unknown>,
      status: response.status,
    };
  });

const panelOperation = (
  origin: string,
  session: PanelSession,
  [method, parameters = {}]: readonly [method: string, parameters?: object],
) =>
  Effect.map(
    panelPost(origin, {
      body: {
        kind: "request",
        messageId: "request_panel_read",
        payload: { method, parameters },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      },
      path: NODE_API_PANEL_OPERATION_PATH,
      session,
    }),
    ({ json, status }): PanelReply => ({
      payload: (json.payload ?? json) as PanelReply["payload"],
      status,
    }),
  );

describe("a reader's panel session on a full start", () => {
  it("reaches the browser reads, names the person, reads only the person's inbox and is refused once revoked", async () => {
    await runTest((root) =>
      Effect.gen(function* () {
        const { client, origin } = yield* startWithInbox(root);
        const paired = yield* changePairing(
          client,
          { kind: "create", role: "reader" },
          "command_panel_reader",
        );
        const signIn = yield* panelPost(origin, {
          body: { code: paired.code },
          path: NODE_API_PANEL_SESSION_PATH,
        });
        expect(signIn.status).toBe(200);
        const session = {
          cookie: signIn.cookie ?? "",
          session: String(signIn.json.session),
        };

        const context = yield* panelOperation(origin, session, [
          "context.show",
        ]);
        expect(context.payload.result).toMatchObject({
          actorId: INBOX_PERSON_PRINCIPAL,
          principal: { id: INBOX_PERSON_PRINCIPAL, kind: "person" },
        });
        expect(
          (context.payload.result as { principal: { displayName: string } })
            .principal.displayName,
        ).not.toBe("");

        const listed = yield* panelOperation(origin, session, [
          "inbox.list",
          {
            limit: 10,
          },
        ]);
        expect(
          (
            listed.payload.result as {
              items: readonly { itemId: string }[];
            }
          ).items.map(({ itemId }) => itemId),
        ).toEqual([inboxItemIdOf(MINE)]);
        const theirs = yield* panelOperation(origin, session, [
          "inbox.show",
          {
            itemId: inboxItemIdOf(THEIRS),
          },
        ]);
        expect(theirs.payload.error?.code).toBe("resource_not_found");
        const mine = yield* panelOperation(origin, session, [
          "inbox.show",
          {
            itemId: inboxItemIdOf(MINE),
          },
        ]);
        expect(mine.payload.ok).toBe(true);

        const reads = yield* Effect.forEach(
          [
            ["node.pairing.show"],
            ["node.reach.show"],
            ["harness.installed.list"],
            ["execution.catalog.get"],
            ["provider.pool.list"],
            ["hold.list", { limit: 10 }],
          ] as const,
          (operation) =>
            Effect.map(
              panelOperation(origin, session, operation),
              (read) => [operation[0], read.payload.ok] as const,
            ),
        );
        expect(reads.filter(([, ok]) => !ok)).toEqual([]);
        const write = yield* panelOperation(origin, session, [
          "session.rename",
          {
            commandId: "command_rename",
            expectedRevision: "1",
            sessionId: "session_mine",
            title: "Renamed",
          },
        ]);
        expect(write.payload.error?.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);

        yield* changePairing(
          client,
          { kind: "revoke", pairingId: paired.pairingId },
          "command_panel_revoke",
        );
        const revoked = yield* panelOperation(origin, session, [
          "context.show",
        ]);
        expect(revoked.status).toBe(401);
        expect(revoked.payload.ok).not.toBe(true);
      }),
    );
  }, 30_000);
});
