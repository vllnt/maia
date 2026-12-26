import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type {
  TurnAttachmentLimits,
  TurnAttachmentUpload,
  TurnSendParameters,
} from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { defaultTurnAttachmentLimits } from "../../../../configuration/index.js";
import { NodeRuntimeError } from "../../../../runtime/errors/index.js";
import { makeSessionTestDatabase } from "../../../../testing/database/index.js";
import { makeReadySession } from "../../../../testing/seeds/index.js";
import { claimNextQueuedTurn } from "../lifecycle/index.js";
import { sendTurn } from "../queue/index.js";

import {
  prepareTurnAttachments,
  readSessionAttachment,
  readTurnAttachmentContent,
} from "./attachments.js";
import { showTurn } from "./queries.js";
import { turnSendRequestDigest } from "./request-digest.js";

const actorId = "actor_local_user";
const recordedAt = "2026-08-10T08:00:04.000Z";
const limits: TurnAttachmentLimits = {
  maxBytes: 64,
  mediaTypes: ["image/jpeg", "image/png"],
};

const png = [...Buffer.from("89504e470d0a1a0a", "hex"), 1, 2, 3];
const jpeg = [...Buffer.from("ffd8ffe0", "hex"), 4, 5, 6];

const upload = (
  name: string,
  bytes: readonly number[],
  mediaType = "image/png",
): TurnAttachmentUpload => ({
  data: Buffer.from(bytes).toString("base64"),
  mediaType,
  name,
});

const parameters = (
  sessionId: string,
  commandId: string,
  attachments?: readonly TurnAttachmentUpload[],
): TurnSendParameters => ({
  commandId,
  expectedRevision: "3",
  input: { text: "Look at these.", type: "text" },
  sessionId,
  ...(attachments === undefined ? {} : { attachments }),
});

const count = (database: DatabaseSync, table: string): number =>
  Number(
    (
      database.prepare(`SELECT count(*) AS n FROM ${table}`).get() as {
        readonly n: bigint | number;
      }
    ).n,
  );

const sessionRevision = (database: DatabaseSync, sessionId: string): unknown =>
  database
    .prepare("SELECT revision FROM sessions WHERE session_id = ?")
    .get(sessionId);

