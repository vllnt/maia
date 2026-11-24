import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import type { TurnAttachmentUpload } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { ResolvedProfilePaths } from "../../runtime/index.js";
import { turnSendRequestDigest } from "../../session/turn/storage/index.js";
import {
  CurrentNodeSettings,
  defaultNodeSettings,
} from "../../settings/index.js";
import { seedSessionTestWorkspace } from "../../testing/database.js";
import {
  configuredConnection,
  scopedDirectory,
} from "../../testing/database-files.js";
import { makeReadySession } from "../../testing/ready-session.js";

import { nodeDatabaseInternals } from "./node-database.js";

const actorId = "actor_local_user";
const sentAt = Date.parse("2026-08-10T08:00:04.000Z");

/** Narrower than the built-in limits both ways: a 1 KiB cap and one type. */
const configured = {
  ...defaultNodeSettings,
  turnAttachmentMaxBytes: 1024,
  turnAttachmentTypes: "image/png",
};

const pathsIn = (root: string): ResolvedProfilePaths => ({
  connectionDescriptorPath: join(root, "connection.json"),
  credentialPath: join(root, "auth.token"),
  databasePath: join(root, "maia.sqlite"),
  endpointAddress: join(root, "node.sock"),
  lockPath: join(root, "instance.lock"),
  observabilityPath: join(root, "events.ndjson"),
  profile: "test",
  runtimeDirectory: root,
  stateDirectory: root,
  transport: "unix",
});

const png = [...Buffer.from("89504e470d0a1a0a", "hex"), 1, 2, 3];
const gif = [...Buffer.from("GIF89a"), 1];

const upload = (
  name: string,
  bytes: readonly number[],
  mediaType: string,
): TurnAttachmentUpload => ({
  data: Buffer.from(bytes).toString("base64"),
  mediaType,
  name,
});

const count = (database: DatabaseSync, table: string): number =>
  Number(
    (
      database.prepare(`SELECT count(*) AS n FROM ${table}`).get() as {
        readonly n: bigint | number;
      }
    ).n,
  );

/** A real Node database opened under `configured`, and a running Session with a ready runtime in it. */
const acquireNodeWithSession = Effect.gen(function* () {
  const paths = pathsIn(yield* scopedDirectory);
  const resource = yield* Effect.acquireRelease(
    nodeDatabaseInternals
      .acquireAtVersion(paths, nodeDatabaseInternals.latestSchemaVersion)
      .pipe(Effect.provideService(CurrentNodeSettings, configured)),
    (opened) => opened.release.pipe(Effect.orDie),
  );
  const seeding = yield* configuredConnection(
    paths.databasePath,
    (database) => {
      seedSessionTestWorkspace(database, {
        projectId: "project_01",
        revision: 2n,
        workspaceId: "workspace_01",
      });
    },
  );
  return { resource, seeding, sessionId: makeReadySession(seeding) };
});

describe("the attachment limits of an acquired Node database", () => {
  it.effect(
    "turn.send takes the configured size cap and types, and a refused file writes nothing",
    () =>
      Effect.gen(function* () {
        const { resource, seeding, sessionId } = yield* acquireNodeWithSession;
        yield* TestClock.setTime(sentAt);
        const send = (commandId: string, file: TurnAttachmentUpload) => {
          const parameters = {
            attachments: [file],
            commandId,
            expectedRevision: "3",
            input: { text: "Look at this.", type: "text" },
            sessionId,
          } as const;
          return resource.sendTurn({
            actorId,
            parameters,
            requestDigest: turnSendRequestDigest(parameters),
          });
        };
        const tooLarge = upload(
          "large.png",
          [...png, ...Buffer.alloc(1024)],
          "image/png",
        );
        const notListed = upload("small.gif", gif, "image/gif");
        const receipts = count(seeding, "command_receipts");

        expect(resource.turnAttachmentLimits).toEqual({
          maxBytes: 1024,
          mediaTypes: ["image/png"],
        });
        expect(
          yield* Effect.flip(send("command_too_large", tooLarge)),
        ).toMatchObject({
          code: "turn_attachment_refused",
          message: expect.stringContaining("node.turn_attachment_max_bytes"),
        });
        expect(
          yield* Effect.flip(send("command_not_listed", notListed)),
        ).toMatchObject({
          code: "turn_attachment_refused",
          message: expect.stringContaining("node.turn_attachment_types"),
        });
        expect(count(seeding, "session_turn_attachments")).toBe(0);
        expect(count(seeding, "session_turns")).toBe(0);
        expect(count(seeding, "command_receipts")).toBe(receipts);

        const accepted = yield* send(
          "command_accepted",
          upload("small.png", png, "image/png"),
        );
        expect(accepted.turn.attachments).toMatchObject([
          { byteLength: png.length, mediaType: "image/png", name: "small.png" },
        ]);
        expect(count(seeding, "session_turn_attachments")).toBe(1);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );
});