describe("turn attachments in storage", () => {
  let database: DatabaseSync;
  let sessionId: string;

  const send = (
    attachments?: readonly TurnAttachmentUpload[],
    commandId = "command_attach",
  ) => {
    const sent = parameters(sessionId, commandId, attachments);
    return sendTurn(
      database,
      {
        actorId,
        attachmentLimits: limits,
        parameters: sent,
        requestDigest: turnSendRequestDigest(sent),
      },
      recordedAt,
    );
  };

  beforeEach(() => {
    database = makeSessionTestDatabase();
    sessionId = makeReadySession(database);
  });

  afterEach(() => {
    database.close();
  });

  it("stores each file with its Session and turn, and the turn shows what it carried", () => {
    const sent = send([
      upload("first.png", png),
      upload("second.jpg", jpeg, "image/jpeg"),
    ]);
    const records = [
      {
        byteLength: png.length,
        mediaType: "image/png",
        name: "first.png",
        sha256: createHash("sha256").update(Buffer.from(png)).digest("hex"),
      },
      {
        byteLength: jpeg.length,
        mediaType: "image/jpeg",
        name: "second.jpg",
        sha256: createHash("sha256").update(Buffer.from(jpeg)).digest("hex"),
      },
    ];
    expect(sent.turn.attachments).toEqual(records);
    expect(showTurn(database, sent.turn.id).turn.attachments).toEqual(records);
    expect(
      database
        .prepare(
          "SELECT DISTINCT session_id AS sessionId FROM session_turn_attachments WHERE turn_id = ?",
        )
        .all(sent.turn.id),
    ).toEqual([{ sessionId }]);
    const stored = readTurnAttachmentContent(database, sent.turn.id);
    expect(stored.map(({ mediaType, name }) => [name, mediaType])).toEqual([
      ["first.png", "image/png"],
      ["second.jpg", "image/jpeg"],
    ]);
    expect(Buffer.from(stored[0]?.content ?? []).equals(Buffer.from(png))).toBe(
      true,
    );
    expect(
      Buffer.from(stored[1]?.content ?? []).equals(Buffer.from(jpeg)),
    ).toBe(true);
  });

  it("hands the stored files to the dispatcher with the claimed turn", () => {
    const sent = send([upload("first.png", png)]);
    const claimed = claimNextQueuedTurn(database, sessionId, recordedAt);
    expect(claimed?.id).toBe(sent.turn.id);
    expect(readTurnAttachmentContent(database, sent.turn.id)).toHaveLength(1);
  });

  it("shows no attachments for a turn that carried none", () => {
    const sent = send();
    expect(sent.turn).not.toHaveProperty("attachments");
    expect(showTurn(database, sent.turn.id).turn).not.toHaveProperty(
      "attachments",
    );
    expect(readTurnAttachmentContent(database, sent.turn.id)).toEqual([]);
  });

  const refusals: readonly (readonly [
    string,
    readonly TurnAttachmentUpload[],
    string,
  ])[] = [
    [
      "a type the allow-list lacks",
      [upload("a.gif", [...Buffer.from("GIF89a"), 1], "image/gif")],
      "node.turn_attachment_types",
    ],
    [
      "files that together pass the size cap",
      [
        upload("a.png", [...png, ...Buffer.alloc(30, 7)]),
        upload("b.png", [...png, ...Buffer.alloc(30, 8)]),
      ],
      "node.turn_attachment_max_bytes",
    ],
    [
      "bytes that are not the type the file claims",
      [upload("a.png", jpeg, "image/png")],
      "labelled image/png",
    ],
    [
      "bytes of no type the Node reads",
      [upload("a.png", [1, 2, 3, 4, 5])],
      "does not read",
    ],
  ];
  refusals.forEach(([label, uploads, expected]) => {
    it(`refuses ${label} and writes nothing`, () => {
      const before = sessionRevision(database, sessionId);
      const commands = count(database, "command_receipts");
      let refusal: unknown;
      try {
        send(uploads, "command_refused");
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toBeInstanceOf(NodeRuntimeError);
      expect(refusal).toMatchObject({
        code: "turn_attachment_refused",
        message: expect.stringContaining(expected),
      });
      expect(count(database, "session_turn_attachments")).toBe(0);
      expect(count(database, "session_turns")).toBe(0);
      expect(count(database, "command_receipts")).toBe(commands);
      expect(sessionRevision(database, sessionId)).toEqual(before);
    });
  });

  it("takes no file on a path that passes no limits", () => {
    const sent = parameters(sessionId, "command_no_limits", [
      upload("a.png", png),
    ]);
    expect(() =>
      sendTurn(
        database,
        {
          actorId,
          parameters: sent,
          requestDigest: turnSendRequestDigest(sent),
        },
        recordedAt,
      ),
    ).toThrow(/this Node accepts no type/);
    expect(count(database, "session_turn_attachments")).toBe(0);
  });

  it("replays a send with the same files and refuses the command id with other files", () => {
    const first = send([upload("a.png", png)], "command_same");
    const replay = send([upload("a.png", png)], "command_same");
    expect(replay.delivery).toBe("duplicate");
    expect(replay.turn.id).toBe(first.turn.id);
    expect(count(database, "session_turn_attachments")).toBe(1);
    expect(() =>
      send([upload("b.png", [...png, 9])], "command_same"),
    ).toThrow();
    expect(count(database, "session_turn_attachments")).toBe(1);
  });

  const changedFiles: readonly (readonly [string, TurnAttachmentUpload])[] = [
    ["other bytes under the same name and type", upload("a.png", [...png, 9])],
    ["another name for the same bytes and type", upload("b.png", png)],
    [
      "another media type for the same name and bytes",
      upload("a.png", png, "image/jpeg"),
    ],
  ];
  changedFiles.forEach(([label, changed]) => {
    it(`refuses a command id replayed with ${label}, and keeps the one stored file`, () => {
      const first = send([upload("a.png", png)], "command_changed");
      let conflict: unknown;
      try {
        send([changed], "command_changed");
      } catch (error) {
        conflict = error;
      }
      expect(conflict).toBeInstanceOf(NodeRuntimeError);
      expect(conflict).toMatchObject({
        code: "storage_conflict",
        message: expect.stringContaining("already used for different input"),
      });
      expect(count(database, "session_turns")).toBe(1);
      expect(count(database, "session_turn_attachments")).toBe(1);
      expect(showTurn(database, first.turn.id).turn.attachments).toEqual(
        first.turn.attachments,
      );
    });
  });

  it("keeps the request digest of a send without files as it was", () => {
    const plain = parameters(sessionId, "command_digest");
    expect(turnSendRequestDigest(plain)).toBe(
      createHash("sha256")
        .update(
          JSON.stringify([
            "turn.send",
            "command_digest",
            "3",
            "text",
            "Look at these.",
            sessionId,
          ]),
        )
        .digest("hex"),
    );
    expect(
      turnSendRequestDigest(
        parameters(sessionId, "command_digest", [upload("a.png", png)]),
      ),
    ).not.toBe(turnSendRequestDigest(plain));
  });
});

const digest = (bytes: readonly number[]) =>
  createHash("sha256").update(Buffer.from(bytes)).digest("hex");

describe("pages and drawings as turn attachments (HTML-ATTACH)", () => {
  let database: DatabaseSync;
  let sessionId: string;
  const page = [...Buffer.from("<!doctype html><title>Chart</title><p>42</p>")];
  const drawing = [
    ...Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>'),
  ];
  beforeEach(() => {
    database = makeSessionTestDatabase();
    sessionId = makeReadySession(database);
  });

  afterEach(() => {
    database.close();
  });

  it("admits an HTML page and an SVG drawing under the default limits", () => {
    const prepared = prepareTurnAttachments(defaultTurnAttachmentLimits, [
      upload("chart.html", page, "text/html"),
      upload("chart.svg", drawing, "image/svg+xml"),
    ]);
    expect(prepared.map(({ record }) => record.mediaType)).toEqual([
      "text/html",
      "image/svg+xml",
    ]);
  });

  it("refuses a page labelled as a drawing, and plain text labelled as a page", () => {
    expect(() =>
      prepareTurnAttachments(defaultTurnAttachmentLimits, [
        upload("chart.svg", page, "image/svg+xml"),
      ]),
    ).toThrow(/labelled image\/svg\+xml but its bytes show text\/html/u);
    expect(() =>
      prepareTurnAttachments(defaultTurnAttachmentLimits, [
        upload("notes.html", [...Buffer.from("just words")], "text/html"),
      ]),
    ).toThrow(/a type this Node does not read/u);
  });

  it("reads a stored page by its digest in its own Session alone", () => {
    const sent = parameters(sessionId, "command_page", [
      upload("chart.html", page, "text/html"),
    ]);
    sendTurn(
      database,
      {
        actorId,
        attachmentLimits: defaultTurnAttachmentLimits,
        parameters: sent,
        requestDigest: turnSendRequestDigest(sent),
      },
      recordedAt,
    );
    const read = readSessionAttachment(database, sessionId, digest(page));
    expect(read.record).toEqual({
      byteLength: page.length,
      mediaType: "text/html",
      name: "chart.html",
      sha256: digest(page),
    });
    expect(Buffer.from(read.content).equals(Buffer.from(page))).toBe(true);
    const other = makeReadySession(database, "_other");
    expect(() => readSessionAttachment(database, other, digest(page))).toThrow(
      expect.objectContaining({ code: "resource_not_found" }),
    );
    expect(() =>
      readSessionAttachment(database, sessionId, digest(drawing)),
    ).toThrow(expect.objectContaining({ code: "resource_not_found" }));
  });
});
